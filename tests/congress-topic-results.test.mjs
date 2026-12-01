import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['lib/congress-topics.ts'],
  bundle: true, platform: 'browser', format: 'esm', write: false });
const { readCongressTable, subjectChoices, filedBills, billLabel, hearingTitles, hearingsByBill,
  findPassages, phraseInQuestion } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const localAsset = async url => new Response(await readFile(new URL('../public' + url, import.meta.url)));
const [bills, hearings, statements] = await Promise.all(['legislative_subjects', 'hearings', 'testimony']
  .map(name => readCongressTable(name, localAsset)));
const terms = [...new Set(bills.flatMap(bill => bill.subjects))].sort();

test('subject suggestions use publisher assignments from matching bill titles and explicitly listed hearings', () => {
  const topic = 'What has Congress done on drinking water?';
  const water = subjectChoices(terms, topic, bills, hearings);
  const matchingHearingBills = new Set(hearingTitles(hearings, 'drinking water').flatMap(h => h.subject_keys));
  const expected = bills.filter(b => b.subjects.includes('Water quality') &&
    (b.title?.toLowerCase().includes('drinking water') || matchingHearingBills.has(b.bill_id)));
  assert.deepEqual(water[0], { label: 'Water quality', assignedBills: expected.length });
  assert.equal(phraseInQuestion(topic), 'drinking water');
  assert.equal(phraseInQuestion('What has Congress done about railroads?'), 'railroads');
  assert.equal(subjectChoices(terms, 'What has Congress done about railroads?', bills, hearings)[0].label, 'Railroads');
  assert.deepEqual(subjectChoices(terms, 'zznowordsinthiseditionzz', bills, hearings), []);
});

test('an assigned subject opens a bill, its explicitly listed hearing and the published transcript', () => {
  const links = hearingsByBill(hearings);
  const matched = filedBills(bills, 'Water quality', 'H.R. 3291', links, 'drinking water');
  assert(matched.some(b => b.bill_id === '117-hr-3291'));
  assert(!filedBills(bills, 'Water quality', '', links, 'drinking water').some(b => b.bill_id === '118-hres-260'));
  assert.deepEqual(links.get('117-hr-3291').map(h => h.event_id), [112686]);
  const transcript = links.get('117-hr-3291')[0].transcripts.find(t => t.kind === 'printed_hearing');
  assert.equal(transcript.key, '4bdeeef92794fe04');
  assert.equal(transcript.pdf, 'https://www.govinfo.gov/content/pkg/CHRG-117hhrg48960/pdf/CHRG-117hhrg48960.pdf');
  assert(!links.has('117-hr-2467'));
  assert(!hearings.some(h => [112794,112834].includes(h.event_id)));
  assert.equal(billLabel('103-hr-3291'), 'H.R. 3291 (103rd Congress)');
});

test('a hearing title and exact PDF page resolve independently of bill subject assignments', () => {
  const [tap] = hearingTitles(hearings, 'tRusting the TAP');
  assert.equal(tap.event_id, 114537);
  assert.deepEqual(tap.subject_keys, []);
  const quote = 'providing safe drinking water to everyone in America.';
  const [hit] = findPassages(statements, quote);
  assert.equal(hit.page, 1);
  assert.equal(hit.match, quote);
  assert.equal(hit.statement.event_id, tap.event_id);
  assert.deepEqual(hit.statement.names, ['Kareem Adeem']);
  assert.equal(hit.statement.key, 'b60b2b28a952ce83');
  assert.equal(hit.statement.verified_pdf, 'https://docs.house.gov/meetings/IF/IF18/20220329/114537/HHRG-117-IF18-Wstate-AdeemK-20220329.pdf');
  assert.deepEqual(findPassages(statements, 'providing safe drinking water to everyone in AmericaX'), []);
  assert.deepEqual(findPassages(statements, 'zznowordsinthiseditionzz'), []);
});

test('a refused, truncated or changed file raises a source error before producing rows', async () => {
  await assert.rejects(readCongressTable('testimony', async () => new Response('', {status: 503})), /HTTP 503/);
  await assert.rejects(readCongressTable('hearings', async () => new Response('<html>')), /unexpected size/);
  const response = await localAsset('/topics/congress/testimony.parquet');
  const changed = new Uint8Array(await response.arrayBuffer());
  changed[10] ^= 1;
  await assert.rejects(readCongressTable('testimony', async () => new Response(changed)), /differs from the published edition/);
});

test('witness page matches preserve the whole printed bill number', () => {
  assert.equal(findPassages(statements, 'H.R. 5').length, 0);
  assert.equal(findPassages(statements, 'S. 28').length, 0);
  const house = findPassages(statements, 'h.r. 5376');
  assert.deepEqual(house.map(hit => [hit.statement.key, hit.page, hit.match]), [
    ['d4791c7ddbc03087', 2, 'H.R. 5376'],
    ['d4791c7ddbc03087', 5, 'H.R. 5376'],
    ['d4791c7ddbc03087', 10, 'H.R. 5376'],
  ]);
  const senate = findPassages(statements, 'S. 2848');
  assert.deepEqual(senate.map(hit => [hit.statement.key, hit.page, hit.match]), [
    ['895a97d82ed9c196', 28, 'S. 2848'],
    ['d4791c7ddbc03087', 30, 'S. 2848'],
  ]);
  const samePage = [{ ...house[0].statement, pages: ['H.R. 5376 preceded H.R. 5, the bill discussed here.'] }];
  const [short] = findPassages(samePage, 'H.R. 5');
  assert.equal(short.before, 'H.R. 5376 preceded ');
  assert.equal(short.match, 'H.R. 5');
  assert.equal(short.after, ', the bill discussed here.');
  assert.equal(findPassages(samePage, '376').length, 0);
});
