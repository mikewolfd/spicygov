import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints:['lib/explorer-location.ts'], bundle:true, platform:'node', format:'esm', write:false,
});
const {isExplorerLink, explorerHref, readLocation, makeHref, reconcileLocation} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

test('defer all profile links, including conflicting modes, to the strict profile parser', () => {
  for (const search of ['?view=profile', '?view=records&view=collection&detail=1', '?view=profile&where=%ZZ']) {
    const pending = readLocation(search);
    assert.equal(pending.profileHref, search);
    assert.equal(pending.id, '');
    assert.equal(pending.detail, undefined);
    assert.equal(makeHref(pending), '/' + search);
  }
  const legacy = readLocation('?table=members&detail=1&mark=1-4&markField=name');
  assert.equal(legacy.profileHref, undefined);
  assert.equal(legacy.detail, true);
  assert.equal(legacy.mark, '1-4');
  assert.equal(legacy.markField, 'name');
});

test('keep the bounded route when sorting and paging and discard return positions after a file change', () => {
  const location = readLocation('?table=members&bounded=1&sort=name&order=asc&at=42&prev=0');
  assert.deepEqual(readLocation(makeHref(location).slice(1)), location);
  const history = { state: {publicationId:'old',returnState:{position:45}}, replaceState(next) {this.state=next;} };
  const next = reconcileLocation(location,{id:'members',members:[],columns:[{name:'name'}]},history);
  assert.equal(next.cursor, 0);
  assert.equal(next.bounded, true);
  assert.equal(history.state.returnState, undefined);
});

test('show the introduction only when the URL has no explorer state', () => {
  for (const query of ['', '?utm_source=newsletter', '?ref=homepage']) {
    assert.equal(isExplorerLink(query), false);
  }
  for (const query of [explorerHref.slice(1), '?table=members&detail=1', '?view=collection',
    '?view=profile&where=%ZZ', '?where=[]', '?sort=name', '?at=42']) {
    assert.equal(isExplorerLink(query), true, query);
  }
  assert.equal(readLocation(explorerHref.slice(1)).id, 'congress_bills');
});
