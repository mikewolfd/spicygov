"""Build optional dashboard lists from verified local releases. No URLs are read by this tool."""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import tempfile
import time

import duckdb

writer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "profile_index/build.py"))
compact = writer['compact']
SOURCES = {'members':'bioguide_id', 'committees':'system_code','congress_bills':'bill_id',
           'roll_call_votes':'vote_id', 'member_votes':'vote_id,member_key',
           'bill_cosponsors':'bill_id,cosponsor_index','bill_committees':'bill_id,system_code'}
# All uniqueness checks precede expansion, including the two-hop measure title.
def bind(db, sources, paths):
    if set(sources) != SOURCES.keys():
        raise ValueError('Wrong source selection')
    for name, identity in SOURCES.items():
        f = sources[name]
        path = Path(paths[name])
        with path.open('rb') as stream:
            if path.stat().st_size != f['byteSize'] or 'sha256:'+hashlib.file_digest(stream,'sha256').hexdigest()!=f['sha256']:
                raise ValueError('Unexpected input '+name)
        db.read_parquet(path).create_view(name)
        absent = ' OR '.join(f"nullif(trim({col}::varchar),'') IS NULL" for col in identity.split(','))
        total, unique, invalid = db.execute(f"SELECT count(*), count(distinct ({identity})), countif({absent}) FROM {name}").fetchall()[0]
        if total!=f['rows'] or total!=unique or invalid:
            raise ValueError('Invalid keys in '+name)
    if db.execute("""SELECT count(*) FROM member_votes m LEFT JOIN roll_call_votes r USING(vote_id)
                   WHERE r.vote_id IS NULL OR r.vote_date IS DISTINCT FROM m.vote_date OR r.chamber IS DISTINCT FROM m.chamber
                   OR r.roll_number IS DISTINCT FROM m.roll_number""").fetchall()[0][0]:
        raise ValueError('Position does not match a single consistent roll')

def snapshots(db):
    db.execute("""CREATE TEMP TABLE rolls AS
        SELECT r.vote_id, r.bill_id, r.vote_date, r.vote_day, r.chamber, r.roll_number,
          try_strptime(r.vote_date,'%B %d, %Y, %I:%M %p') AS stamp,
          struct_pack(vote_id:=r.vote_id, chamber:=r.chamber, roll_number:=r.roll_number,
            vote_date:=r.vote_date, vote_day:=r.vote_day, question:=r.question, result:=r.result,
            vote_title:=r.vote_title, vote_question_text:=r.vote_question_text, vote_desc:=r.vote_desc,
            bill_id:=r.bill_id, bill_title:=CASE WHEN r.conflict_count=0 THEN b.title END,
            conflict_count:=r.conflict_count, yea:=r.yea,nay:=r.nay,present:=r.present,not_voting:=r.not_voting,
            document_titles:=coalesce(list_filter(list_transform(r.documents, lambda d:
              nullif(concat_ws(' · ',CASE WHEN len(r.documents)>1 AND coalesce(nullif(trim(d.title),''),nullif(trim(d.short_title),'')) IS NOT NULL THEN nullif(trim(d.name),'') END,coalesce(nullif(trim(d.title),''),nullif(trim(d.short_title),''),nullif(trim(d.name),''))), '')),
              lambda s:s IS NOT NULL),[]),
            amendment_titles:=coalesce(list_transform(list_filter(r.amendments, lambda a:
              nullif(trim(a.number),'') IS NOT NULL),lambda a: concat_ws(' · ',trim(a.number),nullif(trim(a.purpose),''))),[])
          ) AS info
        FROM roll_call_votes r LEFT JOIN congress_bills b USING (bill_id)""")
    if db.execute("""SELECT count(*) FROM rolls WHERE
      try_cast(vote_day AS DATE) IS NULL OR coalesce(stamp::date,
      try_strptime(vote_date,'%d-%b-%Y')::date,try_strptime(vote_date,'%B %d, %Y')::date)
      IS DISTINCT FROM vote_day::date OR try_cast(roll_number AS INTEGER) IS NULL""").fetchall()[0][0]:
        raise ValueError('Unexpected vote date, time or roll number')

ORDER = 'r.vote_day::date DESC NULLS LAST, r.stamp DESC NULLS LAST, r.roll_number::int DESC,r.vote_id'
LISTS = {
 'member_votes.bioguide_id':('members','member_votes','m JOIN rolls r USING(vote_id)',
   'struct_pack(bioguide_id:=m.bioguide_id,member_key:=m.member_key,vote_id:=m.vote_id,position:=m.position,vote_date:=m.vote_date,roll:=r.info)',ORDER+',m.member_key'),
 'bill_cosponsors.bioguide_id':('members','bill_cosponsors','m LEFT JOIN congress_bills b USING(bill_id)',
   'struct_pack(bioguide_id:=m.bioguide_id,bill_id:=m.bill_id,cosponsor_index:=m.cosponsor_index,sponsorship_date:=m.sponsorship_date,sponsorship_withdrawn_date:=m.sponsorship_withdrawn_date,bill_title:=b.title)',
   "nullif(m.sponsorship_date,'')::date DESC NULLS LAST,m.bill_id,m.cosponsor_index"),
 'bill_committees.system_code':('committees','bill_committees','m LEFT JOIN congress_bills b USING(bill_id)',
   'struct_pack(system_code:=m.system_code,bill_id:=m.bill_id,chamber:=m.chamber,bill_title:=b.title,introduced_date:=b.introduced_date)',
   "nullif(b.introduced_date,'')::date DESC NULLS LAST,m.bill_id"),
 'roll_call_votes.bill_id':('congress_bills','rolls','r','r.info',ORDER),
 'roll_call_votes.vote_id':('roll_call_votes','rolls','r','r.info',ORDER)
}

def pages(db, name, stats, sample=False):
    parent, child, join, detail, order = LISTS[name]
    key = name.split('.')[1]
    column = join[0]+'.'+key
    # The selected IDs are simple ASCII. Sort by serialized key, including page number.
    condition = ''
    if sample:
        condition = f"WHERE {key} IN ('E000295','G000386','P000197','B001243','119-hr-1','ssfi00','119-senate-1-506','119-senate-1-510')"
    ids = db.execute(f"""SELECT {key},coalesce(n,0) FROM {parent}
      LEFT JOIN (SELECT {key},count(*) n FROM {child} GROUP BY 1) USING({key})
      {condition} ORDER BY to_json(['string:'||{key},'number:0'])::VARCHAR""").fetchall()
    # The last bill may disappear while rolls, referrals and cosponsorships still refer to it.
    # The index writer can represent a verified empty bill directory.
    if not ids and parent!='congress_bills':
        raise ValueError('Missing parent')
    stats.update(parents=len(ids), assigned=sum(n for _,n in ids), pages=sum(max(1,(n+9)//10) for _,n in ids))
    if not sample:
        unassigned, blank = db.execute(f"""SELECT count(*), count(*) FILTER (WHERE nullif(trim({key}),'') IS NULL)
            FROM {child} ANTI JOIN {parent} USING ({key})""").fetchone()
        stats.update(unassigned=unassigned, blank_keys=blank, missing_parents=unassigned-blank)
        # Bill IDs are required child keys here. Missing titles do not unassign these rows.
        if child in ('bill_cosponsors','bill_committees'):
            stats['missing_bills']=db.execute(f"""SELECT count(*) FROM {child}
                ANTI JOIN congress_bills USING (bill_id)""").fetchone()[0]
        if stats['assigned']+stats['unassigned']!=db.execute('SELECT count(*) FROM '+child).fetchall()[0][0]:
            raise ValueError('Unaccounted source rows')
    # End every chunk on a parent boundary. Materialize at most one chunk of repeated titles.
    begin = nrows = supplied = written = 0
    for end, (_,n) in enumerate(ids,1):
        nrows += n
        if nrows<80000 and end-begin<50000 and end<len(ids):
            continue
        db.execute('CREATE OR REPLACE TEMP TABLE chosen AS SELECT unnest(?::VARCHAR[]) AS pid',
                   [[k for k,_ in ids[begin:end]]])
        query = f"""
         WITH numbered AS (
           SELECT {column} AS pid, {detail} AS entry, row_number() OVER
              (PARTITION BY {column} ORDER BY {order})-1 AS seq
           FROM {child} {join} SEMI JOIN chosen ON {column}=chosen.pid
         ), grouped AS (
           SELECT pid, coalesce(seq//10,0) AS page, count(seq) AS qty,
               coalesce(list(entry ORDER BY seq) FILTER(WHERE seq IS NOT NULL),[]) AS entries
           FROM chosen LEFT JOIN numbered USING(pid) GROUP BY 1,2
         )
         SELECT to_json(['string:'||pid,'number:'||page])::VARCHAR AS key,
                json_object('parent',pid,'page',page,'count',sum(qty) OVER(PARTITION BY pid),'rows',entries)::VARCHAR AS payload,
                qty FROM grouped ORDER BY 1"""
        for batch in db.sql(query).to_arrow_reader(4096):
            written += len(batch)
            supplied += sum(batch.column(2).to_pylist())
            yield batch.select([0,1])
        begin, nrows = end, 0
    if supplied!=stats['assigned'] or written!=stats['pages']:
        raise ValueError('Page accounting failed')

def build(config, output, sample=False):
    if duckdb.__version__!='2.0.1':
        raise ValueError('Use DuckDB 2.0.1')
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    if not sample and shutil.disk_usage(output.parent).free < 12*1024**3:
        raise ValueError('Insufficient scratch space for bounded spill and output')
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage=Path(tmp)/'objects'
        stage.mkdir()
        def put(value):
            data=value if isinstance(value,bytes) else compact(value)
            if not isinstance(value,bytes) and len(data)>writer['LIMIT']:
                raise ValueError('Oversized directory')
            sha=writer['digest'](data)
            (stage/(sha+('.parquet' if isinstance(value,bytes) else '.json'))).write_bytes(data)
            return sha
        roots, report = {}, {}
        paths=config['paths']
        stamps={name:Path(p).stat() for name,p in paths.items()}
        with duckdb.connect(config={'memory_limit':'1800MiB','max_temp_directory_size':'8GiB',
                'temp_directory':tmp,'threads':3,'preserve_insertion_order':False}) as db:
            bind(db,config['sources'],paths)
            snapshots(db)
            for name in LISTS:
                start=time.monotonic()
                stats=report[name]=dict(files=0,groups=0)
                roots[name]=writer['write_index'](name,pages(db,name,stats,sample),put,stats)
                stats['seconds']=round(time.monotonic()-start,2)
                print(name,stats,flush=True)
        if any(Path(p).stat()!=stamps[name] for name,p in paths.items()):
            raise ValueError('Source changed during build')
        pin=put(dict(version=1,policy='dashboard-sample' if sample else 'dashboard-lists-1',sources=config['sources'],roots=roots))
        stage.rename(output)
        return dict(sha256=pin,lists=report)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--sample',action='store_true')
    args=parser.parse_args()
    result=build(json.loads(args.config.read_bytes()),args.output,args.sample)
    print(json.dumps(result))
