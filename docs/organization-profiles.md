# Organization profiles

Use **Find by ID** with a SpicyEntities organization ID such as
`org:096ecfb1a8ccc5b5`. The organization page uses the ordinary profile route
and record reader. It opens after the complete key matches one published row.
**View record** opens that row. Choose a related section to inspect the links
and open the matching Explorer rows. An incomplete scan can continue on the
next page. An empty result says nothing about activity outside that source.

[The checked-in release selection](../lib/organization-release.json) records
the schema, file identities and strong ETags of three public files selected
from [SpicyEntities](https://data.spicygov.ai/spicyentities/publication.v1.json).
The browser reads the versioned files directly. It checks the ETag, byte
ranges and declared row counts. That public release can differ in date from
the current SpicyGov datasets. To refresh the selection, compare the public
manifest digest, release ID and lock, verify each file's SHA-256, size,
schema, row count, audience and key uniqueness, then check the served ETag
and conditional range response. Recheck identifier joins and the reviews below.

Only active public records can open related sections. The federal Unique
Entity ID selects SAM.gov registrations, USAspending recipient records and
award transactions. The federal election committee ID selects committee
history. An employer identification number selects tax filings and grants
in each reporting role. Each of those three fields matched the published
organization identifier for the same source and organization in seed-v42.
A tax ID lookup cannot establish legal identity on its own. No safe
organization ID maps this release to rulemaking commenters, lobbying clients
or registrants, or parties to litigation.

The **Copy DuckDB SQL** action reproduces all matching rows of the selected
source in DuckDB with the httpfs extension. It includes the publication's
exact file paths and filters, independent of screen pagination and sort
order. It omits mutable file URLs, unresolved members, transformed
compatibility views and connections that need extra matching logic. A
versioned URL identifies the selected release. DuckDB does not repeat the
browser's conditional range checks.

## Hearing attribution review for seed-v42

The published source can match a listed affiliation by normalized name.
A listing alone does not prove testimony or establish a legal entity. Some
year-only listings use January 1 in the source, so the page shows only the
year in hearing previews. The full source remains available in Explorer.

The following source conflicts suspend hearing attribution on the affected
profiles. Existing source IDs and records remain unchanged. Reopen each
section only when a corrected source release distinguishes the organizations
or independent evidence verifies the disputed links.

| Organization ID and federal registration | Evidence requiring separate review |
| --- | --- |
| `org:2ad17000e376c3b4` · `F3JKMDGK3M67` | The registration identifies a [Thomasville, Georgia treatment provider](https://heritageofthomasville.com/about/). Witness key `92310dfacc0d2a3b` lists Brian Riedl. His [House testimony](https://oversight.house.gov/wp-content/uploads/2012/01/20090708Riedl.pdf) identifies his policy role in Washington, DC. |
| `org:5fb75628fc28fe74` · `QUWHSAZBGA39` | The registration identifies a [New Jersey consulting business](https://pubknow.com/expertise/government/). Witness key `db6d2f4fd2af327b` lists Charlotte Slaiman in Washington, DC. The [policy advocacy organization identifies her role](https://publicknowledge.org/public-knowledge-welcomes-new-government-affairs-office-management-support-to-bolster-advocacy-efforts/). |
| `org:1984c6bedf139c9c` · `NNTCLJCLSFA9` | The registry entry is in Grand Rapids, Minnesota, home of a [local chapter](https://davmn.org/dav-minnesota-chapters/). Witness keys `70813b5d690181bd` and `ecb65ab6b9dae809` list the [national adjutant](https://www.dav.org/about-dav/leadership/). The [headquarters directory](https://www.dav.org/contact-us/) locates the national and Washington offices elsewhere. |
