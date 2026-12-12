/** Offline only. Each triplet is a trusted manifest digest, selected.json and an object directory.
 * node tests/profile-release/verify.mjs HASH A/selected.json A/objects [HASH B/selected.json B/objects]
 */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {closeSync, constants, fstatSync, openSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import policy from '../../lib/profile-table-policy.json' with {type:'json'};

// Expose the app's internal row and join checks in this test bundle only.
const lib = new URL('../../lib/', import.meta.url);
const {outputFiles} = await build({stdin:{
  resolveDir:fileURLToPath(lib), loader:'ts',
  contents:readFileSync(new URL('prepared-tables.ts',lib),'utf8') + `
    export {qualified, restoreRow, pinned, hash, shape, size, DATA_BASE, canonicalKey, profileForRow, profileRoute};
    export {parseExact} from './exact-json';
  `,
},bundle:true,write:false,platform:'node',format:'esm'});
const {qualified, restoreRow, pinned, hash, shape, size, DATA_BASE, canonicalKey, profileForRow,
  profileRoute, parseExact} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const decode = bytes => new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(bytes);
const names = Object.keys(policy.tables);
const listId = ({child,field}) => child+'.'+field;
const lists = [...Object.entries(policy.groups).map(([child,field])=>({child,field})), ...policy.relations];
const indexes = [...names,...lists.map(listId)];
const maxBytes = 256 * 1024;
const verified = new WeakSet();

function validateSelection(root, selected) {
  assert(shape(root,['version','policy','sources','roots']) && root.version === 3 &&
    root.policy === sha(JSON.stringify(policy)) && shape(root.sources,names) && shape(root.roots,indexes) &&
    Object.values(root.roots).every(hash), 'Invalid v3 manifest or policy');
  const tables = Object.fromEntries(selected.tables.map(t=>[t.id,t]));
  assert(selected.tables.length === names.length && shape(tables,names), 'Invalid selected tables');
  for (const id of names) {
    const {family,key,fields} = policy.tables[id], table = tables[id], source = root.sources[id];
    assert(!Object.hasOwn(table,'memberManifest') && (table.memberCount === undefined || table.memberCount === 1) &&
      Array.isArray(table.members) && table.members.length === 1, 'Multipart or missing file lacks bounded proof for '+id);
    const prefix = 'generations/'+family+'/'+table.artifactDigest.slice(7);
    assert(pinned(table,source,key,fields) && table.family === family && table.prefix === prefix &&
      source.url === DATA_BASE+'/'+prefix+'/'+id+'.parquet' && source.artifactDigest.startsWith('sha256:') &&
      source.sha256.startsWith('sha256:') && source.etag === table.members[0].etag && /^"[!#-~]+"$/.test(source.etag) &&
      (table.recordsAvailable === undefined || table.recordsAvailable === true) &&
      new Set(table.columns.map(c=>c.name)).size === table.columns.length, 'Unverified source '+id);
  }
  for (const rel of policy.relations) {
    assert(qualified(selected,rel) && tables[rel.parent].artifactDigest === tables[rel.child].artifactDigest,
      'Unverified relationship '+listId(rel));
  }
  return tables;
}

function read(object,id) {
  assert(hash(id),'Invalid digest');
  const bytes = object(id);
  assert(bytes instanceof Uint8Array && bytes.length <= maxBytes && sha(bytes) === id,'Damaged or oversized object '+id);
  return bytes;
}

// Traverse every path the reader can take. Directory order must be checked on wire bytes
// because JSON.parse moves integer-like keys ahead of the other hexadecimal labels.
function walk(load, id, index, accept, prefix='') {
  const {text,node} = load(id);
  const header = '{"version":2,"table":'+JSON.stringify(index)+',"prefix":"'+prefix+'",';
  if (Array.isArray(node.records)) {
    assert(text.startsWith(header+'"records":[') && shape(node,['version','table','prefix','records']) &&
      (!prefix || node.records.length), 'Invalid leaf '+index);
    let previous;
    for (const entry of node.records) {
      assert(Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string','Invalid entry '+index);
      const [key,payload] = entry, bytes = Buffer.from(key);
      assert((!previous || previous.compare(bytes) < 0) && sha(bytes).startsWith(prefix),'Misrouted or unordered key '+index);
      previous = bytes;
      accept(key,payload);
    }
    return;
  }
  const labels = Object.keys(node.children).sort();
  const width = prefix.length === 2 && labels[0]?.length === 1 ? 1 : 2;
  assert(prefix.length <= 2 && labels.length && labels.every(k=>k.length === width && /^[a-f0-9]+$/.test(k) &&
    hash(node.children[k])), 'Invalid directory '+index);
  const pairs = labels.map(k=>'"'+k+'":"'+node.children[k]+'"').join(',');
  assert(text === header+'"children":{'+pairs+'}}','Noncanonical directory '+index);
  for (const label of labels) walk(load,node.children[label],index,accept,prefix+label);
}

function identity(table,row) {
  assert(restoreRow(table,row) && Object.values(row).every(v=>typeof v !== 'string' || v.isWellFormed()),
    'Invalid public row '+table.id);
  const route = profileForRow(table,row);
  if (route.kind !== 'profile') return;
  const {fields,key} = policy.tables[table.id];
  return canonicalKey(key.map(k=>fields[k]), route.filters.map(f=>f.isNull ? null : f.value),table.id);
}

function validatePayloads(root,tables,load) {
  const stats = {}, links = new Map(), totals = new Map();
  // Defer parent membership checks until all native records are known, including self-joins.
  const references = new Map(policy.relations.map(r=>[listId(r),new Map()]));
  for (const id of names) {
    const table = tables[id], relations = policy.relations.filter(r=>r.parent === id);
    const counts = relations.map(listId), parents = policy.relations.filter(r=>r.child === id);
    const native = new Map();
    if (lists.some(r=>r.child === id)) links.set(id,native);
    for (const name of counts) totals.set(name,new Map());
    let records = 0;
    walk(load,root.roots[id],id,(key,item)=>{
      assert(shape(item,['row','counts']) && identity(table,item.row) === key && shape(item.counts,counts),
        'Invalid record '+id);
      if (links.has(id)) native.set(key,sha(JSON.stringify(item.row)));
      for (const rel of parents) {
        const value = item.row[rel.field];
        if (value !== null) references.get(listId(rel)).set(key,value);
      }
      for (const rel of relations) {
        const name = listId(rel), count = item.counts[name];
        assert(size(count) && count <= tables[rel.child].rows,'Invalid count '+name);
        totals.get(name).set(item.row[policy.tables[id].key[0]],count);
      }
      records++;
    });
    assert(records <= table.rows,'Too many records '+id);
    stats[id] = {records};
  }
  for (const list of lists) {
    const name = listId(list), table = tables[list.child], expected = totals.get(name);
    const groups = new Map(), native = links.get(list.child), seen = new Set();
    let pages = 0, rows = 0;
    walk(load,root.roots[name],name,(key,item)=>{
      const [tag,number] = parseExact(key,false,{maxDepth:1});
      const value = tag.slice(7), page = Number(number.slice(7)), offset = page * policy.pageSize;
      assert(size(page) && canonicalKey(['VARCHAR','INTEGER'],[value,String(page)]) === key &&
        shape(item,['count','rows']) && size(item.count) && item.count > offset && item.count <= table.rows &&
        Array.isArray(item.rows) && item.rows.length === Math.min(policy.pageSize,item.count-offset), 'Invalid page '+name);
      if (expected) assert(expected.get(value) === item.count,'Parent count mismatch '+name);
      else assert(profileRoute(table,[{column:list.field,value}],'collection').kind === 'collection','Invalid group '+name);
      // Unique routed page numbers, each in range, must cover the full group's count.
      const group = groups.get(value) ?? {count:item.count,rows:0};
      assert(group.count === item.count,'Inconsistent page count '+name);
      group.rows += item.rows.length;
      groups.set(value,group);
      for (const entry of item.rows) {
        assert(shape(entry,['row','linkable']) && entry.row[list.field] === value,'Invalid list row '+name);
        const key = identity(table,entry.row);
        assert(entry.linkable === native.has(key),'Invalid link '+name);
        if (entry.linkable) {
          assert(!seen.has(key) && native.get(key) === sha(JSON.stringify(entry.row)),'Duplicate or mismatched link '+name);
          seen.add(key);
        }
      }
      pages++;
      rows += item.rows.length;
    });
    assert(rows <= table.rows,'Excess list rows '+name);
    for (const {count,rows} of groups.values()) assert(count === rows,'Incomplete pages '+name);
    if (expected) {
      for (const [value,count] of expected) assert(!count || groups.has(value),'Missing list rows '+name);
      for (const [key,value] of references.get(name)) {
        if (expected.has(value)) assert(seen.has(key),'Missing relationship link '+name);
      }
    } else assert(seen.size === native.size,'Missing group links '+name);
    stats[name] = {pages,rows};
  }
  return stats;
}

/** Capture a sealed local candidate. The caller independently supplies both trust inputs.
 * metadata() is the observed selected file. Tests can replace its version observations
 * separately via head(url), representing a fresh status, ETag and length check.
 */
export function verify({manifest,metadata,object,head,inventory}) {
  const selectedBytes = metadata(), selectedSha256 = sha(selectedBytes);
  const selected = parseExact(decode(selectedBytes),true);
  const digests = new Set();
  let bytes = 0;
  function load(id) {
    const raw = read(object,id);
    assert(!digests.has(id),'Repeated object '+id);
    digests.add(id);
    bytes += raw.length;
    const text = decode(raw);
    return {text,node:parseExact(text,true,{maxDepth:12})};
  }
  const {node:root} = load(manifest);
  const tables = validateSelection(root,selected);
  const stats = validatePayloads(root,tables,load);
  function current() {
    if (inventory) {
      const files = inventory();
      assert(files.length === digests.size && files.every(file=>file.endsWith('.json') && digests.has(file.slice(0,-5))),
        'Unreferenced or missing object in candidate directory');
    }
    assert(sha(metadata()) === selectedSha256,'Selected metadata changed');
    if (head) for (const {url,etag,byteSize} of Object.values(root.sources)) {
      const response = head(url);
      assert(response.status === 200 && response.etag === etag && response.byteSize === byteSize,
        'Source changed or access revoked');
    }
  }
  current();
  for (const map of [root.sources,root.roots,stats]) {
    for (const value of Object.values(map)) Object.freeze(value);
    Object.freeze(map);
  }
  const candidate = Object.freeze({
    manifest, selectedSha256, objects:digests.size, bytes, stats, sources:root.sources, roots:root.roots,
    // Recheck the retained bytes before any switch, including rollback.
    recheck() {
      for (const id of digests) read(object,id);
      current();
    },
  });
  verified.add(candidate);
  return candidate;
}

// This models a single local conditional selector. Compare revisions as well as digests:
// a writer from the first A must lose even after a switch from A to B and back.
export function localSelector() {
  let active, revision = 0, uncertain = false;
  // Reading the selector must remain possible even when the selected objects are unavailable.
  function readback() {
    uncertain = false;
    return {revision,manifest:active?.manifest,selectedSha256:active?.selectedSha256};
  }
  function select(candidate,expected,{loseAck=false}={}) {
    assert(!uncertain,'Read back the selector before retrying');
    assert(candidate === undefined || verified.has(candidate),'Unverified candidate');
    candidate?.recheck();
    assert(expected === revision,'Stale selector');
    active = candidate;
    revision++;
    uncertain = loseAck;
    if (uncertain) throw Error('Write acknowledgement lost');
    active?.recheck();
    return readback();
  }
  return {select,readback};
}

function local(manifest,selected,objects) {
  return verify({manifest, metadata:()=>readFileSync(selected), inventory:()=>readdirSync(objects), object(id) {
    const fd = openSync(join(objects,id+'.json'),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      assert(stat.isFile() && stat.size <= maxBytes,'Invalid object file '+id);
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  }});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert([3,6].includes(args.length),'Expected one or two triplets of digest, selected.json, objects directory');
  const first = local(...args.slice(0,3));
  const candidates = [first], selector = localSelector(), transitions = [selector.select(first,0)];
  if (args.length === 6) {
    const next = local(...args.slice(3));
    assert(first.manifest !== next.manifest && first.selectedSha256 !== next.selectedSha256,'Expected separate releases');
    candidates.push(next);
    transitions.push(selector.select(next,transitions[0].revision));
    transitions.push(selector.select(first,transitions[1].revision));
  }
  console.log(JSON.stringify({mode:'local, selected metadata only',candidates,transitions},null,2));
}
