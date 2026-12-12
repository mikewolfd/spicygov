"""Build one deterministic v2 profile index from a bounded set of public records."""

import hashlib
import json
import math
import re
from collections import defaultdict
from datetime import date
from itertools import groupby
from pathlib import Path

KEY_RULES = json.loads((Path(__file__).resolve().parents[1] / "lib/profile-key-rules.json").read_bytes())
if KEY_RULES["version"] != 1:
    raise ValueError("Unsupported profile key encoding")
NULL_COMPONENT = "null:v1"

MAX_BYTES = 256 * 1024
MAX_SPILL_BYTES = 64 * 1024**2  # DuckDB cap shared by the table builder and batch estimator.
# ECMAScript String.trim whitespace, excluding controls which are always invalid.
BLANK = " \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
TIMESTAMP = re.compile(
    r"(\d{4}-\d\d-\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(?:Z|([+-])(\d\d):(\d\d))?", re.ASCII
)


def _literal(value):
    if (type(value) is not str or not value.strip(BLANK) or re.search(r"[\x00-\x1f\x7f]", value)
            or len(value.encode("utf-16-le")) > 4096):
        raise ValueError("Invalid profile literal")


def _days(value):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Invalid date")
    # JS supports year 0000. Shift it by one complete Gregorian cycle for datetime.
    if value.startswith("0000"):
        return _days("0400" + value[4:]) - 146097
    return (date.fromisoformat(value) - date(1970, 1, 1)).days


def _nanoseconds(value):
    match = TIMESTAMP.fullmatch(value)
    if not match:
        raise ValueError("Invalid timestamp")
    day, hours, minutes, seconds, fraction, sign, oh, om = match.groups("0")
    h, m, s, offset_h, offset_m = map(int, (hours, minutes, seconds, oh, om))
    if max(h, offset_h) > 23 or max(m, s, offset_m) > 59:
        raise ValueError("Invalid clock or offset")
    offset = (offset_h * 60 + offset_m) * (-1 if sign == "-" else 1)
    utc_seconds = ((_days(day) * 24 + h) * 60 + m - offset) * 60 + s
    return utc_seconds * 10**9 + int(fraction.ljust(9, "0"))


def _component(kind, value):
    _literal(value)
    if kind == "DATE":
        _days(value)
        return "string:" + value
    if kind == "VARCHAR":
        return "string:" + value
    if kind == "TIMESTAMP WITH TIME ZONE":
        return f"bigint:{_nanoseconds(value)}"
    if kind in ("BIGINT", "INTEGER") and re.fullmatch(r"-?[0-9]+", value):
        n = int(value)
        bound = 2**63 if kind == "BIGINT" else 2**31
        if -bound <= n < bound:
            return f"bigint:{n}" if kind == "BIGINT" else f"number:{n}"
    raise ValueError("Unsupported key type or invalid literal")


def _compact(value, *, sort_keys=False):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=sort_keys, allow_nan=False)


def canonical_key(types, values, *, nullable=()):
    """Mirror lib/filter-values.ts filterKey for literals in declared column order."""
    if (not isinstance(types, (list, tuple)) or not isinstance(values, (list, tuple))
            or not types or len(types) != len(values)):
        raise ValueError("Expected one literal per key column")
    return _compact([NULL_COMPONENT if v is None and i in nullable else _component(t, v)
                     for i, (t, v) in enumerate(zip(types, values, strict=True))])


# The encoded bigint tag is shared by int64 values and epoch nanoseconds.
MIN_NS = _nanoseconds("0000-01-01T00:00:00+23:59")
MAX_NS = _nanoseconds("9999-12-31T23:59:59.999999999-23:59")


def _check_key(key, table=None):
    if type(key) is not str or not key.startswith('["') or len(key) > MAX_BYTES:
        raise ValueError("Invalid encoded key")
    try:
        parts = json.loads(key)
    except RecursionError as exc:
        raise ValueError("Nested profile key") from exc
    if not isinstance(parts, list) or not parts or _compact(parts) != key:
        raise ValueError("Noncanonical key")
    for i, part in enumerate(parts):
        if part == NULL_COMPONENT and table == "sam_entities":
            rule = KEY_RULES["tables"][table]
            if len(parts) == len(rule["key"]) and rule["key"][i] in rule["null"]:
                continue
        tag, _, value = part.partition(":") if type(part) is str else ("", "", "")
        _literal(value)
        if tag == "string":
            continue
        if re.fullmatch(r"0|-?[1-9][0-9]*", value):
            n = int(value)
            if ((tag == "number" and -2**31 <= n < 2**31)
                    or (tag == "bigint" and MIN_NS <= n <= MAX_NS)):
                continue
        raise ValueError("Invalid encoded component")


def _check_payload(value, depth=3):
    # The block, records array and key/value pair already use three JSON levels.
    if type(value) in (dict, list):
        if depth >= 12:
            raise ValueError("Profile exceeds JSON depth limit")
        if isinstance(value, dict) and not all(type(k) is str for k in value):
            raise ValueError("Expected string object keys")
        for child in value.values() if isinstance(value, dict) else value:
            _check_payload(child, depth + 1)
    elif type(value) in (int, float):
        if abs(value) > 2**53 - 1 or not math.isfinite(value):
            raise ValueError("Unsafe JSON number")
    elif value is not None and type(value) not in (str, bool):
        raise ValueError("Unsupported payload value")


def _encode_entries(entries, table=None):
    records = {}
    for key, payload in entries:
        _check_key(key, table)
        if key in records:
            raise ValueError("Duplicate profile key")
        if type(payload) is not dict:
            raise ValueError("Expected a profile object")
        _check_payload(payload)
        pair = _compact([key, payload], sort_keys=True).encode()
        if len(pair) > MAX_BYTES:
            raise ValueError("Oversized profile")
        records[key] = pair

    return records


def _store(data, put):
    if len(data) > MAX_BYTES:
        raise ValueError("Oversized leaf at split limit")
    digest = hashlib.sha256(data).hexdigest()
    put(digest, data)
    return digest


def _directory(table, prefix, children, put):
    return _store(_compact(dict(version=2, table=table, prefix=prefix, children=children)).encode(), put)


def _header(table, prefix):
    return _compact(dict(version=2, table=table, prefix=prefix, records=[])).encode()


def _size(header, records, keys):
    return len(header) + sum(len(records[k]) for k in keys) + max(0, len(keys) - 1)


def _leaf(header, records, keys, put):
    # Fill the empty array without serializing payloads again.
    return _store(header[:-2] + b",".join(records[k] for k in keys) + b"]}", put)


def _groups(keys, offset, width):
    groups = defaultdict(list)
    for key in keys:
        digest = hashlib.sha256(key.encode()).hexdigest()
        groups[digest[offset:offset + width]].append(key)
    return sorted(groups.items())


def build_blocks(table, entries, put, *, target_bytes=65536):
    """Emit content-addressed blocks to put(digest, bytes). Only a returned root is usable."""
    _literal(table)
    if type(target_bytes) is not int or not 0 < target_bytes <= MAX_BYTES:
        raise ValueError("Invalid leaf target")
    records = _encode_entries(entries)

    def emit(prefix, keys):
        header = _header(table, prefix)
        if len(keys) <= 1 or len(prefix) == 6 or _size(header, records, keys) <= target_bytes:
            return _leaf(header, records, keys, put)
        children = {p: emit(prefix + p, group) for p, group in _groups(keys, len(prefix), 2)}
        return _directory(table, prefix, children, put)

    # Unicode scalar order equals UTF-8 byte order, preserved during partitioning.
    return emit("", sorted(records))


def _partition(table, prefix, records, put):
    keys = sorted(records)
    header = _header(table, prefix)
    if _size(header, records, keys) <= 128 * 1024:
        return _leaf(header, records, keys, put)
    # Keep all siblings the same width. Choose before writing any child.
    groups = _groups(keys, 2, 1)
    if any(_size(_header(table, prefix + p), records, group) > MAX_BYTES for p, group in groups):
        groups = _groups(keys, 2, 2)
    children = {p: _leaf(_header(table, prefix + p), records, group, put) for p, group in groups}
    return _directory(table, prefix, children, put)


def build_partitioned(table, entries, put):
    """Consume entries sorted by the first SHA-256 byte, retaining one partition."""
    _literal(table)
    children = {}
    for prefix, group in groupby(entries, lambda pair: hashlib.sha256(pair[0].encode()).hexdigest()[:2]):
        if children and prefix <= next(reversed(children)):
            raise ValueError("Profile partitions are out of order")
        children[prefix] = _partition(table, prefix, _encode_entries(group, table), put)
    if not children:
        return _leaf(_header(table, ""), {}, [], put)
    return _directory(table, "", children, put)
