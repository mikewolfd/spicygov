/**
 * Declarative SpicyEntities & RefSpec identifier detection, multiplicity badges,
 * cross-table SpicyGov hops, and Congressional Tech deep links for SpicyGov Explorer.
 *
 * Also supports optional zero-server lookup against a published
 * `spicyentities-public-lookup-pack/1` (`manifest.json` + sorted ZSTD Parquet).
 */

import type { Dataset, Filter, Row } from './catalog';

export type IdentifierMultiplicity = 'once_per_entity' | 'multiple';

export interface EntitySchemeSpec {
  readonly system: string;
  readonly label: string;
  readonly concept: string;
  readonly multiplicity: IdentifierMultiplicity;
  readonly resolver?: string;
  readonly spicygovTargets?: readonly { readonly table: string; readonly column: string; readonly label: string }[];
  readonly ctPath?: string;
}

export const CONGRESSIONAL_TECH_ORIGIN = 'https://congressional.tech';

export const ENTITY_SCHEMES: Readonly<Record<string, EntitySchemeSpec>> = {
  bioguide: {
    system: 'bioguide',
    label: 'Bioguide ID',
    concept: 'urn:ddk:legislative:concept:bioguide-id',
    multiplicity: 'once_per_entity',
    resolver: 'https://bioguide.congress.gov/search/bio/$1',
    spicygovTargets: [
      { table: 'members', column: 'bioguide_id', label: 'Member record' },
      { table: 'bill_cosponsors', column: 'bioguide_id', label: 'Sponsored/cosponsored bills' },
      { table: 'house_disclosures', column: 'bioguide_id', label: 'House disclosures' },
      { table: 'senate_disclosures', column: 'bioguide_id', label: 'Senate disclosures' },
    ],
    ctPath: '/archive/members/$1',
  },
  sam: {
    system: 'sam',
    label: 'SAM.gov UEI',
    concept: 'urn:ddk:entity:concept:uei',
    multiplicity: 'once_per_entity',
    resolver: 'https://sam.gov/search/?index=ei&q=$1',
    spicygovTargets: [
      { table: 'sam_entities', column: 'uei', label: 'SAM registration' },
      { table: 'usaspending_recipients', column: 'uei', label: 'USAspending recipient' },
      { table: 'usaspending_awards', column: 'recipient_uei', label: 'Federal awards' },
    ],
  },
  sec: {
    system: 'sec',
    label: 'SEC CIK',
    concept: 'urn:ddk:corporate:concept:sec-cik',
    multiplicity: 'once_per_entity',
    resolver: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=$1',
    spicygovTargets: [
      { table: 'sec_companies', column: 'cik', label: 'SEC company' },
      { table: 'sec_filings', column: 'cik', label: 'SEC filings' },
    ],
  },
  ein: {
    system: 'ein',
    label: 'IRS EIN',
    concept: 'urn:ddk:entity:concept:ein',
    multiplicity: 'multiple',
    spicygovTargets: [
      { table: 'irs_990_filings', column: 'ein', label: 'IRS 990 filings' },
      { table: 'irs_eo_bmf', column: 'ein', label: 'IRS Exempt Orgs' },
    ],
  },
  lei: {
    system: 'lei',
    label: 'GLEIF LEI',
    concept: 'urn:ddk:corporate:concept:lei',
    multiplicity: 'once_per_entity',
    resolver: 'https://search.gleif.org/#/record/$1',
  },
  nppes: {
    system: 'nppes',
    label: 'CMS NPI',
    concept: 'urn:ddk:healthcare:concept:npi',
    multiplicity: 'once_per_entity',
    resolver: 'https://npiregistry.cms.hhs.gov/provider-view/$1',
  },
  fec_committee: {
    system: 'fec_committee',
    label: 'FEC Committee ID',
    concept: 'urn:ddk:fec:concept:committee-id',
    multiplicity: 'once_per_entity',
    resolver: 'https://www.fec.gov/data/committee/$1/',
    spicygovTargets: [
      { table: 'fec_committees', column: 'committee_id', label: 'FEC committee' },
      { table: 'org_committee_links', column: 'committee_id', label: 'Org-committee links' },
    ],
  },
  fec_candidate: {
    system: 'fec_candidate',
    label: 'FEC Candidate ID',
    concept: 'urn:ddk:fec:concept:candidate-id',
    multiplicity: 'multiple',
    resolver: 'https://www.fec.gov/data/candidate/$1/',
    spicygovTargets: [
      { table: 'fec_candidate_history', column: 'candidate_id', label: 'FEC candidate history' },
    ],
  },
  lda_lobbyist: {
    system: 'lda_lobbyist',
    label: 'LDA Lobbyist ID',
    concept: 'urn:ddk:lobbying:concept:lda-lobbyist-id',
    multiplicity: 'multiple',
    spicygovTargets: [
      { table: 'lobbying_filings', column: 'lobbyist_id', label: 'Lobbying filings' },
    ],
  },
  lda_registrant: {
    system: 'lda_registrant',
    label: 'LDA Registrant ID',
    concept: 'urn:ddk:lobbying:concept:lda-registrant-id',
    multiplicity: 'multiple',
    spicygovTargets: [
      { table: 'lobbying_filings', column: 'registrant_id', label: 'Lobbying filings' },
    ],
  },
  lda_client: {
    system: 'lda_client',
    label: 'LDA Client ID',
    concept: 'urn:ddk:lobbying:concept:lda-client-id',
    multiplicity: 'multiple',
    spicygovTargets: [
      { table: 'lobbying_filings', column: 'client_id', label: 'Lobbying filings' },
    ],
  },
  regulations_gov_agency: {
    system: 'regulations_gov_agency',
    label: 'Agency Code',
    concept: 'urn:ddk:regulatory:concept:agency-code',
    multiplicity: 'multiple',
    resolver: 'https://www.regulations.gov/search?filter=$1',
    spicygovTargets: [
      { table: 'dockets', column: 'agency_code', label: 'Regulations.gov dockets' },
      { table: 'unified_agenda', column: 'agency_code', label: 'Unified Agenda' },
      { table: 'oira_meetings', column: 'agency_code', label: 'OIRA meetings' },
    ],
  },
  house_committee: {
    system: 'house_committee',
    label: 'Committee Code',
    concept: 'urn:ddk:legislative:concept:committee-code',
    multiplicity: 'once_per_entity',
    spicygovTargets: [
      { table: 'committee_rosters', column: 'committee_code', label: 'Committee roster' },
    ],
    ctPath: '/archive/committees/$1',
  },
  ct_witness_appearance: {
    system: 'ct_witness_appearance',
    label: 'Witness Appearance Key',
    concept: 'urn:ddk:legislative:concept:witness-key',
    multiplicity: 'multiple',
    ctPath: '/archive/witnesses/$1',
  },
  fjc: {
    system: 'fjc',
    label: 'FJC Judge NID',
    concept: 'urn:ddk:judicial:concept:fjc-nid',
    multiplicity: 'once_per_entity',
    spicygovTargets: [
      { table: 'fjc_judges', column: 'nid', label: 'FJC judge career' },
    ],
  },
};

export const COLUMN_TO_ENTITY_SCHEME: Readonly<Record<string, string>> = {
  bioguide_id: 'bioguide',
  sponsor_bioguide_id: 'bioguide',
  uei: 'sam',
  recipient_uei: 'sam',
  cik: 'sec',
  sec_cik: 'sec',
  ein: 'ein',
  lei: 'lei',
  npi: 'nppes',
  committee_id: 'fec_committee',
  reporting_committee_id: 'fec_committee',
  fec_committee_id: 'fec_committee',
  candidate_id: 'fec_candidate',
  candidate_native_id: 'fec_candidate',
  fec_candidate_id: 'fec_candidate',
  lobbyist_id: 'lda_lobbyist',
  lda_lobbyist_id: 'lda_lobbyist',
  registrant_id: 'lda_registrant',
  lda_registrant_id: 'lda_registrant',
  client_id: 'lda_client',
  lda_client_id: 'lda_client',
  agency_code: 'regulations_gov_agency',
  committee_code: 'house_committee',
  witness_key: 'ct_witness_appearance',
  fjc_nid: 'fjc',
};

export interface ExtractedEntityKey {
  readonly column: string;
  readonly scheme: EntitySchemeSpec;
  readonly value: string;
  readonly externalUrl: string | null;
  readonly congressionalTechUrl: string | null;
  readonly tableHops: readonly {
    readonly table: string;
    readonly label: string;
    readonly filters: Filter[];
  }[];
}

export function resolveExternalEntityUrl(scheme: EntitySchemeSpec, value: string): string | null {
  const v = value.trim();
  if (!v || !scheme.resolver) return null;
  return scheme.resolver.replace('$1', encodeURIComponent(v));
}

export function extractRowEntityKeys(
  row: Row,
  currentTableId: string,
  catalog: readonly Dataset[],
  ctOrigin: string = CONGRESSIONAL_TECH_ORIGIN,
): ExtractedEntityKey[] {
  const availableTables = new Set(catalog.map((d) => d.id));
  const seen = new Set<string>();
  const out: ExtractedEntityKey[] = [];
  const cleanCtOrigin = ctOrigin.replace(/\/+$/, '');

  for (const [column, rawVal] of Object.entries(row)) {
    const schemeKey = COLUMN_TO_ENTITY_SCHEME[column];
    if (!schemeKey) continue;
    const scheme = ENTITY_SCHEMES[schemeKey];
    if (!scheme) continue;
    if (rawVal === null || rawVal === undefined) continue;
    const val = String(rawVal).trim();
    if (!val) continue;
    const dedup = `${scheme.system}:${val}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);

    const tableHops = (scheme.spicygovTargets ?? [])
      .filter((t) => t.table !== currentTableId && availableTables.has(t.table))
      .map((t) => ({
        table: t.table,
        label: t.label,
        filters: [{ column: t.column, op: 'eq' as const, value: val }],
      }));

    out.push({
      column,
      scheme,
      value: val,
      externalUrl: resolveExternalEntityUrl(scheme, val),
      congressionalTechUrl: scheme.ctPath
        ? `${cleanCtOrigin}${scheme.ctPath.replace('$1', encodeURIComponent(val))}`
        : null,
      tableHops,
    });
  }

  return out;
}
