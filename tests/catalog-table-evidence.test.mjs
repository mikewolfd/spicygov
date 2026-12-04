import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const built = await build({
  entryPoints: ["components/catalog-table-evidence.tsx"], bundle: true,
  platform: "node", format: "cjs", write: false,
  external: ["react", "react/jsx-runtime"],
});
const loaded = { exports: {} };
new Function("require", "module", "exports", built.outputFiles[0].text)(
  createRequire(import.meta.url), loaded, loaded.exports,
);
const generation = "sha256:" + "a".repeat(64);
const later = "sha256:" + "b".repeat(64);
const publication = {
  scope: "current", version: generation, status: "missing_provenance",
  sourceFiles: 8, matchedSourceFiles: 5, missingSourceFiles: 3,
  capturedSourceFiles: 5, inputClosureComplete: false,
  reasons: ["incomplete-build-input-provenance"], evidenceLinks: [],
};
const destination = {
  id: "table", family: "family", status: "publication-pinned",
  artifactDigest: generation, coverageNote: "Reviewed raw files cover 2020–2025.",
  publication,
};
function render(item = destination, current = { id: "table", artifactDigest: generation }) {
  return renderToStaticMarkup(createElement(loaded.exports.CatalogTableEvidence, {
    destination: item, current,
  }));
}
const visible = html => html.replace(/<details>[\s\S]*?<\/details>/g, "");

test("general source coverage and incomplete build proof stay collapsed", () => {
  const html = render();
  assert.doesNotMatch(visible(html), /Source coverage:/);
  assert.match(html, /Source coverage:.*Reviewed raw files cover 2020–2025/);
  assert.doesNotMatch(visible(html), /Past processing:|Incomplete historical build records/);
  assert.match(html, /Past processing:.*Incomplete historical build records/);
  assert.doesNotMatch(visible(html), /exact historical file references|catalog-unmatched|3 .*missing/);
  assert.match(html, /<details><summary>Technical evidence<\/summary>/);
  assert.match(html, /3 exact historical file references have no accepted match/);
  assert.match(html, /catalog-unmatched references, not a count of missing raw files/);
});

test("missing source reviews and historical checks stay unknown", () => {
  const html = render({ ...destination, coverageNote: undefined, publication: undefined });
  assert.match(html, /Unknown; saved source coverage has not been reviewed/);
  assert.match(html, /Unknown; historical build records have not been checked/);
  assert.doesNotMatch(html, /complete|0 missing/);
});

test("generation drift qualifies the raw review and historical records independently", () => {
  const html = render(destination, { id: "table", artifactDigest: later });
  assert.match(html, /raw-file coverage review describes an earlier publication/);
  assert.match(html, /historical build records describe an earlier publication/);
  assert.ok(html.includes(generation));
  assert.ok(html.includes(later));
  assert.match(render(destination, { id: "table", publicationIdentity: later }), /raw-file coverage review describes an earlier publication/);
  assert.match(render(destination, { id: "table" }), /raw-file coverage review could not be compared/);
  assert.match(render(destination, { id: "table" }), /Current publication identity could not be compared/);
  assert.match(render({ ...destination, artifactDigest: undefined }), /raw-file coverage review could not be compared/);
});

test("rulemaking compares the exact manifest while descriptor identity remains separate", () => {
  const current = { id: "table", publicationIdentity: later,
    publication: {kind:"rulemaking",recordUrl:"https://data.spicygov.ai/manifest.json",manifestSha256:generation} };
  assert.doesNotMatch(render(destination,current), /describes? an earlier publication/);
  assert.match(render(destination,{...current,publication:{...current.publication,manifestSha256:later}}), /raw-file coverage review describes an earlier publication/);
  const unknown = render(destination,{...current,publication:{...current.publication,manifestSha256:undefined}});
  assert.match(unknown,/Current publication identity could not be compared/);
  assert.doesNotMatch(unknown,/describes? an earlier publication/);
});

test("conflicts and unmatched historical references have distinct attention messages", () => {
  const conflict = render({ ...destination, publication: { ...publication, status: "conflicting_evidence" } });
  assert.match(visible(conflict), /Historical file evidence conflicts/);
  assert.match(conflict, /Historical build records conflict/);
  assert.doesNotMatch(visible(conflict), /Incomplete historical build records/);
  const unmatched = render({ ...destination, publication: { ...publication, status: "missing_local_files" } });
  assert.doesNotMatch(visible(unmatched), /Historical file references need review/);
  assert.match(unmatched, /Historical file references need review/);
  assert.doesNotMatch(visible(unmatched), /Missing local files|3 .*missing/);
});

test("verified historical records only describe the compared publication", () => {
  const checked = { ...destination, publication: { ...publication, status: "verified", inputClosureComplete: true } };
  assert.match(render(checked), /Build records complete for the checked publication/);
  for (const html of [render(checked, { id: "table", artifactDigest: later }), render(checked, { id: "table" }), render({ ...checked, publication: { ...checked.publication, scope: "historical" } })]) {
    assert.doesNotMatch(html, /Build records complete for the checked publication/);
    assert.match(html, /Build records complete for an earlier or unconfirmed publication/);
  }
});

test("coverage summaries require the complete reviewed wording", async () => {
  const fs = await import("node:fs/promises");
  const samNote = JSON.parse(await fs.readFile("content/catalog-coverage-copy.json", "utf8"));
  const [original, summary] = Object.entries(samNote).find(([note]) => note.startsWith("Retained SAM observations"));
  const html = render({ ...destination, coverageNote: original });
  assert.ok(html.includes(summary));
  assert.doesNotMatch(visible(html), /Saved active registrations/);
  assert.doesNotMatch(visible(html), /named 15 journals/);
  assert.ok(html.includes(original));
  const revised = original + " Additional scope restriction.";
  assert.ok(render({...destination,coverageNote:revised}).includes(revised));
  assert.doesNotMatch(visible(render({...destination,coverageNote:revised})), /Additional scope restriction/);
});

test("short scorecard review preserves current custody and the separate older missing versions", async () => {
  const fs=await import("node:fs/promises");
  const copy=JSON.parse(await fs.readFile("content/catalog-coverage-copy.json","utf8"));
  const original=Object.keys(copy).find(note=>note.startsWith("Scorecard analysis derives"));
  const html=render({...destination,coverageNote:original});
  assert.match(html,/selected source originals are saved in the central raw archive/);
  assert.doesNotMatch(visible(html),/69|older.*originals|different versions/);
  assert.match(html,/older League of Conservation Voters selection still references 69 originals/);
  assert.match(html,/do not verify score interpretation or reproduce the published scores/);
  assert.doesNotMatch(visible(html),/interpretation or reproduce/);
  assert.ok(html.includes(original));
});

test("CFR filename year does not substitute for the sampled document edition", async () => {
  const fs=await import("node:fs/promises");
  const copy=JSON.parse(await fs.readFile("content/catalog-coverage-copy.json","utf8"));
  const original=Object.keys(copy).find(note=>note.startsWith("The named CFR-2025-title1-vol1"));
  const html=render({...destination,coverageNote:original});
  assert.match(visible(html),/Title 1 files are named 2025/);
  assert.match(visible(html),/sampled XML shows January 1, 2023/);
  assert.match(visible(html),/2025 edition is unconfirmed/);
  assert.match(visible(html),/Title 14, volume 4 annual XML was not found/);
  assert.match(html,/eCFR.*separate choices/);
  assert.doesNotMatch(visible(html),/eCFR/);
  assert.doesNotMatch(visible(html),/The 2025 Title 1, volume 1 originals are saved/);
  assert.ok(html.includes(original));
});

test("reviewed CFR cover-only edition and missing annual XML appear in the overview", () => {
  const note = "GovInfo's canonical https://www.govinfo.gov/metadata/pkg/CFR-2025-title1-vol1/mods.xml returned HTTP " +
    "200 and identifies CFR-2025-title1-vol1 as a cover-only issue dated January 1, 2025 " +
    "(dateIssued=2025-01-01, isCoverOnly=true) carrying the January 1, 2023 text " +
    "(originalDateIssued=2023-01-01). Both retained annual XML responses, from the bulkdata and package " +
    "routes, print that 2023 revision date. The alternate " +
    "https://www.govinfo.gov/content/pkg/CFR-2025-title1-vol1/mods.xml returned HTTP 404 HTML (146 bytes, " +
    "sha256:55f7d9e9…). The 488-byte parser-probe request receipt pins that failure (sha256:37c45163…, " +
    "private-evidence-locator:sha256:e3ba16f7…). GovInfo declares 1,926 granule IDs for " +
    "CFR-2025-title14-vol4. The reviewed local holdings lack the full annual XML volume. Publisher " +
    "directory metadata and HTTP HEAD confirmed both XML routes were available on October 27, 2026. The " +
    "XML body version and digest for that volume remain unknown. Other annual years, titles, and volumes " +
    "remain unselected. Electronic CFR (eCFR) snapshots are a separate selection. The exact input files " +
    "for the published cfr_sections table remain unknown.";
  const summary = "GovInfo issued the 2025 Title 1, volume 1 CFR package as a cover-only edition carrying the January " +
    "1, 2023 text, while an alternate MODS URL returned a 404 HTML error page. The reviewed local files " +
    "still lack the full annual XML for Title 14, volume 4. Other annual editions and the electronic Code " +
    "of Federal Regulations (eCFR) are separate choices.";
  const coverOnly = "The 2025 Title 1 volume carries the January 2023 text (cover-only issue).";
  const missingXml = "The reviewed local files still lack the full annual XML for Title 14, volume 4.";
  const html = render({ ...destination, coverageNote: note });
  const overview = visible(html);

  assert.ok(overview.includes(coverOnly));
  assert.ok(overview.includes(missingXml));

  const escapedNote = renderToStaticMarkup(note);
  assert.ok(html.includes(summary));
  assert.ok(html.includes(escapedNote));
  assert.ok(!overview.includes(summary));
  assert.ok(!overview.includes(escapedNote));
  assert.doesNotMatch(overview, /404 HTML error page|eCFR|isCoverOnly=true|1,926 granule IDs/);

  const mutatedNote = note + " Extra.";
  const mutatedHtml = render({ ...destination, coverageNote: mutatedNote });
  assert.ok(mutatedHtml.includes(renderToStaticMarkup(mutatedNote)));
  assert.doesNotMatch(visible(mutatedHtml), /Title 1|Title 14|Extra\./);
});

test("older raw reviews use one short label while detailed qualification stays collapsed", async () => {
  const fs = await import("node:fs/promises");
  const copy = JSON.parse(await fs.readFile("content/catalog-coverage-copy.json", "utf8"));
  const note = Object.keys(copy).find(note => note.startsWith("The named CFR-2025-title1-vol1"));
  const html = render({...destination, coverageNote: note}, { id: "table", artifactDigest: later });
  assert.match(visible(html), /Checked earlier release/);
  assert.doesNotMatch(visible(html), /has not been checked|historical build records|raw-file coverage review describes/);
  assert.equal((visible(html).match(/earlier release/g) ?? []).length, 1);
});

test("unreviewed changes cannot promote a guessed actionable warning", async () => {
  const fs = await import("node:fs/promises");
  const copy = JSON.parse(await fs.readFile("content/catalog-coverage-copy.json", "utf8"));
  const note = Object.keys(copy).find(note => note.startsWith("The named CFR-2025-title1-vol1"));
  const html = render({...destination, coverageNote: note + " New evidence."});
  assert.doesNotMatch(visible(html), /2025 edition is unconfirmed|Title 14/);
  assert.match(html, /New evidence/);
});

test("carried coverage notes distinguish earlier review from exact release checks", async () => {
  const fs = await import("node:fs/promises");
  const copy = JSON.parse(await fs.readFile("content/catalog-coverage-copy.json", "utf8"));
  const note = Object.keys(copy).find(text => text.startsWith("The named CFR-2025-title1-vol1"));
  const newest = "sha256:" + "c".repeat(64);

  const exactHtml = render({
    ...destination,
    coverageNote: note,
    coverageNoteMatch: "exact",
    coverageNoteReviewedVersion: generation,
  });
  assert.match(visible(exactHtml), /Checked this release/);
  assert.doesNotMatch(visible(exactHtml), /Carried from earlier review/);
  assert.match(exactHtml, new RegExp(`Reviewed publication: <code>${generation}</code>`));

  const carriedCurrent = render({
    ...destination,
    artifactDigest: later,
    coverageNote: note,
    coverageNoteMatch: "carried",
    coverageNoteReviewedVersion: generation,
  }, { id: "table", artifactDigest: later });
  assert.match(visible(carriedCurrent), /Carried from earlier review/);
  assert.doesNotMatch(visible(carriedCurrent), /Checked this release/);
  assert.match(carriedCurrent, /carried forward from an earlier reviewed publication across routine data-only republishes with matching schema, policy, and acquisition route or parent bindings/);
  assert.match(carriedCurrent, new RegExp(`Reviewed publication: <code>${generation}</code>`));
  assert.match(carriedCurrent, new RegExp(`Current publication: <code>${later}</code>`));
  assert.doesNotMatch(carriedCurrent, /Catalog publication:/);

  const carriedGeneral = render({
    ...destination,
    artifactDigest: later,
    coverageNoteMatch: "carried",
    coverageNoteReviewedVersion: generation,
  }, { id: "table", artifactDigest: later });
  assert.doesNotMatch(visible(carriedGeneral), /Carried from earlier review|Checked this release|carried forward/);
  assert.match(carriedGeneral, /carried forward from an earlier reviewed publication/);
  assert.match(carriedGeneral, new RegExp(`Reviewed publication: <code>${generation}</code>`));

  const carriedStale = render({
    ...destination,
    artifactDigest: later,
    coverageNote: note,
    coverageNoteMatch: "carried",
    coverageNoteReviewedVersion: generation,
  }, { id: "table", artifactDigest: newest });
  assert.match(visible(carriedStale), /Checked earlier release/);
  assert.doesNotMatch(visible(carriedStale), /Checked this release|Carried from earlier review/);
  assert.equal((visible(carriedStale).match(/earlier release/g) ?? []).length, 1);
  assert.match(carriedStale, /raw-file coverage review describes an earlier publication/);
  assert.match(carriedStale, new RegExp(`Reviewed publication: <code>${generation}</code>`));
  assert.match(carriedStale, new RegExp(`Catalog publication: <code>${later}</code>`));
  assert.match(carriedStale, new RegExp(`Current publication: <code>${newest}</code>`));

  const carriedUnconfirmed = render({
    ...destination,
    artifactDigest: later,
    coverageNote: note,
    coverageNoteMatch: "carried",
    coverageNoteReviewedVersion: generation,
  }, { id: "table" });
  assert.match(visible(carriedUnconfirmed), /Release not confirmed/);
  assert.doesNotMatch(visible(carriedUnconfirmed), /Checked this release/);
  assert.match(carriedUnconfirmed, /raw-file coverage review could not be compared/);
  assert.match(carriedUnconfirmed, new RegExp(`Reviewed publication: <code>${generation}</code>`));
});
