import type {Row} from './catalog';
import {billLabel, isBillId} from './measure-label';

export type VoteContext = {
  /** Caller verifies each unique, current source and the permitted join direction. */
  roll?: Row;
  rollVerified?: boolean;
  bill?: Row;
  billVerified?: boolean;
};

const text = (value:unknown) => typeof value==='string' ? value.trim() : '';
const clear = (count:unknown) => count===0 || count===0n || count==='0';

export function voteReference(id:unknown) {
  const parts = typeof id==='string' && /^(\d+)-(house|senate)-(\d+)-(\d+)$/.exec(id);
  if (!parts) return '';
  const [,congress,chamber,session,number] = parts;
  return (chamber==='senate' ? 'Senate' : 'House')+' roll call '+number+' · Congress '+congress+' · Session '+session;
}

// Preserve distinct wording in publication order. Documents and amendments are
// evidence about a single roll, never additional votes or sources of link IDs.
function chamberWording(roll:Row, shown:string[]) {
  const details = new Set<string>();
  function add(value:unknown) {
    const title=text(value);
    if (title && !shown.includes(title)) details.add(title);
  }
  add(roll.document_title);
  if (Array.isArray(roll.document_titles)) roll.document_titles.forEach(add);
  if (Array.isArray(roll.documents)) {
    for (const doc of roll.documents) {
      const name=text(doc?.name), title=text(doc?.title)||text(doc?.short_title);
      add(roll.documents.length>1 && name && title ? name+' · '+title : title||name);
    }
  }
  if (Array.isArray(roll.amendment_titles)) roll.amendment_titles.forEach(add);
  if (Array.isArray(roll.amendments)) {
    for (const amendment of roll.amendments) {
      const number=text(amendment?.number);
      if (number) add([number,text(amendment.purpose)].filter(Boolean).join(' · '));
    }
  }
  return [...details];
}

/** Use with a local member position or a roll. Only a verified supplement can
 * add another record's text. The caller retains the exact keys and builds URLs. */
export function voteLabel(row:Row, context:VoteContext={}) {
  const {bill,roll:supplement}=context;
  const local='member_key' in row || 'position' in row ? {} : row;
  const reference=voteReference(row.vote_id);
  const matched=reference && context.rollVerified===true && supplement?.vote_id===row.vote_id ? supplement : undefined;
  const roll=matched ? {...local,...matched} : local;
  const question=text(roll.vote_question_text)||text(roll.question);
  const title=text(roll.vote_title);
  const description=text(roll.vote_desc);
  const described=description && !question.includes(description) ? [question,description].filter(Boolean).join(' — ') : question;
  const action=title || described || reference || 'Roll call';
  const conflict=(local.conflict_count!=null && !clear(local.conflict_count)) ||
    (roll.conflict_count!=null && !clear(roll.conflict_count)) ||
    (matched && 'bill_id' in local && (local.bill_id??null)!==(matched.bill_id??null))
    ? 'The sources disagree about the linked measure.' : '';
  const id=roll.bill_id;
  const measure=reference && !conflict && clear(roll.conflict_count) && context.billVerified===true &&
    typeof id==='string' && isBillId(id) && id.split('-')[0]===String(row.vote_id).split('-')[0] &&
    bill?.bill_id===id && text(bill.title) ? {id,label:billLabel(id),title:text(bill.title)} : undefined;
  return {
    position:text(row.position), action, question, reference, conflict, measure,
    result:text(roll.result),
    date:text(row.vote_date)||text(roll.vote_date)||text(row.vote_day)||text(roll.vote_day),
    wording:chamberWording(roll,[action,question,measure?.title??'']),
  };
}
