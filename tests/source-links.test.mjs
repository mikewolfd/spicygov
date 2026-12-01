import assert from 'node:assert/strict';
import test from 'node:test';
import { billPrintingSource, federalRegisterSources } from '../lib/source-links.ts';

const enrolled = {
  bill_id: '117-hr-3076',
  version_code: 'enrolled-bill',
  package_id: 'BILLS-117hr3076enr',
  body_version_id: 'body:sha256:fixture',
};

test('bill source links use the recorded package and exact version', () => {
  const cases = [
    enrolled,
    { ...enrolled, bill_id: '117-s-1260', version_code: 'engrossed-in-senate', package_id: 'BILLS-117s1260es' },
    { ...enrolled, bill_id: '103-hr-1', version_code: 'introduced-in-house', package_id: 'BILLS-103hr1ih' },
    { ...enrolled, bill_id: '119-hr-6644', version_code: 'eas2', package_id: 'BILLS-119hr6644eas2' },
    { ...enrolled, version_code: 'xyz3', package_id: 'BILLS-117hr3076xyz3' },
  ];
  for (const row of cases) {
    const source = billPrintingSource(row);
    assert.deepEqual(source, {
      status: 'printing',
      packageId: row.package_id,
      details: 'https://www.govinfo.gov/app/details/' + row.package_id,
    });
  }
});

test('missing text and related bill or package records cannot masquerade as the selected printing', () => {
  assert.deepEqual(billPrintingSource({ ...enrolled, package_id: null, source_sha256: 'a'.repeat(64) }), { status: 'missing' });
  assert.deepEqual(billPrintingSource({ ...enrolled, version_code: 'public-law' }), { status: 'listing' });
  assert.deepEqual(billPrintingSource({ ...enrolled, body_version_id: null }), {
    status: 'listing', details: 'https://www.govinfo.gov/app/details/BILLS-117hr3076enr',
  });
  for (const package_id of [
    'BILLS-118hr3076enr', 'BILLS-117hr30760enr', 'BILLS-117hr3076ih',
    'BILLSTATUS-117hr3076', 'BILLS-117hr3076enr.zip', 'PLAW-117publ108',
    'https://example.com/BILLS-117hr3076enr',
  ]) {
    assert.deepEqual(billPrintingSource({ ...enrolled, package_id }), { status: 'mismatch' });
  }
  assert.deepEqual(billPrintingSource({ ...enrolled, bill_id: '119-hr-6644', version_code: 'eas2', package_id: 'BILLS-119hr6644eas' }), {
    status: 'mismatch',
  });
  assert.deepEqual(billPrintingSource({ ...enrolled, version_code: 'unknown-stage' }), { status: 'mismatch' });
});

test('a start or interior printed page uses the same publisher resolver', () => {
  for (const [query, page, exact] of [
    ['Pull up the original final rule at 89 FR 39686.', 39686, false],
    ['89 FR 29096', 29096, true],
    ['89 Fed. Reg. 16,203', 16203, true],
    ['89–FR 016203', 16203, true],
  ]) {
    assert.deepEqual(federalRegisterSources(query), {
      exact,
      locators: [{
        citation: '89 FR ' + page,
        volume: 89,
        page,
        url: 'https://www.govinfo.gov/link/fr/89/' + page + '?link-type=pdf',
        scannedIssue: false,
      }],
    });
  }
  assert.equal(federalRegisterSources('1 FR 2').locators[0].scannedIssue, true);
});

test('a reference in an ordinary query keeps text search and duplicate citations share one link', () => {
  const mixed = federalRegisterSources('What cites 89 FR 39686, 89 FR 39686 and 89 FR 93199?');
  assert.equal(mixed.exact, false);
  assert.deepEqual(mixed.locators.map(source => source.citation), ['89 FR 39686', '89 FR 93199']);
  for (const query of ['drinking water', '89 CFR 39686', '89 FR 0', '89 FR 39,68', '89 FR 1,234,567', '089 FR 39686']) {
    assert.deepEqual(federalRegisterSources(query), { exact: false, locators: [] });
  }
});
