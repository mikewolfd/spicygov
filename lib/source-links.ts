import type { Row } from './catalog';
import grammar from './source-link-grammar.json' with { type: 'json' };

const govInfo = 'https://www.govinfo.gov';
const billIdentity = new RegExp('^(?:' + grammar.billIdentity + ')$');
const billPackage = new RegExp('^(?:' + grammar.billPackage + ')$');

export type FederalRegisterLocator = {
  citation: string;
  volume: number;
  page: number;
  url: string;
  scannedIssue: boolean;
};

export function billPrintingSource(row: Row) {
  const { bill_id, version_code, package_id, body_version_id } = row;
  const versions: Record<string, string | null> = grammar.billVersions;
  const suffix = typeof version_code === 'string' && Object.hasOwn(versions, version_code)
    ? versions[version_code] : undefined;
  const identity = typeof bill_id === 'string' ? billIdentity.exec(bill_id) : null;
  if (suffix === null) return { status: 'listing' } as const;
  if (typeof package_id !== 'string' || !package_id) return { status: 'missing' } as const;

  const printing = billPackage.exec(package_id);
  // Some producers publish a newly observed suffix before the long-name vocabulary adds it.
  if (!identity || !printing || printing.slice(1, 4).join('-') !== bill_id || printing[4] !== (suffix ?? version_code)) {
    return { status: 'mismatch' } as const;
  }

  const details = govInfo + '/app/details/' + package_id;
  if (typeof body_version_id !== 'string' || !body_version_id) return { status: 'listing', details } as const;

  // The row names a package and retained text. GovInfo states the formats for that package.
  return {
    status: 'printing',
    packageId: package_id,
    details,
  } as const;
}

export function federalRegisterSources(query: string) {
  const trimmed = query.trim();
  const normalized = trimmed.replace(new RegExp('[' + grammar.dashSpellings + ']', 'g'), '-');
  const locators = new Map<string, FederalRegisterLocator>();
  let exact = false;
  for (const match of normalized.matchAll(new RegExp(grammar.federalRegister, 'g'))) {
    const volume = Number(match.groups!.volume);
    const page = Number(match.groups!.page.replace(',', ''));
    const end = match.index + match[0].length;
    // In a search box, an unspaced digit after the comma may be a mistyped page.
    if (!page || /^,\d/.test(normalized.slice(end))) continue;
    const citation = volume + ' FR ' + page;
    exact ||= match.index === 0 && end === normalized.length;
    locators.set(citation, {
      citation,
      volume,
      page,
      url: govInfo + '/link/fr/' + volume + '/' + page + '?link-type=pdf',
      scannedIssue: volume <= 59,
    });
  }
  return { exact, locators: [...locators.values()] };
}
