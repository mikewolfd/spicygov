"""Export the pinned SpicyDocs identifier grammar for the public site."""

import argparse
import json

from spicy_docs.interpretation.citation_grammar import _FR_CITATION_FORM
from spicy_docs.schemas.tables import DASH_SPELLINGS
from spicy_docs.sources.congress.bill_status import _BILL_ID as BILL_ID
from spicy_docs.sources.congress.bill_status import _PACKAGE as BILL_PACKAGE
from spicy_docs.sources.congress.bill_versions import VERSION_CODES


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_revision", help="Revision used to install spicy_docs.")
    args = parser.parse_args()
    print(json.dumps({
        "sourceRevision": args.source_revision,
        "federalRegister": _FR_CITATION_FORM.pattern.replace("(?P<", "(?<"),
        "dashSpellings": DASH_SPELLINGS,
        "billIdentity": BILL_ID.pattern,
        "billPackage": BILL_PACKAGE.pattern,
        "billVersions": {entry.slug: entry.govinfo_suffix for entry in VERSION_CODES},
    }, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
