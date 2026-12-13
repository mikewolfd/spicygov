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
export const isBillId = (value: string) => /^\d+-(?:hr|s|hres|sres|hjres|sjres|hconres|sconres)-\d+$/.test(value);

export function amendmentLabel(id: string) {
  const match = /^\d+-(h|s)amdt-(\d+)$/.exec(id);
  return match ? (match[1] === 's' ? 'S.' : 'H.') + 'Amdt. ' + match[2] : id;
}
