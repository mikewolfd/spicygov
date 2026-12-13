import {readDashboardFacts} from '../../lib/dashboard-facts';
import {useEffect, useState} from 'react';
import {PublicationChanged} from '../../lib/prepared-objects';
import {readDashboardPage} from '../../lib/prepared-lists';
import {profileLinks} from '../../lib/profile-links';
import type {ProfilePageProps, ProfileViewProps} from '../../lib/profile-types';

type Supplement=Pick<ProfileViewProps,'roll'|'supplementError'|'contextFacts'> & Partial<Pick<ProfilePageProps,'row'>>;

export function useDashboardContext({table,collection,route,row}:ProfilePageProps,ready:boolean,listPin?:string) {
  const [loaded,setLoaded]=useState<{source:typeof row; data:Supplement}>();
  const href=route.kind==='profile' ? route.href : undefined;
  useEffect(()=>{
    if (!ready || !href || !row || !table) return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(4000)]);
    async function load():Promise<Supplement|undefined> {
      if (!table || !row) return;
      const factsPin=import.meta.env?.VITE_DASHBOARD_FACTS;
      if (factsPin && table.id!=='member_votes' && table.id!=='roll_call_votes') {
        return readDashboardFacts(collection,table,row,factsPin,signal);
      }
      if (listPin && (table.id==='roll_call_votes' || table.id==='member_votes') && typeof row.vote_id==='string') {
        const destination=profileLinks(collection,table)?.field(row,'vote_id');
        if (destination?.kind!=='profile' || destination.id!=='roll_call_votes') return;
        const rolls=collection.tables.find(t=>t.id==='roll_call_votes');
        if (!rolls) return;
        const hit=await readDashboardPage(collection,rolls,undefined,row.vote_id,0,listPin,signal);
        const roll=hit?.rows[0];
        if (roll && roll.vote_id===row.vote_id && (row.vote_date==null || roll.vote_date===row.vote_date)) return {roll};
      }
    }
    load().then(data=>{
      if (!signal.aborted && data) setLoaded({source:row,data});
    }).catch(error=>{
      if (!signal.aborted && error instanceof PublicationChanged) setLoaded({source:row,data:{supplementError:error.message}});
    });
    return ()=>controller.abort();
  },[ready,href,row,table,collection,listPin]);
  return ready && loaded?.source===row ? loaded?.data : undefined;
}
