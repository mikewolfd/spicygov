import { ensureTableMembers, uniqueTables, type Collection, type Dataset, type Row } from './catalog';
import { ordinal } from './entity-search';
import { hash, loadObject, sha256, shape } from './prepared-objects';
import { canonicalKey } from './profile-blocks';
import { profileForRow } from './profile-keys';
import { object } from './publication-evidence';

export type MemberCongressRollup = {
  n: number;
  b: number;
  en: number;
  y: number;
  na: number;
  nv: number;
  o: number;
};

export type MemberTermSummary = {
  t: string;
  s: string;
  e: string;
  st: string;
  p: string;
  d?: string;
};

export type MemberBillSample = {
  id: string;
  c: number;
  t: string;
  d: string;
  l: string;
  a?: string;
  law?: boolean;
};

export type MemberVoteSample = {
  id: string;
  c: number;
  ch: string;
  s: string;
  rn: string;
  d: string;
  t: string;
  res: string;
  p: string;
  pn: string;
  y?: number;
  n?: number;
  bid?: string;
};

export type MemberCommitteeEntry = {
  id?: string;
  n: string;
  r?: string;
  sub?: boolean;
};

export type MemberSummaryData = {
  counts: {
    bills: number;
    enacted: number;
    cosponsored: number;
    amendments: number;
    votes: number;
    scorecards: number;
  };
  congresses: MemberCongressRollup[];
  terms: MemberTermSummary[];
  areas: [string, number][];
  bills: MemberBillSample[];
  votes: MemberVoteSample[];
  committees: Record<string, MemberCommitteeEntry[]>;
};

export type BillSummaryData = {
  counts: {
    actions: number;
    distinctActions: number;
    cosponsors: number;
    withdrawn: number;
    committees: number;
    versions: number;
    votes: number;
    amendments: number;
  };
  stages: [string, string][];
  actions: [string, string][];
  parties: [string, number][];
  cosponsors: [string, string, string, string, string][];
  committees: [string, string, string, boolean][];
  versions: [string, string, string][];
  law?: string;
  summary?: {
    t: string;
    d: string;
    desc: string;
    tr?: boolean;
  };
};

export type CommitteeMemberEntry = {
  id?: string;
  n: string;
  p?: string;
  st?: string;
  r?: string;
};

export type CommitteeSubEntry = {
  id: string;
  n: string;
  cur: boolean;
};

export type CommitteeReferralEntry = {
  id: string;
  c: number;
  t: string;
  d: string;
  sp: string;
};

export type CommitteeSummaryData = {
  counts: {
    members: number;
    subcommittees: number;
    referrals: number;
  };
  rosterCongress?: number | null;
  updated?: string;
  leaders: CommitteeMemberEntry[];
  members: CommitteeMemberEntry[];
  parties: [string, number][];
  subcommittees: CommitteeSubEntry[];
  referrals: CommitteeReferralEntry[];
  web?: string;
};

export type ScorecardPublisherInfo = {
  id: string;
  name: string;
  url?: string;
};

export type PublisherMap = Record<string, ScorecardPublisherInfo>;

export type DashboardSummaryPayload =
  | { kind: 'members'; data: MemberSummaryData; publishers?: PublisherMap }
  | { kind: 'congress_bills'; data: BillSummaryData }
  | { kind: 'committees'; data: CommitteeSummaryData };

const supportedTables = new Set(['members', 'congress_bills', 'committees']);

// Cache root manifests by immutable SHA-256 digest so navigating between dashboards is instant.
const manifestCache = new Map<string, Promise<unknown>>();
function loadManifest(pin: string, signal: AbortSignal): Promise<unknown> {
  let cached = manifestCache.get(pin);
  if (!cached) {
    const req = loadObject(pin, undefined, 'prepared-tables').catch(() => undefined);
    cached = req;
    req.then(v => {
      if (v === undefined && manifestCache.get(pin) === req) manifestCache.delete(pin);
    });
    manifestCache.set(pin, cached);
    if (manifestCache.size > 4) manifestCache.delete(manifestCache.keys().next().value!);
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    cached!.then(resolve).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function verifyDeps(
  selected: Map<string, Dataset | undefined>,
  deps: Record<string, unknown>,
  signal: AbortSignal,
): Promise<boolean> {
  const entries = Object.entries(deps);
  if (!entries.length) return false;
  const checks = await Promise.all(
    entries.map(async ([id, expected]) => {
      const source = selected.get(id);
      if (
        !source ||
        !hash(expected) ||
        source.recordsAvailable === false ||
        !['current', 'older-publication', 'undocumented'].includes(source.metadataState)
      ) {
        return false;
      }
      const { members, memberCount } = await ensureTableMembers(source, signal);
      if (
        !members.length ||
        (memberCount ?? members.length) !== members.length ||
        !members.every(m => /^sha256:[a-f0-9]{64}$/.test(m.sha256 ?? ''))
      ) {
        return false;
      }
      return (await sha256(new TextEncoder().encode(members.map(m => m.sha256).join('')))) === expected;
    }),
  );
  return checks.every(Boolean);
}

/**
 * Read a verified precomputed dashboard summary for Member, Bill, or Committee dashboards.
 * Every contributing source table's SHA-256 is checked against the active catalog before returning.
 */
export async function readDashboardSummary(
  collection: Collection,
  table: Dataset,
  row: Row,
  pin: string,
  signal: AbortSignal,
): Promise<DashboardSummaryPayload | undefined> {
  if (signal.aborted || !hash(pin) || !supportedTables.has(table.id)) return;
  const route = profileForRow(table, row);
  if (route.kind !== 'profile' || route.filters.length !== 1) return;
  const selected = uniqueTables(collection.tables);
  if (selected.get(table.id) !== table) return;

  const root = await loadManifest(pin, signal);
  if (
    !shape(root, ['version', 'policy', 'tables', 'publishers']) ||
    root.version !== 1 ||
    root.policy !== 'dashboard-summaries-1' ||
    !object(root.tables)
  ) {
    return;
  }

  const entry = root.tables[table.id];
  if (!shape(entry, ['root', 'deps']) || !hash(entry.root) || !object(entry.deps) || !Object.hasOwn(entry.deps, table.id)) {
    return;
  }

  const key = canonicalKey(
    route.filters.map(f => table.columns.find(c => c.name === f.column)?.type ?? ''),
    route.filters.map(f => (f.isNull ? null : f.value)),
    table.id,
  );
  if (!key) return;

  const depsOk = await verifyDeps(selected, entry.deps, signal);
  if (!depsOk || signal.aborted) return;

  const { readParquetProfile } = await import('./profile-parquet');
  const data = await readParquetProfile(table.id, entry.root, key, 'prepared-tables', signal, 6);
  if (signal.aborted || !object(data)) return;

  if (table.id === 'members') {
    let publishers: PublisherMap | undefined;
    if (shape(root.publishers, ['deps', 'items']) && object(root.publishers.deps) && object(root.publishers.items)) {
      const pubOk = await verifyDeps(selected, root.publishers.deps, signal);
      if (pubOk && !signal.aborted) {
        publishers = root.publishers.items as PublisherMap;
      }
    }
    return { kind: 'members', data: data as unknown as MemberSummaryData, publishers };
  }
  if (table.id === 'congress_bills') {
    return { kind: 'congress_bills', data: data as unknown as BillSummaryData };
  }
  if (table.id === 'committees') {
    return { kind: 'committees', data: data as unknown as CommitteeSummaryData };
  }
}

// --- Pure presentation helpers shared by redesigned dashboards ---

const billTypeSlug: Record<string, string> = {
  hr: 'house-bill',
  s: 'senate-bill',
  hres: 'house-resolution',
  sres: 'senate-resolution',
  hjres: 'house-joint-resolution',
  sjres: 'senate-joint-resolution',
  hconres: 'house-concurrent-resolution',
  sconres: 'senate-concurrent-resolution',
};

/** Official Congress.gov URL for a canonical bill_id (e.g. "116-s-693"). */
export function congressGovBillUrl(billId: string): string | undefined {
  const m = /^(\d+)-([a-z]+)-(\d+)$/.exec(billId.trim().toLowerCase());
  if (!m) return undefined;
  const congress = Number(m[1]);
  const slug = billTypeSlug[m[2]];
  const num = Number(m[3]);
  if (!slug || !Number.isInteger(congress) || congress < 1 || !Number.isInteger(num) || num < 1) return undefined;
  return `https://www.congress.gov/bill/${ordinal(congress)}-congress/${slug}/${num}`;
}

const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format an ISO YYYY-MM-DD date as "Nov 7, 2019" without timezone drift. */
export function formatShortDate(iso: string | undefined | null): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso.trim();
  const mon = shortMonths[Number(m[2]) - 1];
  if (!mon) return iso.trim();
  return `${mon} ${Number(m[3])}, ${m[1]}`;
}

/** Days elapsed between two ISO YYYY-MM-DD dates (UTC midnight). */
export function daysBetween(startIso: string | undefined, endIso: string | undefined): number | undefined {
  if (!startIso || !endIso) return undefined;
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(startIso.trim());
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(endIso.trim());
  if (!a || !b) return undefined;
  const t1 = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const t2 = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  const diff = Math.round((t2 - t1) / 86_400_000);
  return diff >= 0 ? diff : undefined;
}

/** Calendar years span for a Congress number (e.g. 119 -> "2025–2027"). */
export function congressYears(congress: number): string {
  const start = 1789 + (congress - 1) * 2;
  return `${start}–${start + 2}`;
}

/** Compute dynamic whole-year tenure from first term start to end (or now if currently serving). */
export function computeTenureYears(
  firstStart: string | undefined,
  lastEnd: string | undefined,
  isCurrent: boolean,
  now: Date = new Date(),
): number | undefined {
  if (!firstStart) return undefined;
  const m1 = /^(\d{4})-(\d{2})-(\d{2})/.exec(firstStart.trim());
  if (!m1) return undefined;
  const startMs = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  let endMs = now.getTime();
  if (!isCurrent && lastEnd) {
    const m2 = /^(\d{4})-(\d{2})-(\d{2})/.exec(lastEnd.trim());
    if (m2) endMs = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  }
  const years = Math.floor((endMs - startMs) / (365.2425 * 86_400_000));
  return years >= 0 ? years : undefined;
}

/** Short party abbreviation ("D", "R", "I") for compact badges and split bars. */
export function partyAbbr(party: string | undefined | null): string {
  const p = (party ?? '').trim().toLowerCase();
  if (p === 'd' || p.startsWith('democrat')) return 'D';
  if (p === 'r' || p.startsWith('republican')) return 'R';
  if (p === 'i' || p === 'id' || p.startsWith('indep')) return 'I';
  if (!p) return '';
  return party!.trim().slice(0, 3);
}

/** CSS modifier class for party coloring (non-partisan accessible tones). */
export function partyTone(party: string | undefined | null): 'dem' | 'rep' | 'ind' | 'other' {
  const abbr = partyAbbr(party);
  if (abbr === 'D') return 'dem';
  if (abbr === 'R') return 'rep';
  if (abbr === 'I') return 'ind';
  return 'other';
}

const fullStateNames: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AS: 'American Samoa', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', GU: 'Guam',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', MP: 'Northern Mariana Islands', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', PR: 'Puerto Rico', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VI: 'Virgin Islands', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

export function stateName(code: string | undefined | null): string {
  const c = (code ?? '').trim().toUpperCase();
  return fullStateNames[c] ?? c;
}

/**
 * Some CRS summaries open with the bill title run straight into the first
 * sentence. Drop that title only when whitespace alone separates the two.
 */
export function stripLeadingTitle(summary: string, title: string): string {
  const t = title.trim();
  if (!t || !summary.startsWith(t)) return summary;
  const rest = summary.slice(t.length);
  return /^\s+\S/.test(rest) ? rest.trimStart() : summary;
}

/** A cosponsor's name without the trailing `[R-SD]` or `[D-NY-14]` the party-state badge repeats. */
export function stripPartyState(name: string): string {
  return name.replace(/\s*\[[A-Z]+-[A-Z]{2}(?:-[^\]]*)?\]$/, '');
}

const versionCodes: Record<string, string> = {
  ih: 'Introduced in House', is: 'Introduced in Senate', rh: 'Reported in House', rs: 'Reported in Senate',
  eh: 'Engrossed in House', es: 'Engrossed in Senate', eah: 'Engrossed Amendment House',
  eas: 'Engrossed Amendment Senate', rfh: 'Referred in House', rfs: 'Referred in Senate',
  pcs: 'Placed on Calendar Senate', pch: 'Placed on Calendar House', rds: 'Received in Senate',
  rdh: 'Received in House', ath: 'Agreed to House', ats: 'Agreed to Senate', cph: 'Considered and Passed House',
  cps: 'Considered and Passed Senate', enr: 'Enrolled Bill', pl: 'Public Law',
};

/** A text version's reading label. A raw slug (`enr`, `reported_in_senate`) is named or spelled out. */
export function versionLabel(label: string, code: string): string {
  const l = label.trim();
  if (l && !/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(l)) return l;
  const known = versionCodes[(l || code).toLowerCase()] ?? versionCodes[code.trim().toLowerCase()];
  if (known) return known;
  const words = (l || code).trim().replace(/[_-]+/g, ' ');
  return words ? words[0].toUpperCase() + words.slice(1) : 'Text version';
}
