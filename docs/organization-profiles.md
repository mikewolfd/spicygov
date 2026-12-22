# Organization profiles

Use **Find by ID** to open a SpicyEntities organization by public ID (such as
`org:096ecfb1a8ccc5b5`), canonical name, former name, alias, or supported
issuer ID (UEI, EIN, SEC CIK, FEC committee ID, LEI, IPEDS, OPEID, FDIC Cert,
ROR, or Wikidata ID). Organization pages use the ordinary profile route and
record reader. It opens after the complete key matches one published row.
**View record** opens that row. Choose a related section to inspect the links
and open the matching Explorer rows. An incomplete scan can continue on the
next page. A verified empty result applies only to the selected source and says
nothing about activity outside it.

[The checked-in release selection](../lib/organization-release.json) records
the schema, file identities and strong ETags of the pinned public files selected
from [SpicyEntities `seed-v67`](https://data.spicygov.ai/spicyentities/publication.v1.json)
(`lookupDate` `2026-11-22`): `organization_crosswalk`, `projected_relationships`,
`entity_identifiers`, `entity_labels`, `entity_redirects`, and the sorted
`search_entities` index. The browser reads the versioned files directly. It
checks the ETag, byte ranges and declared row counts. That public release can
differ in date from the current SpicyGov datasets. To refresh the selection,
compare the public manifest digest, release ID and lock, verify each file's
SHA-256, size, schema, row count, audience and key uniqueness, then check the
served ETag and conditional range response. Recheck identifier joins and the
reviews below.

Search enforces strict public allowlists (`audience = 'publishable'`,
`entity_kind = 'organization'`, approved `label_kind` values, and known public
issuer systems). Private review leads, unapproved aliases, and speculative
relationships never enter search results, page data, or copied SQL. Exact
matches rank ahead of prefix matches; ambiguous names list distinct profiles
without auto-selecting one. Retired (`merged` or `duplicate`), `split`, and
`inactive` records keep their own ID, assign no new activity, and link any
recorded successor separately from `entity_redirects`. Date-bounded former
names and historical identifiers distinguish `current` and `historical` states
relative to the lookup date.

Only active public records can open related activity sections. The federal
Unique Entity ID selects SAM.gov registrations, USAspending recipient records
and award transactions. The federal election committee ID selects committee
history. An employer identification number selects tax filings and grants in
each reporting role. A ten-digit SEC CIK selects SEC filings and reported facts
when those tables are present in the selected catalog. Optional collections
not loaded from an approved public release (parent claims, rulemaking comments,
lobbying filings, and relationship graph) render explicitly as `unavailable`.

Award transaction profiles link back to their dated organization profile with
source locators, snapshot vs. bounded event assignment status, and the
limitation that snapshot assignments do not establish who held an identifier on
the action date. The **Copy DuckDB SQL** action reproduces matching rows of a
single pinned table, and **Copy award round-trip SQL** / **Copy round-trip
DuckDB SQL** emit digest-guarded (`read_blob` SHA-256) DuckDB `httpfs` SQL
pinned to both immutable files.

## Hearing attribution review

The published source can match a listed affiliation by normalized name. A
listing alone does not prove testimony or establish a legal entity. Some
year-only listings use January 1 in the source, so the page shows only the
year in hearing previews. The full source remains available in Explorer.

House hearing event `118599` (witness listing `0b2f7030a643fa32`) reported
“No, but took Oath” in the source XML. It is withheld with zero recipient or
organization paths even if an older relationship table is supplied. Direct
award lookup (such as Native Village of Port Heiden transaction
`9572_01948_-NONE-_90.100_00`) remains accessible independently.

The following source conflicts also remain on hold without removing public
registrations or redirecting IDs:

| Organization ID and federal registration | Evidence requiring separate review |
| --- | --- |
| `org:2ad17000e376c3b4` · `F3JKMDGK3M67` | The registration identifies a [Thomasville, Georgia treatment provider](https://heritageofthomasville.com/about/). Witness key `92310dfacc0d2a3b` lists Brian Riedl. His [House testimony](https://oversight.house.gov/wp-content/uploads/2012/01/20090708Riedl.pdf) identifies his policy role in Washington, DC. |
| `org:5fb75628fc28fe74` · `QUWHSAZBGA39` | The registration identifies a [New Jersey consulting business](https://pubknow.com/expertise/government/). Witness key `db6d2f4fd2af327b` lists Charlotte Slaiman in Washington, DC. The [policy advocacy organization identifies her role](https://publicknowledge.org/public-knowledge-welcomes-new-government-affairs-office-management-support-to-bolster-advocacy-efforts/). |
| `org:1984c6bedf139c9c` · `NNTCLJCLSFA9` | The registry entry is in Grand Rapids, Minnesota, home of a [local chapter](https://davmn.org/dav-minnesota-chapters/). Witness keys `70813b5d690181bd` and `ecb65ab6b9dae809` list the [national adjutant](https://www.dav.org/about-dav/leadership/). The [headquarters directory](https://www.dav.org/contact-us/) locates the national and Washington offices elsewhere. |
