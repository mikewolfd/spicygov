import type { Dataset, Row } from './catalog';
import type { Bill } from './congress-topics';
import { billLabel } from './measure-label';
import { profileForRow, profileRoute } from './profile-keys';
import grammar from './source-link-grammar.json' with { type: 'json' };
import { federalRegisterSources } from './source-links';

/**
 * Search across SpicyGov's dashboard directories and SpicyDocs citation grammars.
 * Every profile link is validated by profileForRow or profileRoute against the live catalog.
 */
export type SearchKind =
  | 'members'
  | 'congress_bills'
  | 'committees'
  | 'scorecard_publishers'
  | 'fjc_judges'
  | 'lobbying_registrants';

export type DirectoryId = Exclude<SearchKind, 'congress_bills'>;

export type Entry = {
  /** Stable, globally unique key across snapshots (safe as a React key). */
  key: string;
  kind: SearchKind;
  row: Row;
  id: string;
  name: string;
  byline: string;
  badge?: string;
  sections: string[];
  /** Normalized names and aliases; a phrase match ranks first. */
  names: string[];
  /** Normalized words from names/aliases (weight 2–3). */
  words: string[];
  /** Normalized context words like state, party, or chamber (weight 1). */
  context: string[];
  boost: number;
};

type Built = {
  key?: string;
  id: string;
  name: string;
  byline: string;
  badge?: string;
  sections?: string[];
  aliases?: (string | null | undefined)[];
  context?: (string | null | undefined)[];
  boost: number;
};

export type KindInfo = {
  id: SearchKind;
  title: string;
  shortTitle: string;
  summary: string;
  sections: string[];
  scopeNote?: string;
};

export type DirectorySpec = {
  id: DirectoryId;
  requiredColumns: string[];
  columns: string[];
  build(row: Row): Built | undefined;
};

export const kindOrder: SearchKind[] = [
  'members',
  'congress_bills',
  'committees',
  'scorecard_publishers',
  'fjc_judges',
  'lobbying_registrants',
];

export const kindInfo: Record<SearchKind, KindInfo> = {
  members: {
    id: 'members',
    title: 'Members of Congress',
    shortTitle: 'Members',
    summary: 'Terms served, roll-call votes, sponsored bills, committees and scorecard ratings.',
    sections: ['Terms', 'Roll-call votes', 'Sponsored bills', 'Cosponsored bills', 'Committees'],
  },
  congress_bills: {
    id: 'congress_bills',
    title: 'Bills',
    shortTitle: 'Bills',
    summary: 'Sponsor, cosponsors, committees, actions and text versions for a bill.',
    sections: ['Sponsor', 'Cosponsors', 'Committees', 'Actions', 'Text versions'],
    scopeNote: 'Title search covers 41,914 indexed bills; enter any bill number for all Congresses.',
  },
  committees: {
    id: 'committees',
    title: 'Committees',
    shortTitle: 'Committees',
    summary: 'Rosters, subcommittees, referred bills and committee meetings.',
    sections: ['Roster', 'Subcommittees', 'Referred bills', 'Meetings'],
  },
  scorecard_publishers: {
    id: 'scorecard_publishers',
    title: 'Scorecard publishers',
    shortTitle: 'Scorecards',
    summary: 'Member scorecards grouped by Congress, with counts and stated periods.',
    sections: ['Scorecards by Congress'],
  },
  fjc_judges: {
    id: 'fjc_judges',
    title: 'Federal judges',
    shortTitle: 'Judges',
    summary: 'Appointments, service terms and court profiles for Article III judges.',
    sections: ['Appointments', 'Service terms', 'Court profile'],
  },
  lobbying_registrants: {
    id: 'lobbying_registrants',
    title: 'Lobbying registrants',
    shortTitle: 'Lobbying',
    summary: 'Clients, filings and quarterly lobbying profiles for each registered firm.',
    sections: ['Clients', 'Filings', 'Quarterly profiles'],
  },
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const year = (value: unknown) => /^\d{4}/.exec(text(value))?.[0] ?? '';
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });
const ordinalSuffix: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };
const nameCollator = new Intl.Collator('en');

export function ordinal(n: number): string {
  return `${n}${ordinalSuffix[ordinalRules.select(n)] ?? 'th'}`;
}

export function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const chambers: Record<string, [string, string]> = {
  sen: ['Senator', 'Former senator'],
  rep: ['Representative', 'Former representative'],
};

const states: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AS: 'American Samoa', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', DK: 'Dakota Territory', FL: 'Florida', GA: 'Georgia',
  GU: 'Guam', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', MP: 'Northern Mariana Islands', OH: 'Ohio', OK: 'Oklahoma',
  OL: 'Orleans Territory', OR: 'Oregon', PA: 'Pennsylvania', PI: 'Philippine Islands', PR: 'Puerto Rico',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VI: 'Virgin Islands', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

function formatPlace(stateCode: string, termType: string, districtRaw: string): string | undefined {
  const stateName = states[stateCode] || stateCode;
  if (!stateName) return undefined;
  if (termType !== 'rep' || !districtRaw) return stateName;
  if (districtRaw === '0') return `${stateName}, at-large`;
  const parsed = Number(districtRaw);
  if (Number.isInteger(parsed) && parsed > 0) return `${stateName}, ${ordinal(parsed)} district`;
  return stateName;
}

function otherNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap(item =>
      item && typeof item === 'object'
        ? [text((item as Row).official_full), [text((item as Row).first), text((item as Row).last)].filter(Boolean).join(' ')]
        : [],
    )
    .filter(Boolean);
}

/** Filings carry cities like "CAMP SPRINGS," and "ST. LOUIS": drop stray commas and shouting capitals. */
function displayCity(city: string): string {
  const clean = city.replace(/\s*,[\s,]*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
  if (clean !== clean.toUpperCase()) return clean;
  return clean.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());
}

export const directories: DirectorySpec[] = [
  {
    id: 'members',
    requiredColumns: ['bioguide_id', 'name_first', 'name_last'],
    columns: [
      'bioguide_id', 'name_first', 'name_last', 'name_nickname', 'name_suffix', 'name_official_full', 'other_names',
      'current_term_type', 'current_term_state', 'current_term_party', 'current_term_district',
      'first_term_start', 'last_term_end', 'roster',
    ],
    build(row) {
      const bioguide = text(row.bioguide_id);
      const first = text(row.name_first), last = text(row.name_last), suffix = text(row.name_suffix);
      const plain = [first, last].filter(Boolean).join(' ') + (suffix ? ', ' + suffix : '');
      const name = text(row.name_official_full) || plain;
      if (!bioguide || !name) return;
      const current = row.roster === 'current';
      const termType = text(row.current_term_type);
      const role = chambers[termType]?.[current ? 0 : 1];
      const state = text(row.current_term_state);
      const place = formatPlace(state, termType, text(row.current_term_district));
      const start = year(row.first_term_start);
      const end = current ? 'present' : year(row.last_term_end);
      const span = start && end ? `${start}–${end}` : start || undefined;
      const nickname = text(row.name_nickname);
      const modernMember = current || (!!end && Number(end) >= 1970);
      return {
        id: bioguide,
        name,
        badge: current ? 'Serving now' : undefined,
        sections: modernMember ? [...kindInfo.members.sections, 'Scorecards'] : kindInfo.members.sections,
        // Outweighs a name-prefix match, so a sitting member is not buried under historical namesakes.
        boost: current ? 6 : 0,
        byline: join(role, place, text(row.current_term_party) || undefined, span),
        aliases: [plain, bioguide, nickname ? `${nickname} ${last}` : undefined, ...otherNames(row.other_names)],
        context: [state, states[state], text(row.current_term_party), role, current ? 'current' : 'former'],
      };
    },
  },
  {
    id: 'committees',
    requiredColumns: ['system_code', 'name'],
    columns: ['system_code', 'chamber', 'name', 'committee_type', 'parent_name', 'is_subcommittee', 'is_current'],
    build(row) {
      const code = text(row.system_code);
      const name = text(row.name);
      if (!code || !name) return;
      const chamber = text(row.chamber), parent = text(row.parent_name), type = text(row.committee_type);
      const sub = row.is_subcommittee === true;
      const current = row.is_current === true;
      const kind = sub
        ? `Subcommittee${parent ? ' of ' + parent : ''}`
        : type && type !== chamber ? `${type} committee` : 'Committee';
      // Subcommittees too: House and Senate often publish identically named ones.
      const displayName = chamber && !name.toLowerCase().includes(chamber.toLowerCase())
        ? `${chamber} ${name}`
        : name;
      return {
        id: code,
        name: displayName,
        badge: current ? 'Current' : undefined,
        boost: (current ? 2 : 0) + (sub ? 0 : 1),
        byline: join(chamber || undefined, kind, row.is_current === false ? 'Former committee' : undefined),
        aliases: [name, code, chamber ? `${chamber} ${name}` : undefined],
        context: [chamber, parent, sub ? 'subcommittee' : 'committee'],
      };
    },
  },
  {
    id: 'scorecard_publishers',
    requiredColumns: ['publisher_id', 'name'],
    columns: ['publisher_id', 'name', 'abbreviation', 'aliases'],
    build(row) {
      const id = text(row.publisher_id), name = text(row.name);
      if (!id || !name) return;
      const abbreviation = text(row.abbreviation);
      return {
        id,
        name,
        boost: 1,
        byline: join('Scorecard publisher', abbreviation || undefined),
        aliases: [id, abbreviation, ...(Array.isArray(row.aliases) ? row.aliases.map(text) : [])],
        context: ['scorecard', 'ratings'],
      };
    },
  },
  {
    id: 'fjc_judges',
    requiredColumns: ['snapshot_id', 'nid', 'last_name'],
    columns: ['snapshot_id', 'nid', 'first_name', 'middle_name_raw', 'last_name', 'suffix_raw', 'birth_year_raw', 'death_year_raw'],
    build(row) {
      const nid = text(row.nid), snap = text(row.snapshot_id);
      const first = text(row.first_name), middle = text(row.middle_name_raw), last = text(row.last_name), suffix = text(row.suffix_raw);
      const name = [first, middle, last].filter(Boolean).join(' ') + (suffix ? ', ' + suffix : '');
      if (!nid || !snap || !last) return;
      const born = year(row.birth_year_raw), died = year(row.death_year_raw);
      return {
        key: `fjc_judges:${snap}:${nid}`,
        id: `NID ${nid}`,
        name,
        boost: died ? 0 : 1,
        byline: join('Article III judge', born ? (died ? `${born}–${died}` : `Born ${born}`) : undefined),
        aliases: [[first, last].filter(Boolean).join(' '), nid],
        context: ['judge', 'federal judge'],
      };
    },
  },
  {
    id: 'lobbying_registrants',
    requiredColumns: ['registrant_id', 'name'],
    columns: ['registrant_id', 'name', 'city', 'state'],
    build(row) {
      const id = text(row.registrant_id), name = text(row.name);
      if (!id || !name) return;
      const city = displayCity(text(row.city)), state = text(row.state);
      const place = [city, state].filter(Boolean).join(', ');
      return {
        id: `Registrant ${id}`,
        name,
        boost: 0,
        byline: join('Lobbying registrant', place || undefined),
        aliases: [id],
        context: [city, state, states[state], 'lobbying'],
      };
    },
  },
];

const splitWords = (values: string[]) => [...new Set(values.flatMap(v => v.split(' ')).filter(Boolean))];

export function buildDirectoryEntries(spec: DirectorySpec, rows: Row[]): Entry[] {
  const entries: Entry[] = [];
  for (const row of rows) {
    const built = spec.build(row);
    if (!built) continue;
    const { aliases = [], context = [], sections, key, ...rest } = built;
    const names = [...new Set([built.name, ...aliases.map(a => a ?? '')].map(normalize).filter(Boolean))];
    const keyRow = Object.fromEntries(spec.requiredColumns.filter(c => c in row).map(c => [c, row[c]]));
    entries.push({
      ...rest,
      key: key ?? `${spec.id}:${built.id}`,
      kind: spec.id,
      row: keyRow,
      sections: sections ?? kindInfo[spec.id].sections,
      names,
      words: splitWords(names),
      context: splitWords(context.map(c => normalize(c ?? ''))),
    });
  }
  return entries;
}

const billShortKinds: Record<string, string> = {
  hr: 'H.R.', s: 'S.', hres: 'H.Res.', sres: 'S.Res.',
  hjres: 'H.J.Res.', sjres: 'S.J.Res.', hconres: 'H.Con.Res.', sconres: 'S.Con.Res.',
};

export function billShortCitation(billId: string): { short: string; congress: number } | undefined {
  const [c, kind, num] = billId.split('-');
  const congress = Number(c);
  if (!billShortKinds[kind] || !Number.isInteger(congress) || !num) return undefined;
  return { short: `${billShortKinds[kind]} ${num}`, congress };
}

export function buildBillEntries(bills: Bill[]): Entry[] {
  const entries: Entry[] = [];
  for (const bill of bills) {
    if (!bill.bill_id) continue;
    const cited = billShortCitation(bill.bill_id);
    const title = text(bill.title);
    const name = title || billLabel(bill.bill_id);
    const byline = cited ? `${cited.short} · ${ordinal(cited.congress)} Congress` : billLabel(bill.bill_id);
    const aliases = [bill.bill_id, cited?.short, cited ? `${cited.short} ${cited.congress}` : undefined];
    const names = [...new Set([name, ...aliases.map(a => a ?? '')].map(normalize).filter(Boolean))];
    const boost = cited ? (cited.congress >= 118 ? 2 : cited.congress >= 115 ? 1 : 0) : 0;
    entries.push({
      key: `congress_bills:${bill.bill_id}`,
      kind: 'congress_bills',
      row: { bill_id: bill.bill_id },
      id: bill.bill_id,
      name,
      byline,
      sections: kindInfo.congress_bills.sections,
      names,
      words: splitWords(names),
      context: splitWords((bill.subjects ?? []).map(s => normalize(s))),
      boost,
    });
  }
  return entries;
}

// Mirrors spicy_docs.interpretation.member_matching._HONORIFIC so queries like
// "Sen. Elizabeth Warren" or "Rep. Glenn Thompson" match cleanly.
const memberHonorific = /^(?:rep|sen|representative|senator|del|delegate|commissioner)\.?\s+(?=\S)/i;

export function stripMemberHonorific(query: string): string {
  return query.trim().replace(memberHonorific, '');
}

const personKinds: ReadonlySet<SearchKind> = new Set(['members', 'fjc_judges']);
const nameSuffix = / (?:jr|sr|ii|iii|iv)$/;

/** True when a one-word query is exactly a person's surname ("warren" for Elizabeth Warren). */
function isSurname(entry: Entry, phrase: string): boolean {
  if (!personKinds.has(entry.kind)) return false;
  const primary = (entry.names[0] ?? '').replace(nameSuffix, '');
  return primary.endsWith(' ' + phrase);
}

/**
 * All query words must match. Exact words outrank prefixes; names outrank context.
 * A one-word query that is someone's surname outranks the same word as a first name.
 */
export function scoreEntry(entry: Entry, tokens: string[], phrase: string): number {
  let total = 0;
  let matchedNameWord = false;
  for (const token of tokens) {
    let best = 0;
    for (const word of entry.words) {
      if (word === token) { best = 3; matchedNameWord = true; break; }
      if (best < 2 && token.length > 1 && word.startsWith(token)) { best = 2; matchedNameWord = true; }
    }
    if (!best && entry.context.includes(token)) best = 1;
    if (!best) return 0;
    total += best;
  }
  if (!matchedNameWord) return 0;
  if (entry.names.includes(phrase)) total += 8;
  else if (tokens.length === 1 && isSurname(entry, phrase)) total += 5;
  else if (entry.names.some(name => name.startsWith(phrase))) total += 4;
  else if (tokens.length > 1 && entry.names.some(name => name.includes(phrase))) total += 3;
  return total + entry.boost;
}

export type KindMatches = {
  kind: SearchKind;
  matches: Entry[];
  total: number;
  topScore: number;
};

export function searchKindEntries(kind: SearchKind, entries: Entry[], query: string): KindMatches {
  const effective = kind === 'members' ? stripMemberHonorific(query) : query;
  const phrase = normalize(effective);
  const tokens = phrase.split(' ').filter(Boolean);
  if (!tokens.length || phrase.replace(/ /g, '').length < 2) {
    return { kind, matches: [], total: 0, topScore: 0 };
  }
  const ranked: [Entry, number][] = [];
  for (const entry of entries) {
    const value = scoreEntry(entry, tokens, phrase);
    if (value) ranked.push([entry, value]);
  }
  ranked.sort((a, b) => b[1] - a[1] || nameCollator.compare(a[0].name, b[0].name));
  return {
    kind,
    matches: ranked.map(([entry]) => entry),
    total: ranked.length,
    topScore: ranked[0]?.[1] ?? 0,
  };
}

// Each Congress begins at noon EST (17:00 UTC) on January 3 of an odd year.
export function congressOn(date: Date): number {
  const yearNum = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  const beforeStart = yearNum % 2 === 1 && month === 0 && (day < 3 || (day === 3 && hour < 17));
  return Math.floor((yearNum - 1789 - (beforeStart ? 1 : 0)) / 2) + 1;
}

// Pinned grammars exported from spicy-docs / spicy_docs_citations.
const dashChars = new RegExp('[' + grammar.dashSpellings + ']', 'g');
const billIdentityExact = new RegExp(`^(?:${grammar.billIdentity})$`);
const billDesignatorExact = new RegExp(`^(?:${grammar.billDesignator})$`, 'i');
const billSpelledExact = new RegExp(grammar.billSpelledResolution, 'i');
const regsgovDocketExact = new RegExp(`^(?:${grammar.regsgovDocket})$`);
const gaoReportExact = new RegExp(`^(?:${grammar.gaoReport})$`, 'i');
const rinExact = new RegExp(`^(?:${grammar.rin})$`, 'i');
const frDocumentExact = new RegExp(`^(?:${grammar.federalRegisterDocument})$`);
// Letter-prefixed CRS report IDs from spicy_docs_citations.grammars.reports.CRS_REPORT_PATTERN.
const crsReportExact = /^(?:(?:IF|TE)[1-9]\d{4}|(?:R|RL|RS|IN|LSB|IG|MM)[1-9]\d{3,5})$/i;
const committeeCodeShape = /^(?:[hj]s|[hj]l|[hj]c|ss|sl|sc|sp|jc)[a-z]{2}\d{2}$/i;

const billTypeMap: Record<string, string> = {
  hr: 'hr', s: 's', hres: 'hres', sres: 'sres',
  hjres: 'hjres', sjres: 'sjres', hconres: 'hconres', sconres: 'sconres',
};

function parseBillCore(textPart: string): { billType: string; billNumber: number } | undefined {
  const trimmed = textPart.trim();
  const spelled = billSpelledExact.exec(trimmed);
  if (spelled) {
    const chamber = spelled[1].toLowerCase() === 'house' ? 'h' : 's';
    const mod = (spelled[2] ?? '').toLowerCase();
    const billType = chamber + (mod === 'joint' ? 'jres' : mod === 'concurrent' ? 'conres' : 'res');
    const billNumber = Number(spelled[3]);
    return billNumber >= 1 ? { billType, billNumber } : undefined;
  }
  if (!billDesignatorExact.test(trimmed)) return undefined;
  const split = /^([A-Za-z.\s]+?)(\d{1,5})$/.exec(trimmed);
  if (!split) return undefined;
  const key = split[1].replace(/[.\s]+/g, '').toLowerCase();
  const billType = billTypeMap[key];
  const billNumber = Number(split[2]);
  if (!billType || !Number.isInteger(billNumber) || billNumber < 1) return undefined;
  return { billType, billNumber };
}

function parseCongressTag(raw: string, allowBareNumber: boolean): number | undefined {
  const cleaned = raw.trim().replace(/^[(\s,:-]+|[)\s,:-]+$/g, '');
  const match = allowBareNumber
    ? /^([1-9]\d{0,2})(?:(?:st|nd|rd|th)(?:\s+congress)?)?$/i.exec(cleaned)
    : /^([1-9]\d{0,2})(?:st|nd|rd|th)(?:\s+congress)?$/i.exec(cleaned);
  return match ? Number(match[1]) : undefined;
}

export type IdentifierMatch =
  | {
      kind: 'bill';
      billId: string;
      billType: string;
      billNumber: number;
      label: string;
      congressGiven: boolean;
      others: { billId: string; label: string; congress: number }[];
    }
  | { kind: 'member'; bioguideId: string }
  | { kind: 'committee'; systemCode: string }
  | { kind: 'docket'; docketId: string }
  | { kind: 'gao_report'; reportId: string }
  | { kind: 'rin'; rin: string }
  | { kind: 'fr_document'; documentNumber: string }
  | { kind: 'fr_citation'; citation: string; url: string; scannedIssue: boolean }
  | { kind: 'crs_report'; reportId: string };

export type ParseIdentifierOptions = {
  now?: Date;
  /** Highest Congress known to be published, preventing clock rollover to an unpublished Congress. */
  latestCongress?: number;
  /** Loaded live committee system codes so every published code resolves directly. */
  committeeCodes?: ReadonlySet<string>;
};

function makeBillMatch(
  billType: string,
  billNumber: number,
  congress: number,
  congressGiven: boolean,
): IdentifierMatch {
  const id = (c: number) => `${c}-${billType}-${billNumber}`;
  const others = congressGiven
    ? []
    : [1, 2, 3].map(n => congress - n).filter(c => c > 0).map(c => ({ billId: id(c), label: billLabel(id(c)), congress: c }));
  return { kind: 'bill', billId: id(congress), billType, billNumber, label: billLabel(id(congress)), congressGiven, others };
}

/**
 * Recognize structured government identifiers grounded in spicy_docs_citations grammars:
 * Bioguide IDs, committee codes, bills (canonical IDs, designators, spelled resolutions),
 * Regulations.gov dockets, GAO reports, RINs, Federal Register citations/doc numbers, and CRS reports.
 */
export function parseIdentifier(query: string, options: ParseIdentifierOptions = {}): IdentifierMatch | undefined {
  const now = options.now ?? new Date();
  const value = query.trim().replace(dashChars, '-');
  if (!value) return undefined;

  if (/^[A-Za-z]\d{6}$/.test(value)) {
    return { kind: 'member', bioguideId: value.toUpperCase() };
  }

  const lower = value.toLowerCase();
  if (options.committeeCodes?.has(lower) || committeeCodeShape.test(value)) {
    return { kind: 'committee', systemCode: lower };
  }

  const maxCongress = Math.max(congressOn(now), options.latestCongress ?? 0);
  const defaultCongress = options.latestCongress ?? congressOn(now);

  // 1. Canonical bill ID ("118-hr-8467") from spicy-docs billIdentity.
  const exactBill = billIdentityExact.exec(lower);
  if (exactBill) {
    const congress = Number(exactBill[1]);
    const billType = exactBill[2];
    const billNumber = Number(exactBill[3]);
    if (congress >= 1 && congress <= maxCongress && billNumber >= 1) {
      return makeBillMatch(billType, billNumber, congress, true);
    }
    return undefined;
  }

  // 2. Bill designator or spelled resolution with optional leading or trailing Congress.
  // Preserve token boundaries so digits never merge across spaces ("S. 5 118th" stays separate).
  const bareBill = parseBillCore(value);
  if (bareBill) {
    return makeBillMatch(bareBill.billType, bareBill.billNumber, defaultCongress, false);
  }

  const leadingMatch = /^([1-9]\d{0,2}(?:st|nd|rd|th)(?:\s+congress)?)\s*[,:-]?\s+(.+)$/i.exec(value);
  if (leadingMatch) {
    const congress = parseCongressTag(leadingMatch[1], false);
    const core = parseBillCore(leadingMatch[2]);
    if (congress && core && congress >= 1 && congress <= maxCongress) {
      return makeBillMatch(core.billType, core.billNumber, congress, true);
    }
  }

  const trailingParen = /^(.+?)\s*\(([^()]+)\)$/.exec(value);
  if (trailingParen) {
    const core = parseBillCore(trailingParen[1]);
    const congress = parseCongressTag(trailingParen[2], true);
    if (core && congress && congress >= 1 && congress <= maxCongress) {
      return makeBillMatch(core.billType, core.billNumber, congress, true);
    }
  }

  const trailingSpaced = /^(.+?)(?:\s*,\s*|\s+)([1-9]\d{0,2}(?:(?:st|nd|rd|th)(?:\s+congress)?)?)$/i.exec(value);
  if (trailingSpaced) {
    const core = parseBillCore(trailingSpaced[1]);
    const congress = parseCongressTag(trailingSpaced[2], true);
    if (core && congress && congress >= 1 && congress <= maxCongress) {
      return makeBillMatch(core.billType, core.billNumber, congress, true);
    }
  }

  // 3. Federal Register printed citation ("89 FR 31962") via spicygov's existing source-links resolver.
  const fr = federalRegisterSources(value);
  if (fr.exact && fr.locators.length === 1) {
    const [loc] = fr.locators;
    return { kind: 'fr_citation', citation: loc.citation, url: loc.url, scannedIssue: loc.scannedIssue };
  }

  // 4. GAO report ID ("GAO-24-106123", "RCED-98-123").
  if (gaoReportExact.test(value)) {
    return { kind: 'gao_report', reportId: value.toUpperCase() };
  }

  // 5. RIN ("2040-AF15").
  if (rinExact.test(value)) {
    return { kind: 'rin', rin: value.toUpperCase() };
  }

  // 6. Regulations.gov docket ID ("EPA-HQ-OW-2017-0300", "FAA-2023-1234").
  if (regsgovDocketExact.test(value)) {
    return { kind: 'docket', docketId: value.toUpperCase() };
  }

  // 7. Federal Register document number ("2024-08523").
  if (frDocumentExact.test(value)) {
    const docYear = Number(value.slice(0, 4));
    if (docYear >= 1994 && docYear <= now.getUTCFullYear() + 1) {
      return { kind: 'fr_document', documentNumber: value };
    }
  }

  // 8. CRS report ID ("R43895", "RL30001", "IF10001", "IN12345", "LSB10123").
  if (crsReportExact.test(value)) {
    return { kind: 'crs_report', reportId: value.toUpperCase() };
  }

  return undefined;
}

export function dashboardHref(table: Dataset | undefined, row: Row): string | undefined {
  const route = table && profileForRow(table, row);
  return route?.kind === 'profile' ? route.href : undefined;
}

export function keyHref(table: Dataset | undefined, column: string, value: string): string | undefined {
  const route = table && profileRoute(table, [{ column, value }]);
  return route?.kind === 'profile' ? route.href : undefined;
}

export type SearchLocation = {
  query: string;
  kind: SearchKind | 'all';
  open?: string;
  tab?: string;
  congress?: number;
};

export function isProfileOrCollectionHref(href: string | undefined): boolean {
  if (!href || !href.startsWith('/?')) return false;
  try {
    const view = new URL(href, 'https://spicygov.ai').searchParams.get('view');
    return view === 'profile' || view === 'collection';
  } catch {
    return false;
  }
}

export function readSearchLocation(search: string): SearchLocation {
  const params = new URLSearchParams(search);
  const query = (params.get('q') ?? '').trim();
  const rawKind = params.get('kind') ?? 'all';
  const kind = kindOrder.includes(rawKind as SearchKind) ? (rawKind as SearchKind) : 'all';
  const rawOpen = (params.get('open') ?? '').trim();
  const open = isProfileOrCollectionHref(rawOpen) ? rawOpen : undefined;
  if (!open) return { query, kind };
  const rawTab = (params.get('tab') ?? '').trim();
  const tab = rawTab && rawTab.length <= 160 ? rawTab : undefined;
  const rawCong = params.get('congress');
  const parsedCong = rawCong && /^\d{1,3}$/.test(rawCong) ? Number(rawCong) : undefined;
  const congress = parsedCong && parsedCong >= 1 && parsedCong <= 200 ? parsedCong : undefined;
  return {
    query,
    kind,
    open,
    ...(tab ? { tab } : {}),
    ...(congress ? { congress } : {}),
  };
}

export function searchUrl(
  query: string,
  kind: SearchKind | 'all' = 'all',
  open?: string,
  extra?: { tab?: string; congress?: number },
): string {
  const params = new URLSearchParams();
  const trimmed = query.trim();
  if (trimmed) params.set('q', trimmed);
  if (trimmed && kind !== 'all') params.set('kind', kind);
  if (open && isProfileOrCollectionHref(open)) {
    params.set('open', open);
    if (extra?.tab) params.set('tab', extra.tab);
    if (extra?.congress && Number.isInteger(extra.congress) && extra.congress >= 1 && extra.congress <= 200) {
      params.set('congress', String(extra.congress));
    }
  }
  const encoded = params.toString();
  return encoded ? `/search/?${encoded}` : '/search/';
}

export type TrailCrumb = { href: string; label: string };

/**
 * Advance the in-pane drilldown trail when navigating from `current` to `targetHref`.
 * Returning to an earlier crumb unwinds the trail instead of creating loops.
 */
export function advanceTrail(trail: TrailCrumb[], current: TrailCrumb, targetHref: string): TrailCrumb[] {
  if (targetHref === current.href) return trail;
  const priorIndex = trail.findIndex(item => item.href === targetHref);
  if (priorIndex >= 0) return trail.slice(0, priorIndex);
  return [...trail, current];
}

export type HighlightPart = { text: string; match: boolean };

/** Split display text into plain and highlighted segments for matching query tokens. */
export function highlightParts(source: string, query: string): HighlightPart[] {
  // Longest tokens first so an exact word match is not shadowed by a shorter prefix token.
  const tokens = [...new Set(normalize(query).split(' ').filter(t => t.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (!tokens.length || !source) return [{ text: source, match: false }];
  const ranges: [number, number][] = [];
  const wordRegex = /[A-Za-z0-9\u00C0-\u024F\u0300-\u036F'’`]+/g;
  let m: RegExpExecArray | null;
  while ((m = wordRegex.exec(source))) {
    const raw = m[0];
    const norm = normalize(raw);
    if (!norm) continue;
    for (const token of tokens) {
      if (norm === token) {
        ranges.push([m.index, m.index + raw.length]);
        break;
      }
      if (norm.startsWith(token)) {
        let consumed = 0, end = 0;
        for (const ch of raw) {
          end += ch.length;
          const nch = normalize(ch);
          if (nch) consumed += nch.length;
          if (consumed >= token.length) break;
        }
        ranges.push([m.index, m.index + end]);
        break;
      }
    }
  }
  if (!ranges.length) return [{ text: source, match: false }];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) prev[1] = Math.max(prev[1], ranges[i][1]);
    else merged.push(ranges[i]);
  }
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push({ text: source.slice(cursor, start), match: false });
    parts.push({ text: source.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < source.length) parts.push({ text: source.slice(cursor), match: false });
  return parts;
}
