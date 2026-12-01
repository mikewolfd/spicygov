# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==1.5.5"]
# ///
"""Build the SpicyGov congressional topic files from pinned Congress Explorer data.

Run uv run --script scripts/build-congress-topics.py --cache /path/to/cache.
For an offline text read, --text-shards accepts the matching CT search release
directory containing dataset.json, SHA256SUMS and prepared/archive-*.parquet.
"""
import argparse
import concurrent.futures
import hashlib
import json
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import Request, urlopen

import duckdb

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = "https://congressional-data.spicygov.ai"
RELEASE = "60e9781ee0b7b2df09a269e55311e2657696f82f129c57dd8d5edfa9e91aced7"
TEXT_SHA = "a36e219e62cc54332e413b170cb5b43e3a6d95f34e88acd786412bf9de99bb61"
TEXT_SHARD_SUMS = "41ef504fb9b056806ffc0669bbd0261e0a6c3698667a8651e7276cb1254cb13d"
BASE = f"{ARCHIVE}/viewer-publications/releases/{RELEASE}"
TEXT = f"{ARCHIVE}/derived/body_text/{TEXT_SHA}.parquet"
TERM = "drinking water"
TESTIMONY = ["witness-statement", "prepared-statement", "witness-testimony", "testimony"]
# The archive retains both Congress.gov meeting labels and House XML type codes.
HEARINGS = ["Hearing", "Open Hearing", "Closed Hearing", "Joint Open Hearing", "HHRG"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def cached(cache, name, url, bound):
    path = cache / name
    if not path.exists():
        with urlopen(Request(url, headers={"User-Agent": "SpicyGov topic index"}), timeout=30) as response:
            data = response.read(bound + 1)
        if len(data) > bound:
            raise ValueError(f"{url} exceeds its source size limit")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return path


def load_tables(db, cache):
    manifest = json.loads(cached(cache, "manifest.json", BASE + "/manifest.json", 4_000_000).read_bytes())
    files = {f["name"]: f for f in manifest["files"]}
    identity = [manifest["schema_version"], [[f[k] for k in ("name", "sha256", "size", "rows")] for f in files.values()]]
    if sha(json.dumps(identity, separators=(",", ":")).encode()) != RELEASE:
        raise ValueError("Archive manifest identity differs from the selected release")
    for name in ("bills", "meetings", "detail", "sources", "witnesses"):
        f = files[name + ".parquet"]
        path = cached(cache, f["name"], BASE + "/" + f["name"], f["size"])
        if path.stat().st_size != f["size"] or sha(path.read_bytes()) != f["sha256"]:
            raise ValueError(f"Source file differs from the release: {name}")
        db.read_parquet(str(path), file_row_number=True).create_view(name)


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.pdfs = {}

    def handle_starttag(self, tag, attrs):
        href = dict(attrs).get("href") or ""
        url = urlsplit(urljoin("https://docs.house.gov/", href))
        if tag == "a" and url.hostname == "docs.house.gov" and url.path.lower().endswith(".pdf"):
            self.pdfs[unquote(url.path.rsplit("/", 1)[-1])] = url._replace(scheme="https").geturl()


def house_links(cache, event):
    url = f"https://docs.house.gov/Committee/Calendar/ByEvent.aspx?EventID={event}"
    parser = Links()
    parser.feed(cached(cache, f"house/{event}.html", url, 4_000_000).read_text(encoding="utf-8-sig"))
    return parser.pdfs


def verified_house_pdf(cache, row, links):
    url = links.get(row["filename"])
    if url and row["body"]:
        # A House meeting may list multiple editions with the same filename.
        path = cached(cache, "house/" + sha(url.encode()) + ".pdf", url, row["saved_bytes"] + 5_000_000)
        if sha(path.read_bytes()) == row["body"]:
            return url
    return None


def text_reader(db, directory):
    if directory:
        metadata = json.loads((directory / "dataset.json").read_bytes())
        if metadata["release_id"] != RELEASE or directory.name != TEXT_SHA:
            raise ValueError("Text shards belong to another release")
        sums = (directory / "SHA256SUMS").read_bytes()
        if sha(sums) != TEXT_SHARD_SUMS:
            raise ValueError("The local shard manifest differs from the verified CT text export")
        checksums = {name: digest for digest, name in (line.split() for line in sums.decode().splitlines())}
        checked = set()

    def read(body, key):
        if not directory:
            return db.execute("""
                SELECT text, page_offsets, lower(hex(text_sha256)) FROM read_parquet(?)
                WHERE saved_body = from_hex(?)""", [TEXT, body]).fetchone()
        name = f"prepared/archive-{body[:2]}.parquet"
        path = directory / name
        if name not in checked:
            if sha(path.read_bytes()) != checksums[name]:
                raise ValueError(f"Text shard differs from its checksum: {name}")
            checked.add(name)
        return db.execute("""
            SELECT body, page_offsets, text_sha256 FROM read_parquet(?)
            WHERE member_key = ? AND saved_body_sha256 = ? AND text_status = 'Selected text'
        """, [str(path), key, body]).fetchone()

    return read


def pages_of(text):
    if not text or not text[0] or not text[1]:
        return []
    body, offsets, digest = text
    data = body.encode()
    if sha(data) != digest or offsets[0] != 0 or offsets != sorted(offsets) or offsets[-1] > len(data):
        raise ValueError("Statement text or PDF page offsets failed verification")
    # CT's physical PDF page starts are UTF-8 byte offsets, including blank pages.
    return [" ".join(data[a:b].decode().split()) for a, b in zip(offsets, [*offsets[1:], len(data)])]


def build(args):
    db = duckdb.connect()
    load_tables(db, args.cache)
    db.execute("SET threads=1")
    db.execute("""CREATE TEMP TABLE legislative_subjects AS
        SELECT bill_id, coalesce(short_title, title) AS title, subjects
        FROM bills WHERE len(subjects) > 0 ORDER BY bill_id""")
    db.execute("""CREATE TEMP TABLE hearings AS
        WITH h AS (SELECT * FROM meetings WHERE meeting_type IN (SELECT unnest(?))),
        pdf_links AS (
            SELECT list_row, first(url ORDER BY is_saved DESC, ordinal) AS pdf
            FROM sources WHERE starts_with(url,'https://') AND ends_with(lower(url),'.pdf')
            AND coalesce(member_path,'')='' GROUP BY list_row),
        documents AS (
            SELECT h.event_id, list(struct_pack(kind := t.source, package := t.package_id,
                        key := lower(hex(d.link_key)), filename := d.filename, pdf := p.pdf)
                        ORDER BY t.source DESC, t.list_row) docs
            FROM h, unnest(h.transcripts) u(t)
            JOIN detail d ON d.file_row_number = t.list_row AND NOT d.hidden
            LEFT JOIN pdf_links p ON p.list_row = t.list_row
            WHERE t.source IN ('printed_hearing', 'committee_transcript')
            GROUP BY h.event_id)
        SELECT h.event_id::INTEGER AS event_id, h.congress, h.title, h.meeting_date::VARCHAR AS date,
               h.meeting_type, h.subject_keys, coalesce(documents.docs, []) AS transcripts
        FROM h LEFT JOIN documents USING (event_id) ORDER BY h.event_id""", [HEARINGS])

    result = db.execute("""WITH attached AS (
            SELECT h.event_id, d.* FROM hearings h
            JOIN detail d ON list_contains(d.meeting_keys, h.event_id::VARCHAR)
            WHERE contains(lower(h.title), ?) AND NOT d.hidden AND d.format='pdf'
              AND list_has_any(d.document_kind, ?))
        SELECT a.event_id, lower(hex(a.link_key)) AS key, a.filename,
               lower(hex(a.saved_body)) AS body, a.saved_bytes,
               (SELECT list(DISTINCT w.name ORDER BY w.name) FROM witnesses w
                WHERE w.event_id=a.event_id AND list_contains(a.witness_keys,w.witness_key)) AS names,
               (SELECT url FROM sources s WHERE s.list_row=a.file_row_number AND s.is_saved
                AND coalesce(s.member_path,'')='' AND starts_with(lower(s.url),'https://')
                ORDER BY s.ordinal LIMIT 1) AS publisher
        FROM attached a ORDER BY a.event_id, key""", [TERM, TESTIMONY])
    names = [c[0] for c in result.description]
    statements = [dict(zip(names, record)) for record in result.fetchall()]
    ids = sorted({r["event_id"] for r in statements})
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        calendar = dict(zip(ids, pool.map(lambda event: house_links(args.cache, event), ids)))
        preferred = list(pool.map(lambda r: verified_house_pdf(args.cache, r, calendar[r["event_id"]]), statements))
    read_text = text_reader(db, args.text_shards)
    db.execute("""CREATE TEMP TABLE testimony(event_id INTEGER, key VARCHAR, filename VARCHAR,
        names VARCHAR[], body VARCHAR, publisher VARCHAR, verified_pdf VARCHAR, pages VARCHAR[])""")
    for r, original in zip(statements, preferred):
        text = read_text(r["body"], r["key"]) if r["body"] else None
        db.execute("INSERT INTO testimony VALUES (?,?,?,?,?,?,?,?)", [
            r["event_id"], r["key"], r["filename"], r["names"] or [], r["body"],
            r["publisher"], original, pages_of(text)])

    assets = {}
    target = ROOT / "public/topics/congress"
    target.mkdir(parents=True, exist_ok=True)
    for table in ("legislative_subjects", "hearings", "testimony"):
        path = target / (table + ".parquet")
        db.table(table).write_parquet(str(path), compression="zstd")
        assets[table] = dict(bytes=path.stat().st_size, rows=db.table(table).count("*").fetchone()[0],
                             sha256=sha(path.read_bytes()))
    receipt = dict(release=RELEASE, manifest=BASE + "/manifest.json", text=TEXT, term=TERM,
                   hearingTypes=HEARINGS, testimonyKinds=TESTIMONY, assets=assets)
    (ROOT / "lib/congress-topic-index.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--text-shards", type=Path)
    build(parser.parse_args())
