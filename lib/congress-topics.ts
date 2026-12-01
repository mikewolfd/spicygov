import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import index from './congress-topic-index.json';

export { index as congressTopicIndex };
export const explorer = 'https://civictechdc.github.io/congressional-tech/archive/';
export type Bill = { bill_id: string; title: string | null; subjects: string[] };
export type Transcript = { kind: string; package: string | null; key: string; filename: string; pdf: string | null };
export type Hearing = {
  event_id: number; congress: number | null; title: string; date: string | null;
  meeting_type: string; subject_keys: string[]; transcripts: Transcript[];
};
export type Statement = {
  event_id: number; key: string; filename: string; names: string[]; body: string | null;
  publisher: string | null; verified_pdf: string | null; pages: string[];
};
export type Passage = { statement: Statement; page: number; before: string; match: string; after: string };
type Tables = { legislative_subjects: Bill; hearings: Hearing; testimony: Statement };

export async function readCongressTable<K extends keyof Tables>(name: K, fetchFile = fetch): Promise<Tables[K][]> {
  const spec = index.assets[name];
  const response = await fetchFile('/topics/congress/' + name + '.parquet');
  if (!response.ok) throw Error('The congressional data file returned HTTP ' + response.status + '.');
  const file = await response.arrayBuffer();
  if (file.byteLength !== spec.bytes) throw Error('The congressional data file has an unexpected size.');
  const hash = await crypto.subtle.digest('SHA-256', file);
  if (Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') !== spec.sha256) {
    throw Error('The congressional data file differs from the published edition.');
  }
  const metadata = await parquetMetadataAsync(file);
  if (metadata.num_rows !== BigInt(spec.rows)) throw Error('The congressional data file has an unexpected row count.');
  return await parquetReadObjects({ file, metadata, compressors }) as Tables[K][];
}

const billKinds: Record<string, string> = {
  hr: 'H.R.', s: 'S.', hres: 'H.Res.', sres: 'S.Res.', hjres: 'H.J.Res.', sjres: 'S.J.Res.',
  hconres: 'H.Con.Res.', sconres: 'S.Con.Res.',
};
const ordinal = new Intl.PluralRules('en', { type: 'ordinal' });
const suffix: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };
export function billLabel(id: string) {
  const [congress, kind, number] = id.split('-');
  return billKinds[kind] ? billKinds[kind] + ' ' + number + ' (' + congress +
    (suffix[ordinal.select(Number(congress))] || 'th') + ' Congress)' : id;
}
export function billSource(id: string) {
  const [congress, kind, number] = id.split('-');
  return 'https://www.govinfo.gov/bulkdata/BILLSTATUS/' + [congress, kind, 'BILLSTATUS-' + congress + kind + number + '.xml'].join('/');
}
export const hearingSource = (id: number) => explorer + '?' + new URLSearchParams({ tab: 'hearings', hearing: String(id) });
export const documentSource = (key: string) => explorer + '?' + new URLSearchParams({ key });
export const statementName = (row: Statement) => row.names.join(', ') || row.filename;
export const isBillId = (value: string) => /^\d+-(?:hr|s|hres|sres|hjres|sjres|hconres|sconres)-\d+$/.test(value);
export const includesWords = (text: string, words: string) =>
  text.toLocaleLowerCase('en-US').includes(words.trim().toLocaleLowerCase('en-US'));

export function phraseInQuestion(query: string) {
  if (!query.trim().endsWith('?')) return undefined;
  return /\b(?:on the topic of|about|regarding|concerning|related to|on)\s+([^?]+)\?$/iu.exec(query.trim())?.[1].trim();
}

export function subjectChoices(terms: string[], search: string, bills: Bill[], hearings: Hearing[]) {
  const value = phraseInQuestion(search) || search.trim();
  if (!value) return [];
  const evidence = new Map<string, number>();
  if (value.length >= 3) {
    const cited = new Set(hearings.filter(h => includesWords(h.title, value)).flatMap(h => h.subject_keys));
    for (const bill of bills) {
      if (!cited.has(bill.bill_id) && !includesWords(bill.title || '', value)) continue;
      for (const label of new Set(bill.subjects)) evidence.set(label, (evidence.get(label) || 0) + 1);
    }
  }
  const named = terms.filter(label => includesWords(label, value));
  const related = [...evidence.keys()].sort((a, b) => evidence.get(b)! - evidence.get(a)! || a.localeCompare(b));
  return [...new Set([...named, ...related])].slice(0, 12).map(label => ({ label, assignedBills: evidence.get(label) || 0 }));
}

export function hearingsByBill(hearings: Hearing[]) {
  const links = new Map<string, Hearing[]>();
  for (const hearing of hearings) {
    for (const key of hearing.subject_keys.filter(isBillId)) {
      const found = links.get(key);
      if (found) found.push(hearing);
      else links.set(key, [hearing]);
    }
  }
  return links;
}

export function filedBills(bills: Bill[], subject: string, filter: string, linked: Map<string, Hearing[]>, question: string) {
  const compact = (value: string) => value.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const query = compact(filter);
  const rank = (id: string) => {
    const hearings = linked.get(id) || [];
    return hearings.some(row => includesWords(row.title, phraseInQuestion(question) || question)) ? 0 : hearings.length ? 1 : 2;
  };
  return bills.filter(row => row.subjects.includes(subject) && (
    !filter.trim() || includesWords(row.title || '', filter) || Boolean(query) &&
    (compact(row.bill_id).includes(query) || compact(billLabel(row.bill_id)).includes(query))
  )).sort((a, b) => rank(a.bill_id) - rank(b.bill_id) || (a.title || '').localeCompare(b.title || '') || a.bill_id.localeCompare(b.bill_id));
}

export function hearingTitles(rows: Hearing[], phrase: string) {
  return !phrase.trim() ? [] : rows.filter(h => includesWords(h.title, phrase))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.event_id - b.event_id);
}

export function findPassages(statements: Statement[], phrase: string): Passage[] {
  const words = phrase.trim().replace(/\s+/g, ' ');
  if (!words) return [];
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Preserve literal phrase matching while keeping a printed run of digits together.
  const start = /^\p{Nd}/u.test(words) ? '(?<!\\p{Nd})' : '';
  const end = /\p{Nd}$/u.test(words) ? '(?!\\p{Nd})' : '';
  const pattern = new RegExp(start + escaped + end, 'iu');
  const hits: Passage[] = [];
  for (const statement of statements) {
    statement.pages.forEach((text, index) => {
      const hit = pattern.exec(text);
      if (!hit) return;
      const low = Math.max(0, hit.index - 90);
      const high = hit.index + hit[0].length;
      hits.push({ statement, page: index + 1, match: hit[0],
        before: (low ? '…' : '') + text.slice(low, hit.index),
        after: text.slice(high, high + 130) + (high + 130 < text.length ? '…' : '') });
    });
  }
  return hits;
}
