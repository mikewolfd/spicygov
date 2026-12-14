"""Export the pinned SpicyDocs identifier grammar for the public site."""

import argparse
import json

from spicy_docs.interpretation.citation_grammar import _FR_CITATION_FORM
from spicy_docs.schemas.tables import DASH_SPELLINGS
from spicy_docs.sources.congress.bill_status import _BILL_ID as BILL_ID
from spicy_docs.sources.congress.bill_status import _PACKAGE as BILL_PACKAGE
from spicy_docs.sources.congress.bill_versions import VERSION_CODES
from spicy_docs_citations.bills import _BILL_DESIGNATOR as BILL_DESIGNATOR
from spicy_docs_citations.bills import _SPELLED_RESOLUTION_PARSE as SPELLED_RESOLUTION
from spicy_docs_citations.grammars.catalog_shapes import _DOCKET_BARE as DOCKET_BARE
from spicy_docs_citations.grammars.catalog_shapes import _PUBLISHED_RIN as PUBLISHED_RIN
from spicy_docs_citations.grammars.federal_register import (
    FEDERAL_REGISTER_DOCUMENT_NUMBER as FR_DOCUMENT_NUMBER,
)
from spicy_docs_citations.grammars.reports import CRS_REPORT_PATTERN
from spicy_docs_citations.grammars.reports import GAO_PRODUCT_KEY_PATTERN as GAO_REPORT


def _expand_inline_ci(pattern: str) -> str:
    """Convert Python (?i:...) inline flags to portable JS character classes."""
    out: list[str] = []
    i = 0
    n = len(pattern)
    while i < n:
        if pattern.startswith("(?i:", i):
            i += 4
            depth = 1
            in_class = False
            out.append("(?:")
            while i < n and depth > 0:
                ch = pattern[i]
                if ch == "\\" and i + 1 < n:
                    out.append(pattern[i:i + 2])
                    i += 2
                    continue
                if in_class:
                    if ch == "]":
                        in_class = False
                    out.append(ch)
                    i += 1
                    continue
                if ch == "[":
                    in_class = True
                    out.append(ch)
                elif ch == "(":
                    depth += 1
                    out.append(ch)
                elif ch == ")":
                    depth -= 1
                    out.append(ch)
                elif ch.isalpha() and ch.isascii():
                    out.append(f"[{ch.upper()}{ch.lower()}]")
                else:
                    out.append(ch)
                i += 1
        else:
            out.append(pattern[i])
            i += 1
    return "".join(out)


def _js_regex(pattern: str) -> str:
    return _expand_inline_ci(pattern.replace("(?P<", "(?<"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_revision", help="Revision used to install spicy_docs.")
    args = parser.parse_args()
    print(json.dumps({
        "sourceRevision": args.source_revision,
        "federalRegister": _js_regex(_FR_CITATION_FORM.pattern),
        "federalRegisterDocument": FR_DOCUMENT_NUMBER,
        "dashSpellings": DASH_SPELLINGS,
        "billIdentity": BILL_ID.pattern,
        "billDesignator": BILL_DESIGNATOR,
        "billSpelledResolution": SPELLED_RESOLUTION.pattern,
        "billPackage": BILL_PACKAGE.pattern,
        "billVersions": {entry.slug: entry.govinfo_suffix for entry in VERSION_CODES},
        "regsgovDocket": _js_regex(DOCKET_BARE.pattern),
        "rin": PUBLISHED_RIN.pattern,
        "gaoReport": GAO_REPORT,
        "crsReport": CRS_REPORT_PATTERN,
    }, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
