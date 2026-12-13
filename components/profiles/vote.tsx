import type { Collection, Row } from '../../lib/catalog';
import { profileLinks } from '../../lib/profile-links';
import { voteLabel } from '../../lib/profile-vote-label';
import type { NavigateProfile } from '../../lib/profile-types';
import { ProfileLink } from './profile-link';

export function voteInfo(row: Row, roll?: Row) {
  return voteLabel(row,{roll,rollVerified:!!roll,billVerified:!!roll,
    bill:roll && {bill_id:roll.bill_id,title:roll.bill_title}});
}

export function VoteDetails({collection, row, roll, onNavigate, showReference=true}: {
  collection: Collection; row: Row; roll?: Row; onNavigate: NavigateProfile; showReference?: boolean;
}) {
  const vote=voteInfo(row,roll);
  const source=roll ?? row;
  const route=vote.measure && profileLinks(collection,collection.tables.find(t=>t.id==='roll_call_votes'))?.field(source,'bill_id');
  const href=route?.kind==='profile' && route.id==='congress_bills' ? route.href : undefined;
  const measure=vote.measure && vote.measure.label+' · '+vote.measure.title;
  const totals=['yea','nay','present','not_voting'].flatMap((field,i)=>{
    const n=source[field];
    return typeof n==='number' || typeof n==='bigint' ? [String(n)+' '+['yea','nay','present','not voting'][i]] : [];
  });
  return <>
    {vote.question && !vote.action.includes(vote.question) && <p>{vote.question}</p>}
    {measure && <p>{href ? <ProfileLink href={href} onNavigate={onNavigate}>{measure}</ProfileLink> : measure}</p>}
    {vote.wording.map(subject=><p key={subject}>Chamber wording · {subject}</p>)}
    {vote.conflict && <p>{vote.conflict}</p>}
    {vote.result && (showReference ? <p><strong>{vote.result}</strong></p> :
      <dl className="profile-facts"><div><dt>Result</dt><dd>{vote.result}</dd></div></dl>)}
    {totals.length>0 && <p>{totals.join(' · ')}</p>}
    <p className="profile-muted">{[showReference && vote.action!==vote.reference && vote.reference,vote.date].filter(Boolean).join(' · ')}</p>
  </>;
}
