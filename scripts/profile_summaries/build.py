# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0"]
# ///
"""Build verified precomputed dashboard summaries for Members, Bills, and Committees.

Reads a saved Explorer catalog (current.json) and checksum-verified local Parquet files,
emitting content-addressed Zstd Parquet index blocks compatible with lib/profile-parquet.ts
plus a root manifest JSON pinned by SHA-256. No network access.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import html
import json
from pathlib import Path
import re
import runpy
import tempfile
import time

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
INDEX_MOD = runpy.run_path(str(HERE.parent / "profile_index/build.py"))
BLOCKS_MOD = runpy.run_path(str(HERE.parent / "profile_blocks.py"))

digest = INDEX_MOD["digest"]
compact = INDEX_MOD["compact"]
write_index = INDEX_MOD["write_index"]
canonical_key = BLOCKS_MOD["canonical_key"]

REQUIRED_TABLES = (
    "members",
    "member_terms",
    "congress_bills",
    "bill_actions",
    "bill_publisher_summaries",
    "bill_cosponsors",
    "bill_committees",
    "bill_versions",
    "committees",
    "committee_assignments",
    "roll_call_votes",
    "member_votes",
    "amendments",
    "scorecard_publishers",
    "scorecard_member_links",
)

MEMBER_DEPS = (
    "members",
    "member_terms",
    "congress_bills",
    "bill_cosponsors",
    "amendments",
    "committee_assignments",
    "committees",
    "roll_call_votes",
    "member_votes",
    "scorecard_member_links",
)

BILL_DEPS = (
    "congress_bills",
    "bill_actions",
    "bill_publisher_summaries",
    "bill_cosponsors",
    "bill_committees",
    "bill_versions",
    "roll_call_votes",
    "amendments",
)

COMMITTEE_DEPS = (
    "committees",
    "committee_assignments",
    "bill_committees",
    "congress_bills",
)

PUBLISHER_DEPS = ("scorecard_publishers",)

PUBLIC_LAW_RE = re.compile(r"Became Public Law No:\s*([0-9]+-[0-9]+)", re.IGNORECASE)
HTML_TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def clean_text(value: object, max_len: int = 0) -> str:
    if not isinstance(value, str):
        return ""
    out = WS_RE.sub(" ", value).strip()
    if max_len and len(out) > max_len:
        return out[: max_len - 1].rstrip() + "…"
    return out


def strip_html(raw: object, max_len: int = 1200) -> tuple[str, bool]:
    if not isinstance(raw, str) or not raw.strip():
        return "", False
    # Add space around block tags so sentences don't glue together.
    spaced = re.sub(r"</?(?:p|div|li|br|h[1-6]|tr)[^>]*>", " ", raw, flags=re.IGNORECASE)
    plain = html.unescape(HTML_TAG_RE.sub("", spaced))
    plain = WS_RE.sub(" ", plain).strip()
    if len(plain) > max_len:
        cut = plain[:max_len].rsplit(" ", 1)[0].rstrip(" ,;:")
        return (cut or plain[:max_len]) + "…", True
    return plain, False


def bind_tables(db: duckdb.DuckDBPyConnection, catalog: dict, files_dir: Path) -> tuple[dict[str, str], dict[Path, object]]:
    by_id = {t["id"]: t for t in catalog["tables"]}
    if len(by_id) != len(catalog["tables"]):
        raise ValueError("Duplicate table ID in catalog")
    dep_hashes: dict[str, str] = {}
    stamps: dict[Path, object] = {}
    for tid in REQUIRED_TABLES:
        table = by_id.get(tid)
        if not table or len(table["members"]) != 1:
            raise ValueError(f"Expected single verified member for {tid}")
        member = table["members"][0]
        path = (files_dir / f"{tid}.parquet").resolve()
        if not path.is_file():
            raise ValueError(f"Missing local Parquet file: {path}")
        stamps[path] = path.stat()
        with path.open("rb") as stream:
            sha = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
        if (
            sha != member["sha256"]
            or path.stat().st_size != member["byteSize"]
            or pq.read_metadata(path).num_rows != member["rows"]
        ):
            raise ValueError(f"Checksum/size/row mismatch for {tid}")
        db.read_parquet(str(path), hive_partitioning=False).create_view(tid)
        dep_hashes[tid] = digest(sha.encode())
    return dep_hashes, stamps


def key_batches(items: list[tuple[str, dict]], chunk_size: int = 2048):
    """Yield sorted PyArrow batches of (canonical_key, compact_json_payload)."""
    items.sort(key=lambda pair: pair[0])
    for start in range(0, len(items), chunk_size):
        chunk = items[start : start + chunk_size]
        keys = [k for k, _ in chunk]
        payloads = [compact(v).decode("utf-8") for _, v in chunk]
        yield pa.RecordBatch.from_arrays(
            [pa.array(keys, type=pa.string()), pa.array(payloads, type=pa.string())],
            names=["key", "payload"],
        )


def build_members(db: duckdb.DuckDBPyConnection) -> list[tuple[str, dict]]:
    t0 = time.monotonic()
    member_ids = [
        r[0]
        for r in db.execute(
            "SELECT bioguide_id FROM members WHERE bioguide_id IS NOT NULL AND trim(bioguide_id) <> '' ORDER BY bioguide_id"
        ).fetchall()
    ]

    # 1. Terms per member
    terms_by_member: dict[str, list[dict]] = defaultdict(list)
    for bid, ttype, start, end, state, party, district in db.execute(
        """SELECT bioguide_id, term_type, term_start, term_end, term_state, term_party, term_district
           FROM member_terms
           WHERE bioguide_id IS NOT NULL
           ORDER BY bioguide_id, term_start ASC, term_index ASC"""
    ).fetchall():
        terms_by_member[bid].append(
            {
                "t": clean_text(ttype),
                "s": clean_text(start),
                "e": clean_text(end),
                "st": clean_text(state),
                "p": clean_text(party),
                **({"d": clean_text(district)} if clean_text(district) else {}),
            }
        )

    # 2. Sponsored bills per Congress + total enacted
    bills_cong: dict[str, dict[int, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    for bid, cong, total_b, enacted_b in db.execute(
        """SELECT sponsor_bioguide_id, try_cast(congress AS INTEGER) AS c,
                  count(*) AS n,
                  countif(latest_action_text ILIKE '%became public law%') AS enacted
           FROM congress_bills
           WHERE sponsor_bioguide_id IS NOT NULL AND try_cast(congress AS INTEGER) IS NOT NULL
           GROUP BY 1, 2"""
    ).fetchall():
        bills_cong[bid][cong] = [int(total_b), int(enacted_b)]

    # 3. Top 10 policy areas per member
    areas_by_member: dict[str, list[list]] = defaultdict(list)
    for bid, area, cnt in db.execute(
        """WITH ranked AS (
             SELECT sponsor_bioguide_id AS bid, trim(policy_area) AS area, count(*) AS n,
                    row_number() OVER (PARTITION BY sponsor_bioguide_id ORDER BY count(*) DESC, trim(policy_area) ASC) AS rn
             FROM congress_bills
             WHERE sponsor_bioguide_id IS NOT NULL AND policy_area IS NOT NULL AND trim(policy_area) <> ''
             GROUP BY 1, 2
           )
           SELECT bid, area, n FROM ranked WHERE rn <= 10 ORDER BY bid, rn"""
    ).fetchall():
        areas_by_member[bid].append([area, int(cnt)])

    # 4. Recent sponsored bills: top 5 overall + top 4 per Congress (for up to 8 most recent Congresses) + top 5 enacted
    bills_by_member: dict[str, list[dict]] = defaultdict(list)
    seen_bills: dict[str, set[str]] = defaultdict(set)
    for bid, bill_id, cong, title, intro, area, latest, enacted in db.execute(
        """WITH base AS (
             SELECT sponsor_bioguide_id AS bid, bill_id, try_cast(congress AS INTEGER) AS c,
                    title, introduced_date, policy_area, latest_action_text,
                    coalesce(latest_action_text ILIKE '%became public law%', false) AS law
             FROM congress_bills
             WHERE sponsor_bioguide_id IS NOT NULL
           ),
           ranked AS (
             SELECT *,
                    row_number() OVER (PARTITION BY bid ORDER BY introduced_date DESC NULLS LAST, bill_id DESC) AS r_all,
                    row_number() OVER (PARTITION BY bid, c ORDER BY introduced_date DESC NULLS LAST, bill_id DESC) AS r_cong,
                    row_number() OVER (PARTITION BY bid, law ORDER BY introduced_date DESC NULLS LAST, bill_id DESC) AS r_law,
                    dense_rank() OVER (PARTITION BY bid ORDER BY c DESC NULLS LAST) AS c_rank
             FROM base
           )
           SELECT bid, bill_id, c, title, introduced_date, policy_area, latest_action_text, law
           FROM ranked
           WHERE r_all <= 5 OR (c_rank <= 8 AND r_cong <= 4) OR (law AND r_law <= 5)
           ORDER BY bid, introduced_date DESC NULLS LAST, bill_id DESC"""
    ).fetchall():
        if bill_id in seen_bills[bid]:
            continue
        seen_bills[bid].add(bill_id)
        item = {
            "id": bill_id,
            "c": int(cong) if cong is not None else 0,
            "t": clean_text(title, 220),
            "d": clean_text(intro),
            "l": clean_text(latest, 180),
        }
        if clean_text(area):
            item["a"] = clean_text(area)
        if enacted:
            item["law"] = True
        bills_by_member[bid].append(item)

    # 5. Cosponsored, amendments, and resolved scorecards counts
    cospon_counts = dict(
        db.execute(
            "SELECT bioguide_id, count(*) FROM bill_cosponsors WHERE bioguide_id IS NOT NULL GROUP BY 1"
        ).fetchall()
    )
    amend_counts = dict(
        db.execute(
            "SELECT sponsor_bioguide_id, count(*) FROM amendments WHERE sponsor_bioguide_id IS NOT NULL GROUP BY 1"
        ).fetchall()
    )
    score_counts = dict(
        db.execute(
            "SELECT bioguide_id, count(*) FROM scorecard_member_links WHERE bioguide_id IS NOT NULL AND resolution_status = 'resolved' GROUP BY 1"
        ).fetchall()
    )

    # 6. Votes per Congress (using normalized position so Yea/Nay/Not Voting/Other are exact)
    votes_cong: dict[str, dict[int, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0, 0, 0]))
    for bid, cong, yea, nay, nv, other in db.execute(
        """SELECT bioguide_id, try_cast(congress AS INTEGER) AS c,
                  countif(position_normalized = 'yea') AS y,
                  countif(position_normalized = 'nay') AS n,
                  countif(position_normalized = 'not_voting') AS nv,
                  countif(position_normalized IS NULL OR position_normalized NOT IN ('yea','nay','not_voting')) AS o
           FROM member_votes
           WHERE bioguide_id IS NOT NULL AND try_cast(congress AS INTEGER) IS NOT NULL
           GROUP BY 1, 2"""
    ).fetchall():
        votes_cong[bid][cong] = [int(yea), int(nay), int(nv), int(other)]

    # 7. Recent recorded votes properly sorted by ISO roll_call_votes.vote_day DESC!
    votes_by_member: dict[str, list[dict]] = defaultdict(list)
    for bid, vid, cong, ch, sess, rn, vday, vtitle, q, res, pos, pnorm, r_yea, r_nay, b_id in db.execute(
        """WITH joined AS (
             SELECT m.bioguide_id AS bid, m.vote_id, try_cast(m.congress AS INTEGER) AS c,
                    r.chamber, r.session, r.roll_number, r.vote_day,
                    coalesce(nullif(trim(r.vote_title), ''), nullif(trim(r.vote_question_text), ''), nullif(trim(r.question), ''), nullif(trim(r.vote_desc), '')) AS vtitle,
                    r.question, r.result, m.position, m.position_normalized,
                    r.yea, r.nay, r.bill_id
             FROM member_votes m
             JOIN roll_call_votes r USING (vote_id)
             WHERE m.bioguide_id IS NOT NULL
           ),
           ranked AS (
             SELECT *,
                    row_number() OVER (PARTITION BY bid ORDER BY vote_day DESC NULLS LAST, try_cast(roll_number AS INTEGER) DESC NULLS LAST, vote_id DESC) AS r_all,
                    row_number() OVER (PARTITION BY bid, c ORDER BY vote_day DESC NULLS LAST, try_cast(roll_number AS INTEGER) DESC NULLS LAST, vote_id DESC) AS r_cong,
                    dense_rank() OVER (PARTITION BY bid ORDER BY c DESC NULLS LAST) AS c_rank
             FROM joined
           )
           SELECT bid, vote_id, c, chamber, session, roll_number, vote_day, vtitle, question, result, position, position_normalized, yea, nay, bill_id
           FROM ranked
           WHERE r_all <= 5 OR (c_rank <= 8 AND r_cong <= 4)
           ORDER BY bid, vote_day DESC NULLS LAST, try_cast(roll_number AS INTEGER) DESC NULLS LAST"""
    ).fetchall():
        item = {
            "id": vid,
            "c": int(cong) if cong is not None else 0,
            "ch": clean_text(ch),
            "s": clean_text(sess),
            "rn": clean_text(rn),
            "d": clean_text(vday),
            "t": clean_text(vtitle, 200),
            "res": clean_text(res, 100),
            "p": clean_text(pos),
            "pn": clean_text(pnorm) or "other",
        }
        if r_yea is not None and r_nay is not None:
            item["y"] = int(r_yea)
            item["n"] = int(r_nay)
        if clean_text(b_id):
            item["bid"] = clean_text(b_id)
        votes_by_member[bid].append(item)

    # 8. Committee assignments per member (up to 4 most recent Congresses, deduplicated by system_code)
    comm_names = {
        code: clean_text(name)
        for code, name in db.execute("SELECT system_code, name FROM committees WHERE system_code IS NOT NULL").fetchall()
    }
    comms_by_member: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    seen_comm: set[tuple[str, int, str]] = set()
    for bid, cong, code, raw_name, pos, is_sub in db.execute(
        """WITH ranked AS (
             SELECT bioguide_id AS bid, try_cast(congress AS INTEGER) AS c,
                    system_code, committee_name, position, coalesce(is_subcommittee, false) AS is_sub,
                    dense_rank() OVER (PARTITION BY bioguide_id ORDER BY try_cast(congress AS INTEGER) DESC NULLS LAST) AS c_rank
             FROM committee_assignments
             WHERE bioguide_id IS NOT NULL AND try_cast(congress AS INTEGER) IS NOT NULL
           )
           SELECT bid, c, system_code, committee_name, position, is_sub
           FROM ranked
           WHERE c_rank <= 4
           ORDER BY bid, c DESC, is_sub ASC, committee_name ASC"""
    ).fetchall():
        c_code = clean_text(code).lower()
        name = comm_names.get(c_code) or clean_text(raw_name)
        dedupe_key = (bid, int(cong), c_code or name)
        if dedupe_key in seen_comm:
            continue
        seen_comm.add(dedupe_key)
        entry = {"n": name}
        if c_code:
            entry["id"] = c_code
        if clean_text(pos):
            entry["r"] = clean_text(pos)
        if is_sub:
            entry["sub"] = True
        comms_by_member[bid][str(int(cong))].append(entry)

    # Assemble per-member payloads
    items: list[tuple[str, dict]] = []
    for bid in member_ids:
        bmap = bills_cong.get(bid, {})
        vmap = votes_cong.get(bid, {})
        all_congs = sorted(set(bmap.keys()) | set(vmap.keys()))
        congresses = []
        total_bills = 0
        total_enacted = 0
        total_votes = 0
        for c in all_congs:
            b_tot, b_en = bmap.get(c, [0, 0])
            y, n_v, nv, oth = vmap.get(c, [0, 0, 0, 0])
            total_bills += b_tot
            total_enacted += b_en
            total_votes += y + n_v + nv + oth
            congresses.append(
                {
                    "n": c,
                    "b": b_tot,
                    "en": b_en,
                    "y": y,
                    "na": n_v,
                    "nv": nv,
                    "o": oth,
                }
            )
        payload = {
            "counts": {
                "bills": total_bills,
                "enacted": total_enacted,
                "cosponsored": int(cospon_counts.get(bid, 0)),
                "amendments": int(amend_counts.get(bid, 0)),
                "votes": total_votes,
                "scorecards": int(score_counts.get(bid, 0)),
            },
            "congresses": congresses,
            "terms": terms_by_member.get(bid, []),
            "areas": areas_by_member.get(bid, []),
            "bills": bills_by_member.get(bid, []),
            "votes": votes_by_member.get(bid, []),
            "committees": dict(comms_by_member.get(bid, {})),
        }
        key = canonical_key(["VARCHAR"], [bid])
        if not key:
            raise ValueError(f"Could not encode member key {bid}")
        items.append((key, payload))

    print(f"Prepared {len(items)} member summaries in {time.monotonic() - t0:.1f}s", flush=True)
    return items


def build_bills(db: duckdb.DuckDBPyConnection) -> list[tuple[str, dict]]:
    t0 = time.monotonic()

    # 1. Base bill info
    bills_meta = {}
    for bid, origin, intro, latest in db.execute(
        "SELECT bill_id, origin_chamber, introduced_date, latest_action_text FROM congress_bills WHERE bill_id IS NOT NULL"
    ).fetchall():
        law_m = PUBLIC_LAW_RE.search(latest or "")
        bills_meta[bid] = (clean_text(origin), clean_text(intro), law_m.group(1) if law_m else "")

    # 2. Stages & deduplicated recent actions per bill
    stages_by_bill: dict[str, dict[str, str]] = defaultdict(dict)
    for bid, stage, min_date in db.execute(
        """SELECT bill_id, stage, min(action_date)
           FROM bill_actions
           WHERE bill_id IS NOT NULL AND stage IS NOT NULL AND action_date IS NOT NULL
           GROUP BY 1, 2"""
    ).fetchall():
        stages_by_bill[bid][clean_text(stage)] = clean_text(min_date)

    action_counts = dict(
        db.execute("SELECT bill_id, count(*) FROM bill_actions WHERE bill_id IS NOT NULL GROUP BY 1").fetchall()
    )

    actions_by_bill: dict[str, list[list[str]]] = defaultdict(list)
    distinct_counts: dict[str, int] = defaultdict(int)
    for bid, adate, atext, rn, total_distinct in db.execute(
        """WITH dedup AS (
             SELECT bill_id, action_date, trim(action_text) AS atext,
                    max(action_index) AS max_idx
             FROM bill_actions
             WHERE bill_id IS NOT NULL AND action_text IS NOT NULL AND trim(action_text) <> ''
             GROUP BY 1, 2, 3
           ),
           ranked AS (
             SELECT bill_id, action_date, atext,
                    row_number() OVER (PARTITION BY bill_id ORDER BY action_date DESC NULLS LAST, max_idx DESC) AS rn,
                    count(*) OVER (PARTITION BY bill_id) AS tot
             FROM dedup
           )
           SELECT bill_id, action_date, atext, rn, tot
           FROM ranked
           WHERE rn <= 12
           ORDER BY bill_id, rn"""
    ).fetchall():
        distinct_counts[bid] = int(total_distinct)
        actions_by_bill[bid].append([clean_text(adate), clean_text(atext, 260)])

    # 3. Latest CRS / Publisher summary per bill
    summaries_by_bill: dict[str, dict] = {}
    for bid, adate, adesc, shtml in db.execute(
        """WITH ranked AS (
             SELECT bill_id, action_date, action_desc, summary_html,
                    row_number() OVER (PARTITION BY bill_id ORDER BY coalesce(action_date, update_date) DESC NULLS LAST, summary_version_code DESC NULLS LAST) AS rn
             FROM bill_publisher_summaries
             WHERE bill_id IS NOT NULL AND summary_html IS NOT NULL AND trim(summary_html) <> ''
           )
           SELECT bill_id, action_date, action_desc, summary_html FROM ranked WHERE rn = 1"""
    ).fetchall():
        plain, trunc = strip_html(shtml, 1100)
        if plain:
            summaries_by_bill[bid] = {
                "t": plain,
                "d": clean_text(adate),
                "desc": clean_text(adesc),
                **({"tr": True} if trunc else {}),
            }

    # 4. Cosponsors: counts, party split, top 8 sample
    cospon_totals = {
        r[0]: (r[1], r[2])
        for r in db.execute(
            """SELECT bill_id, count(*), countif(sponsorship_withdrawn_date IS NOT NULL)
               FROM bill_cosponsors WHERE bill_id IS NOT NULL GROUP BY 1"""
        ).fetchall()
    }
    cospon_parties: dict[str, list[list]] = defaultdict(list)
    for bid, party, cnt in db.execute(
        """SELECT bill_id, coalesce(nullif(trim(party), ''), 'Other') AS p, count(*) AS n
           FROM bill_cosponsors
           WHERE bill_id IS NOT NULL AND sponsorship_withdrawn_date IS NULL
           GROUP BY 1, 2
           ORDER BY 1, n DESC, p ASC"""
    ).fetchall():
        cospon_parties[bid].append([party, int(cnt)])

    cospon_sample: dict[str, list[list[str]]] = defaultdict(list)
    for bid, member_id, fname, party, st, sdate in db.execute(
        """WITH ranked AS (
             SELECT bill_id, bioguide_id, full_name, party, state, sponsorship_date,
                    row_number() OVER (PARTITION BY bill_id ORDER BY coalesce(is_original, false) DESC, sponsorship_date ASC NULLS LAST, cosponsor_index ASC) AS rn
             FROM bill_cosponsors
             WHERE bill_id IS NOT NULL AND sponsorship_withdrawn_date IS NULL
           )
           SELECT bill_id, bioguide_id, full_name, party, state, sponsorship_date
           FROM ranked WHERE rn <= 8 ORDER BY bill_id, rn"""
    ).fetchall():
        cospon_sample[bid].append([clean_text(member_id), clean_text(fname), clean_text(party), clean_text(st), clean_text(sdate)])

    # 5. Committees per bill (canonical name from committees table when available)
    comm_names = {
        code: clean_text(name)
        for code, name in db.execute("SELECT system_code, name FROM committees WHERE system_code IS NOT NULL").fetchall()
    }
    comms_by_bill: dict[str, list[list]] = defaultdict(list)
    for bid, code, raw_name, ch, is_sub in db.execute(
        """SELECT DISTINCT bill_id, lower(trim(system_code)) AS code, name, chamber, coalesce(is_subcommittee, false) AS is_sub
           FROM bill_committees
           WHERE bill_id IS NOT NULL
           ORDER BY bill_id, is_sub ASC, name ASC"""
    ).fetchall():
        if len(comms_by_bill[bid]) < 12:
            comms_by_bill[bid].append([clean_text(code), comm_names.get(clean_text(code)) or clean_text(raw_name), clean_text(ch), bool(is_sub)])

    # 6. Text versions per bill
    versions_by_bill: dict[str, list[list[str]]] = defaultdict(list)
    version_counts = dict(
        db.execute("SELECT bill_id, count(*) FROM bill_versions WHERE bill_id IS NOT NULL GROUP BY 1").fetchall()
    )
    for bid, lbl, vdate, vcode in db.execute(
        """WITH ranked AS (
             SELECT bill_id, coalesce(nullif(trim(label), ''), version_code) AS lbl, version_date, version_code,
                    row_number() OVER (PARTITION BY bill_id ORDER BY version_date DESC NULLS LAST, version_code ASC) AS rn
             FROM bill_versions WHERE bill_id IS NOT NULL
           )
           SELECT bill_id, lbl, version_date, version_code FROM ranked WHERE rn <= 8 ORDER BY bill_id, rn"""
    ).fetchall():
        versions_by_bill[bid].append([clean_text(lbl), clean_text(vdate), clean_text(vcode)])

    # 7. Vote and amendment counts per bill
    vote_counts = dict(
        db.execute("SELECT bill_id, count(*) FROM roll_call_votes WHERE bill_id IS NOT NULL GROUP BY 1").fetchall()
    )
    amend_counts = dict(
        db.execute("SELECT amended_bill_id, count(*) FROM amendments WHERE amended_bill_id IS NOT NULL GROUP BY 1").fetchall()
    )

    # Assemble per-bill payloads
    items: list[tuple[str, dict]] = []
    for bid, (origin, intro, law_no) in bills_meta.items():
        st_map = stages_by_bill.get(bid, {})
        origin_label = "Senate" if origin.lower() == "senate" else "House" if origin.lower() == "house" else "Origin chamber"
        other_label = "House" if origin_label == "Senate" else "Senate" if origin_label == "House" else "Other chamber"
        stages: list[list[str]] = []
        intro_d = st_map.get("introduced") or intro
        if intro_d:
            stages.append(["Introduced", intro_d])
        if "committee" in st_map:
            stages.append(["Committee", st_map["committee"]])
        if "passed_chamber" in st_map:
            stages.append([f"Passed {origin_label}", st_map["passed_chamber"]])
        if "cleared" in st_map:
            stages.append([f"Passed {other_label}", st_map["cleared"]])
        elif "other_chamber" in st_map:
            stages.append([f"In {other_label}", st_map["other_chamber"]])
        if "presented" in st_map:
            stages.append(["Sent to President", st_map["presented"]])
        if "law" in st_map:
            stages.append(["Became law", st_map["law"]])
        elif "vetoed" in st_map:
            stages.append(["Vetoed", st_map["vetoed"]])
        elif "failed" in st_map:
            stages.append(["Failed", st_map["failed"]])

        c_tot, c_with = cospon_totals.get(bid, (0, 0))
        payload: dict = {
            "counts": {
                "actions": int(action_counts.get(bid, 0)),
                "distinctActions": int(distinct_counts.get(bid, 0)),
                "cosponsors": int(c_tot),
                "withdrawn": int(c_with),
                "committees": len(comms_by_bill.get(bid, [])),
                "versions": int(version_counts.get(bid, 0)),
                "votes": int(vote_counts.get(bid, 0)),
                "amendments": int(amend_counts.get(bid, 0)),
            },
            "stages": stages,
            "actions": actions_by_bill.get(bid, []),
            "parties": cospon_parties.get(bid, []),
            "cosponsors": cospon_sample.get(bid, []),
            "committees": comms_by_bill.get(bid, []),
            "versions": versions_by_bill.get(bid, []),
        }
        if law_no:
            payload["law"] = law_no
        if bid in summaries_by_bill:
            payload["summary"] = summaries_by_bill[bid]
        key = canonical_key(["VARCHAR"], [bid])
        if not key:
            raise ValueError(f"Could not encode bill key {bid}")
        items.append((key, payload))

    print(f"Prepared {len(items)} bill summaries in {time.monotonic() - t0:.1f}s", flush=True)
    return items


def build_committees(db: duckdb.DuckDBPyConnection) -> list[tuple[str, dict]]:
    t0 = time.monotonic()

    comm_rows = db.execute(
        """SELECT system_code, chamber, name, update_date, is_current, website_url, parent_system_code
           FROM committees WHERE system_code IS NOT NULL ORDER BY system_code"""
    ).fetchall()

    subs_by_parent: dict[str, list[dict]] = defaultdict(list)
    for code, _ch, name, _upd, is_curr, _web, parent in comm_rows:
        if parent:
            subs_by_parent[clean_text(parent).lower()].append(
                {"id": clean_text(code).lower(), "n": clean_text(name), "cur": bool(is_curr)}
            )

    # Latest Congress roster per committee_code / system_code
    roster_cong: dict[str, int] = {}
    roster_members: dict[str, list[dict]] = defaultdict(list)
    roster_parties: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))

    # Map normalized member names from members table too
    member_full = {
        bid: clean_text(full) or clean_text(f"{first or ''} {last or ''}")
        for bid, full, first, last in db.execute(
            "SELECT bioguide_id, name_official_full, name_first, name_last FROM members WHERE bioguide_id IS NOT NULL"
        ).fetchall()
    }

    for scode, cong, bid, fname, lname, party, st, pos in db.execute(
        """WITH latest AS (
             SELECT lower(trim(system_code)) AS scode, max(try_cast(congress AS INTEGER)) AS max_c
             FROM committee_assignments
             WHERE system_code IS NOT NULL AND try_cast(congress AS INTEGER) IS NOT NULL
             GROUP BY 1
           )
           SELECT l.scode, l.max_c, a.bioguide_id, a.name_first, a.name_last, a.party, a.state, a.position
           FROM latest l
           JOIN committee_assignments a
             ON lower(trim(a.system_code)) = l.scode AND try_cast(a.congress AS INTEGER) = l.max_c
           ORDER BY l.scode,
                    CASE
                      WHEN lower(coalesce(a.position, '')) IN ('chair', 'chairman', 'chairwoman', 'co-chair') THEN 0
                      WHEN lower(coalesce(a.position, '')) LIKE 'ranking%' THEN 1
                      WHEN lower(coalesce(a.position, '')) LIKE 'vice%' THEN 2
                      ELSE 3
                    END,
                    a.name_last ASC NULLS LAST, a.name_first ASC NULLS LAST"""
    ).fetchall():
        roster_cong[scode] = int(cong)
        b = clean_text(bid)
        name = member_full.get(b) or clean_text(f"{fname or ''} {lname or ''}")
        p = clean_text(party)
        s = clean_text(st)
        role = clean_text(pos)
        entry = {"n": name}
        if b:
            entry["id"] = b
        if p:
            entry["p"] = p
            roster_parties[scode][p] += 1
        if s:
            entry["st"] = s
        if role:
            entry["r"] = role
        roster_members[scode].append(entry)

    # Bill referrals count & latest 8 referred bills
    ref_counts = dict(
        db.execute(
            "SELECT lower(trim(system_code)), count(DISTINCT bill_id) FROM bill_committees WHERE system_code IS NOT NULL GROUP BY 1"
        ).fetchall()
    )
    refs_by_comm: dict[str, list[dict]] = defaultdict(list)
    for scode, bid, cong, title, intro, sponsor in db.execute(
        """WITH joined AS (
             SELECT DISTINCT lower(trim(bc.system_code)) AS scode, bc.bill_id,
                    try_cast(b.congress AS INTEGER) AS c, b.title, b.introduced_date, b.sponsor_full_name
             FROM bill_committees bc
             JOIN congress_bills b USING (bill_id)
             WHERE bc.system_code IS NOT NULL
           ),
           ranked AS (
             SELECT *,
                    row_number() OVER (PARTITION BY scode ORDER BY introduced_date DESC NULLS LAST, bill_id DESC) AS rn
             FROM joined
           )
           SELECT scode, bill_id, c, title, introduced_date, sponsor_full_name
           FROM ranked WHERE rn <= 8 ORDER BY scode, rn"""
    ).fetchall():
        refs_by_comm[scode].append(
            {
                "id": bid,
                "c": int(cong) if cong is not None else 0,
                "t": clean_text(title, 200),
                "d": clean_text(intro),
                "sp": clean_text(sponsor),
            }
        )

    items: list[tuple[str, dict]] = []
    for raw_code, _ch, _name, upd, _is_curr, web, _parent in comm_rows:
        code = clean_text(raw_code).lower()
        mems = roster_members.get(code, [])
        leaders = [m for m in mems if m.get("r") and any(k in m["r"].lower() for k in ("chair", "ranking"))]
        parties = sorted(roster_parties.get(code, {}).items(), key=lambda kv: (-kv[1], kv[0]))
        subs = sorted(subs_by_parent.get(code, []), key=lambda s: (not s["cur"], s["n"]))
        payload: dict = {
            "counts": {
                "members": len(mems),
                "subcommittees": len(subs),
                "referrals": int(ref_counts.get(code, 0)),
            },
            "rosterCongress": roster_cong.get(code),
            "updated": clean_text(upd),
            "leaders": leaders[:4],
            "members": mems,
            "parties": [[p, c] for p, c in parties],
            "subcommittees": subs,
            "referrals": refs_by_comm.get(code, []),
        }
        w = clean_text(web)
        if w.startswith("https://") or w.startswith("http://"):
            payload["web"] = w
        key = canonical_key(["VARCHAR"], [raw_code])
        if not key:
            raise ValueError(f"Could not encode committee key {raw_code}")
        items.append((key, payload))

    print(f"Prepared {len(items)} committee summaries in {time.monotonic() - t0:.1f}s", flush=True)
    return items


def build_publishers(db: duckdb.DuckDBPyConnection) -> dict[str, dict]:
    pubs = {}
    for pid, name, home, idx_url, src_url in db.execute(
        "SELECT publisher_id, name, homepage_url, scorecard_index_url, source_url FROM scorecard_publishers WHERE publisher_id IS NOT NULL ORDER BY name"
    ).fetchall():
        url = clean_text(idx_url) or clean_text(home) or clean_text(src_url)
        if url and not (url.startswith("https://") or url.startswith("http://")):
            url = ""
        nm = clean_text(name)
        if nm:
            pubs[nm.lower()] = {"id": clean_text(pid), "name": nm, **({"url": url} if url else {})}
    return pubs


def build(catalog_path: Path, files_dir: Path, output: Path) -> dict:
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    if duckdb.__version__ != "2.0.1":
        raise ValueError("Use DuckDB 2.0.1")
    catalog = json.loads(catalog_path.read_bytes())

    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()

        def put(value):
            binary = isinstance(value, bytes)
            data = value if binary else compact(value)
            if not binary and len(data) > INDEX_MOD["LIMIT"]:
                raise ValueError(f"Oversized directory node: {len(data)} bytes")
            sha = digest(data)
            (stage / (sha + (".parquet" if binary else ".json"))).write_bytes(data)
            return sha

        with duckdb.connect(
            config={
                "memory_limit": "3GiB",
                "threads": 4,
                "temp_directory": tmp,
                "max_temp_directory_size": "8GiB",
                "preserve_insertion_order": False,
            }
        ) as db:
            db.execute("SET TimeZone='UTC'")
            dep_hashes, stamps = bind_tables(db, catalog, files_dir)

            entries = {}
            report = {}
            for table_id, builder, deps in (
                ("members", build_members, MEMBER_DEPS),
                ("congress_bills", build_bills, BILL_DEPS),
                ("committees", build_committees, COMMITTEE_DEPS),
            ):
                items = builder(db)
                stats = dict(files=0, groups=0)
                root = write_index(table_id, key_batches(items), put, stats)
                entries[table_id] = {
                    "root": root,
                    "deps": {d: dep_hashes[d] for d in deps},
                }
                report[table_id] = {"rows": len(items), **stats}
                print(f"Indexed {table_id}: rows={len(items)}, files={stats['files']}, groups={stats['groups']}", flush=True)

            publishers = build_publishers(db)

        if any(p.stat() != st for p, st in stamps.items()):
            raise ValueError("Inputs changed during build")

        manifest_obj = {
            "version": 1,
            "policy": "dashboard-summaries-1",
            "tables": entries,
            "publishers": {
                "deps": {d: dep_hashes[d] for d in PUBLISHER_DEPS},
                "items": publishers,
            },
        }
        pin = put(manifest_obj)
        stage.rename(output)
        return {"sha256": pin, "report": report, "publishers": len(publishers)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("files", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = build(args.catalog, args.files, args.output)
    print(json.dumps(result))
