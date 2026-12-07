import assert from 'node:assert/strict';
import test from 'node:test';
import { extractRowEntityKeys, ENTITY_SCHEMES, resolveExternalEntityUrl } from '../lib/spicyentities.ts';

const MOCK_CATALOG = [
  { id: 'members', label: 'Members', columns: [] },
  { id: 'bill_cosponsors', label: 'Bill Cosponsors', columns: [] },
  { id: 'sam_entities', label: 'SAM Entities', columns: [] },
  { id: 'usaspending_awards', label: 'USAspending Awards', columns: [] },
  { id: 'fec_committees', label: 'FEC Committees', columns: [] },
  { id: 'dockets', label: 'Dockets', columns: [] },
];

test('extractRowEntityKeys detects cross-stack entity keys, multiplicity, SpicyGov hops, and CT links', () => {
  const keys = extractRowEntityKeys(
    {
      bioguide_id: 'S000148',
      recipient_uei: 'ZQGGHJH74DW7',
      reporting_committee_id: 'C00000935',
      ein: '123456789',
      agency_code: 'EPA',
    },
    'usaspending_awards',
    MOCK_CATALOG,
  );

  const bySystem = new Map(keys.map((k) => [k.scheme.system, k]));
  assert.equal(bySystem.get('bioguide')?.scheme.multiplicity, 'once_per_entity');
  assert.equal(bySystem.get('bioguide')?.congressionalTechUrl, 'https://congressional.tech/archive/members/S000148');
  assert.equal(bySystem.get('bioguide')?.externalUrl, 'https://bioguide.congress.gov/search/bio/S000148');
  assert.ok(bySystem.get('bioguide')?.tableHops.some((h) => h.table === 'members'));

  // Excludes current table ('usaspending_awards') from hops, keeps 'sam_entities'
  assert.deepEqual(
    bySystem.get('sam')?.tableHops.map((h) => h.table),
    ['sam_entities'],
  );

  // Preserves honest multiplicity='multiple' for EIN
  assert.equal(bySystem.get('ein')?.scheme.multiplicity, 'multiple');
  assert.equal(bySystem.get('fec_committee')?.externalUrl, 'https://www.fec.gov/data/committee/C00000935/');
  assert.equal(resolveExternalEntityUrl(ENTITY_SCHEMES.sec, '0000320193'), 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000320193');
});
