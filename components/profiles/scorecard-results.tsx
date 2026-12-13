import {createContext, useContext, useEffect, useState, type ReactNode} from 'react';
import type {Collection, Dataset, Row} from '../../lib/catalog';
import type {NavigateProfile} from '../../lib/profile-types';
import {loadScores, ratingValue, resolvedResult, scorecardItemTitle, scoreRequest, scoreVersions, type ScoreData} from '../../lib/scorecard-results';
import {loadEditions} from '../../lib/scorecard-editions';
import {profileLinks} from '../../lib/profile-links';
import {ProfileLink} from './profile-link';

type Result = ScoreData | 'loading' | undefined;
export const Scores = createContext<Result>(undefined);

export function ScoreProvider({collection,table,section,row,children}:{
  collection:Collection; table?:string; section?:string; row:Row|null; children:ReactNode;
}) {
  const pin=import.meta.env?.VITE_SCORECARD_RELEASE;
  const target=scoreRequest(table,row,section);
  const versions=target ? scoreVersions(collection) : '';
  const id=target?.id, kind=target?.kind;
  const binding=JSON.stringify([pin,versions,kind,id]);
  const [result,set]=useState<{binding:string; data?:ScoreData}>();
  useEffect(()=>{
    if (!pin || !kind || !id) return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(4000)]);
    // Edition periods only arrange a subject's list. Scores still show when that read fails.
    const editions=kind==='editions' ? undefined : loadEditions(collection,signal).catch(()=>undefined);
    Promise.all([loadScores(pin,versions,{kind,id},signal).catch(()=>undefined),editions]).then(([data,editions])=>{
      if (!controller.signal.aborted) set({binding,data:data && {...data,editions}});
    });
    return ()=>controller.abort();
  },[binding,pin,versions,kind,id]);
  const value=target && pin ? result?.binding===binding ? result.data : 'loading' : undefined;
  return <Scores.Provider value={value}>{children}</Scores.Provider>;
}

const label = (x: unknown) => String(x??'').trim();
const join = (...parts:unknown[])=>parts.map(label).filter(Boolean).join(' · ');
const field = (name:string,x:unknown)=>label(x) ? name+' '+label(x) : '';
// ILA's catalogue and lifetime leaderboard report meetsThreshold. Its annual
// details report is_na instead. Never apply either convention to another series.
function rating(card:unknown,r:Row) {
  const value=ratingValue(r.value,r.unit);
  const status=label(r.status);
  const metric=label(r.metric_id);
  const threshold=/^ila:(?:202[2-5]|lifetime)-api-catalogue$/.test(label(card)) ||
    (card==='ila:api-details' && metric.startsWith('leaderboard:lifetime:'));
  const annual=card==='ila:api-details' && /^(?:allScores|scores):202[2-5]:/.test(metric);
  const unavailable=annual && status==='1';
  const lifetime=/life ?time|career|cumulative/i.test(label(r.name)+' '+label(r.period));
  const note=threshold && status==='false' ? 'Did not meet the publisher’s threshold' :
    threshold && status==='true' ? 'Meets the publisher’s threshold' :
    annual && status==='0' ? 'Publisher marked this value as applicable' :
    field('Publisher status',status);
  return <div className="profile-rating">
    <span>{label(r.name)||'Published score'}{r.period && r.period!==r.name ? ' · '+label(r.period) : ''}</span>
    <strong>{unavailable ? 'N/A' : value || 'No value published'}</strong>
    {unavailable ? value && <span>Reported value {value}</span> : note && <span>{note}</span>}
    {label(r.rank) && <span>Rank {label(r.rank)}</span>}
    {lifetime && <span>Not limited to one session</span>}
  </div>;
}

function publishedRating(row:Row,metric?:Row) {
  return rating(row.scorecard_id,{...metric,metric_id:row.metric_id,value:label(row.value_text)||row.value_number,
    status:row.value_status_text,rank:row.rank_text});
}

function Ratings({card,ratings}:{card:unknown; ratings:Row[]}) {
  if (!ratings.length) return <p>This edition lists the member without a published rating.</p>;
  const first=ratings.filter(r=>r.primary===true);
  const visible=first.length ? first : ratings.slice(0,1);
  const more=ratings.filter(r=>!visible.includes(r));
  const show=(r:Row)=><div key={label(r.metric_id)}>{rating(card,r)}</div>;
  return <>{visible.map(show)}
    {!!more.length && <details><summary>Other published scores ({more.length})</summary>{more.map(show)}</details>}
  </>;
}

export const resultTables=new Set(['scorecard_member_links','scorecard_item_links','scorecard_member_ratings',
  'scorecard_member_item_results','scorecard_action_comparisons','scorecard_metric_items']);
function details(data:Result,row:Row) {
  const ed=data && data!=='loading' && data.kind==='editions' && data.id===row.scorecard_id ? data.rows[0] : undefined;
  const find=(group:string,key:string) => (ed?.[group] as Row[]|undefined)?.find(v=>v[key]===row[key]);
  const item=find('items','item_id'), person=find('members','publisher_member_key'), metric=find('metrics','metric_id');
  return {ed,item,person,metric};
}

function actionFacts(row:Row) {
  const counts=row.counts_toward_metric;
  return join(field('Action',row.action_text??row.publisher_action_text),
    field('Publisher result',row.result_text??row.publisher_credit_text),field('Contribution',row.contribution_text),
    field('Official vote',row.official_position_text),field('Eligibility',row.eligibility_text),
    counts===true ? 'Counts toward the score' : counts===false ? 'Excluded from the score' : '');
}

export function ScorecardRow({table,row,collection,evidence,onNavigate,origin}:{
  table:Dataset;row:Row;collection:Collection;evidence?:string;origin?:string;onNavigate:NavigateProfile;
}) {
  const data=useContext(Scores);
  const isMember=table.id==='scorecard_member_links';
  const link=(href:string|undefined,children:ReactNode)=>href ?
    <ProfileLink href={href} onNavigate={onNavigate}>{children}</ProfileLink> : children;
  if (isMember || table.id==='scorecard_item_links') {
    if (origin==='scorecard_members' || origin==='scorecard_items') {
      const target=row.resolution_status==='resolved' ? join(row.bioguide_id,row.bill_id,row.vote_id,row.amendment_id) : '';
      return <li>{link(evidence,join(field('Match status',row.resolution_status),target)||'Match evidence')}</li>;
    }
    const r=resolvedResult(data,row);
    const basis=data && data!=='loading' ? data.editions?.get(label(row.scorecard_id))?.basis : undefined;
    const dest=isMember?'scorecard_members':'scorecard_items';
    const route=evidence && profileLinks(collection,table)?.field(row,isMember?'publisher_member_key':'item_id');
    const href=route && route.kind==='profile' && route.id===dest ? route.href : undefined;
    if (!r) return <li>{link(evidence,join(row.scorecard_id,row.item_id)||'Scorecard record')}
      <p>{data==='loading' ? 'Checking published results…' : 'The result could not be verified for this edition.'}</p></li>;
    return <li className="profile-score">
      {link(href,join(r.publisher,r.edition)||'Published scorecard')}
      {isMember ? <Ratings card={r.scorecard_id} ratings={r.ratings as Row[]}/> :
        <><p><strong>{label(r.title)||label(r.roll)||'Scored action'}</strong></p><p>{join(r.kind,r.date)}</p>
          <p>{field('Publisher position on this item ·',r.position)||'No position stated for this item.'}</p></>}
      {(basis || evidence) && <p className="profile-score-source">{basis}{basis && evidence && ' · '}{evidence && link(evidence,'View match evidence')}</p>}
    </li>;
  }
  const {ed,item,person,metric}=details(data,row);
  const participation=label(row.participation_id).replace(/([a-z])([A-Z])/g,'$1 $2');
  const rule=table.id==='scorecard_metric_items' ? join(participation,field('Weight',row.weight_text)) : '';
  const isRating=table.id==='scorecard_member_ratings';
  const title=join(person?.name,item?.title||item?.roll,isRating && person?.name ? '' : metric?.name) || (isRating?'Published rating':'Scored action');
  return <li>{link(evidence,title)}
    {!ed && <p>{data==='loading' ? 'Checking scorecard details…' : 'Edition details unavailable. Showing the published fields.'}</p>}
    {rule && <p>{rule}</p>}
    {isRating ? publishedRating(row,metric) :
      <><p>{join(item?.kind,item?.date,actionFacts(row))}</p>{!!(row.publisher_position_text || item?.position) &&
        <p>{field('Publisher position',row.publisher_position_text||item?.position)}</p>}</>}
  </li>;
}

export function ScorecardSummary({table,row}:{table:Dataset;row:Row}) {
  const data=useContext(Scores);
  const {ed,item,person,metric}=details(data,row);
  const name=label(person?.name||row.member_name);
  const edition=join(ed?.publisher??row.publisher_name_text,ed?.edition??row.title);
  const title=table.id==='scorecards' ? label(row.title) :
    join(name,item?.title||item?.roll||scorecardItemTitle(row)) || label(metric?.name??row.name) || table.label;
  const sub=table.id==='scorecards'?label(row.publisher_name_text):edition;
  return <>
    <h1 className={title.length>80?'profile-long-title':undefined}>{title}</h1>
    {sub && sub!==title && <p className="profile-byline">{sub}</p>}
    {table.id==='scorecard_member_ratings' &&
      publishedRating(row,metric)}
    {table.id==='scorecard_members' && <p>{join(row.chamber_text,row.state,row.party)}</p>}
    {(item || table.id==='scorecard_items') && <p>{join(item?.kind??row.item_kind_text,item?.date??row.item_date_text,
      field('Publisher position',item?.position??row.publisher_position_text))}</p>}
    {!ed && table.id!=='scorecards' && <p className="profile-muted">{data==='loading' ?
      'Checking scorecard details…' : 'Edition details unavailable. Showing the published fields.'}</p>}
    {actionFacts(row) && <p>{actionFacts(row)}</p>}
    {table.id==='scorecard_member_item_results' && !actionFacts(row) && <p>No result stated for this action.</p>}
    {table.id==='scorecard_members' && <p>These scores and action marks come from the publisher. Each organization sets its own criteria.</p>}
    {table.id==='scorecards' && <p>Scores reflect this organization’s criteria. Other organizations may use different actions and scales.</p>}
  </>;
}
