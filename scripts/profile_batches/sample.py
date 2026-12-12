"""Read small key samples for private sizing. Range samples never verify an entire file."""
import argparse
from contextlib import closing
import hashlib
import http.client
import io
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

import pyarrow as pa
import pyarrow.parquet as pq

HOST = "data.spicygov.ai"
MIB = 1024 ** 2
MAX_FILE_BYTES = 12 * MIB
MAX_TOTAL_BYTES = 192 * MIB


class Ranges(io.RawIOBase):
    """A sequential-use Parquet input pinned to a strong HTTP file version."""

    def __init__(self, member, budget, limit=MAX_FILE_BYTES):
        self.limit = limit
        self.size = member["byteSize"]
        self.offset = 0
        self.budget = budget
        self.used = 0
        self.parts = []
        url = urlsplit(member["url"])
        if (url.scheme != "https" or url.netloc != HOST or url.query or url.fragment
                or not url.path.startswith("/generations/") or not url.path.endswith(".parquet")
                or ".." in url.path or "%" in url.path):
            raise ValueError("Expected a selected public Parquet URL")
        self.path = url.path
        self.conn = http.client.HTTPSConnection(HOST, timeout=10)
        self.headers = {"User-Agent": "SpicyGov-Profile-Sizing/1.0", "Accept-Encoding": "identity"}
        try:
            self.conn.request("HEAD", self.path, headers=self.headers)
            with self.conn.getresponse() as response:
                self.etag = response.getheader("ETag", "")
                if (response.status != 200 or not re.fullmatch(r'"[!#-~]+"', self.etag)
                        or member.get("etag", self.etag) != self.etag
                        or response.getheader("Content-Length") != str(self.size)):
                    raise ValueError("Unverified file version or size")
                response.read()
        except Exception:
            self.close()
            raise

    def close(self):
        if hasattr(self, "conn"):
            self.conn.close()
        super().close()

    def tell(self):
        return self.offset

    def seek(self, delta, whence=0):
        pos = (0, self.offset, self.size)[whence] + delta
        if not 0 <= pos <= self.size:
            raise ValueError("Invalid Parquet seek")
        self.offset = pos
        return pos

    def readable(self):
        return True

    def seekable(self):
        return True

    def read(self, length=-1):
        start = self.offset
        end = self.size if length < 0 else min(self.size, start + length)
        size = end - start
        if not size:
            return b""
        if size + self.used > self.limit or size > self.budget[0] or len(self.parts) >= 32:
            raise ValueError("Range budget exceeded")
        self.used += size
        self.budget[0] -= size
        interval = f"{start}-{end-1}"
        headers = {**self.headers, "Range": "bytes=" + interval, "If-Match": self.etag}
        self.conn.request("GET", self.path, headers=headers)
        with self.conn.getresponse() as response:
            if (response.status != 206 or response.getheader("ETag") != self.etag
                    or response.getheader("Content-Range") != f"bytes {interval}/{self.size}"
                    or response.getheader("Content-Length") != str(size)
                    or response.getheader("Content-Encoding", "identity") != "identity"):
                raise ValueError("Unverified range response")
            data = response.read(size + 1)
        if len(data) != size:
            raise ValueError("Truncated range")
        self.parts.append([start, end, hashlib.sha256(data).hexdigest()])
        self.offset = end
        return data


def sample(table, local, remote, budget, extra_bytes, limit=MAX_FILE_BYTES):
    # Prefer a retained file. Never count a missing file as a verified empty table.
    files = [m for m in table["members"] if m["rows"] >= 5]
    if not files:
        raise ValueError("No member has five rows")
    member = next((m for m in files if m["sha256"] in local), files[0])
    path = local.get(member["sha256"])
    digest, family, name = table["artifactDigest"], table["family"], table["id"]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest or "") or not re.fullmatch(
            r"sha256:[0-9a-f]{64}", member["sha256"] or ""):
        raise ValueError("Missing generation or file digest")
    prefix = f"https://{HOST}/generations/{family}/{digest[7:]}/{name}"
    if member["url"] != prefix + ".parquet" and not member["url"].startswith(prefix + "/"):
        raise ValueError("Member outside the selected table generation")
    if not path and not remote:
        raise ValueError("No retained match and remote reads disabled")
    receipt = dict(id=table["id"], artifactDigest=table["artifactDigest"], member=member["sha256"],
                   basis="full-file-hash" if path else "conditional-ranges")
    keys = [field["name"] for field in table["key"]]
    with closing(open(path, "rb") if path else Ranges(member, budget, limit)) as source:
        if path:
            if ("sha256:" + hashlib.file_digest(source, "sha256").hexdigest() != member["sha256"]
                    or source.seek(0, 2) != member["byteSize"]):
                raise ValueError("Retained file mismatch")
            source.seek(0)
        with pq.ParquetFile(source, pre_buffer=False) as pf:
            meta = pf.metadata
            if meta.num_rows != member["rows"] or not set(keys).issubset(pf.schema_arrow.names):
                raise ValueError("Published row count or key does not match footer")
            kinds = {"BIGINT": pa.int64(), "INTEGER": pa.int32(), "VARCHAR": pa.string(), "DATE": pa.date32()}
            for field in table["key"]:
                if pf.schema_arrow.field(field["name"]).type != kinds.get(field["type"]):
                    raise ValueError("Key type mismatch or unsupported type")
            choices = []
            for i in range(meta.num_row_groups):
                group = meta.row_group(i)
                if group.num_rows < 5:
                    continue
                columns = [group.column(j) for j in range(group.num_columns)]
                cols = [c for c in columns if c.path_in_schema in keys]
                if len(cols) != len(keys) or sum(c.total_uncompressed_size for c in cols) > 96 * MIB:
                    continue
                choices.append((sum(c.total_compressed_size for c in cols), i))
            if not choices:
                raise ValueError("No bounded row group")
            _, index = min(choices)
            group = meta.row_group(index)
            widest = max((group.column(j) for j in range(group.num_columns)),
                         key=lambda c: c.total_uncompressed_size)
            receipt.update(rowGroup=index, groupRows=group.num_rows, groups=meta.num_row_groups,
                           widest=widest.path_in_schema, columnBytes=widest.total_uncompressed_size)
            batch = next(pf.iter_batches(batch_size=5, row_groups=[index], columns=keys, use_threads=False))
            if batch.nbytes > MIB:
                raise ValueError("Decoded sample exceeds one MiB")
            if batch.num_rows != 5:
                raise ValueError("Short key sample")
            receipt["rows"] = [dict(key=[None if row[k] is None else str(row[k]) for k in keys],
                                    extraBytes=extra_bytes) for row in batch.to_pylist()]
        if not path:
            receipt.update(etag=source.etag, ranges=source.parts, bytesRead=source.used)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, required=True)
    parser.add_argument("--local", type=Path, required=True, help="JSON map from selected SHA-256 to local path")
    parser.add_argument("--allow-ranges", action="store_true")
    parser.add_argument("--extra-bytes", type=int, default=128, help="Hypothetical non-key display bytes per row")
    parser.add_argument("--table", help="Restrict to one large table, e.g. to retry a refusal")
    parser.add_argument("--file-mib", type=int, default=12, choices=range(1, 97), metavar="1..96")
    args = parser.parse_args()
    inventory = json.loads(args.inventory.read_bytes())
    local = json.loads(args.local.read_bytes())
    if inventory["version"] != 1 or inventory["warnings"] or args.extra_bytes < 0:
        parser.error("Invalid inventory, catalog warning or negative sizing scenario")
    budget = [MAX_TOTAL_BYTES]
    samples, errors = [], []
    for t in inventory["tables"]:
        if t["kind"] != "record" or not t["large"] or (args.table and t["id"] != args.table):
            continue
        try:
            result = sample(t, local, args.allow_ranges, budget, args.extra_bytes, args.file_mib * MIB)
            samples.append(result)
            print(t["id"], result["basis"], result.get("bytesRead", 0), file=sys.stderr, flush=True)
        except (OSError, ValueError, http.client.HTTPException, StopIteration) as err:
            errors.append(t["id"])
            print(t["id"], "unmeasured:", err, file=sys.stderr, flush=True)
    print(json.dumps(samples))
    if errors or not samples:
        raise SystemExit("Incomplete sampling. Review unmeasured tables.")


if __name__ == "__main__":
    main()
