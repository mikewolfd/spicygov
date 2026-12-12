"""Exercise bounded sampling without network access."""
import hashlib
import io
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

import pyarrow as pa
import pyarrow.parquet as pq

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/profile_batches/sample.py'))
Ranges = module['Ranges']
sample = module['sample']
url = 'https://data.spicygov.ai/generations/family/a/sample.parquet'


class Response(io.BytesIO):
    def __init__(self, code=200, data=b'', **headers):
        super().__init__(data)
        self.status = code
        self.headers = {'ETag':'"v1"', 'Content-Length':'6', **headers}
        self.consumed = False

    def getheader(self, name, default=None):
        return self.headers.get(name, default)

    def read(self, *args):
        self.consumed = True
        return super().read(*args)


class Sampling(unittest.TestCase):
    def setUp(self):
        self.file = dict(url=url, byteSize=6)
        self.conn = self.enterContext(patch('http.client.HTTPSConnection')).return_value

    def test_exact_range_and_total_limit(self):
        body = Response(206,b'cd',**{'Content-Length':'2','Content-Range':'bytes 2-3/6'})
        self.conn.getresponse.side_effect = [Response(), body]
        with Ranges(self.file, [2]) as f:
            f.seek(2)
            self.assertEqual(f.read(2), b'cd')
            self.assertEqual(f.parts, [[2,4,hashlib.sha256(b'cd').hexdigest()]])
            with self.assertRaises(ValueError):
                f.read(1)
        self.assertEqual(self.conn.request.call_count, 2)
        headers = self.conn.request.call_args.kwargs['headers']
        self.assertEqual((headers['Range'],headers['If-Match']), ('bytes=2-3','"v1"'))

    def test_reject_changed_compressed_or_misaddressed_response_before_body(self):
        headers = {'Content-Length':'2','Content-Range':'bytes 0-1/6'}
        for status, overrides in [(200,{}),(412,{}),(206,{'ETag':'"v2"'}),(206,{'Content-Encoding':'gzip'}),
                                  (206,{'Content-Length':'3'}),(206,{'Content-Range':'bytes 1-2/6'})]:
            body = Response(status,b'ab',**(headers | overrides))
            self.conn.getresponse.side_effect = [Response(),body]
            with Ranges(self.file,[10]) as f, self.assertRaises(ValueError):
                f.read(2)
            self.assertFalse(body.consumed)
        self.conn.getresponse.side_effect = [Response(),Response(206,b'a',**headers)]
        with Ranges(self.file,[10]) as f, self.assertRaisesRegex(ValueError, 'Truncated'):
            f.read(2)

    def test_require_selected_origin_version_and_limit(self):
        with self.assertRaises(ValueError):
            Ranges(dict(self.file,url=url.replace('data.', 'other.')),[10])
        self.conn.request.assert_not_called()
        for head in [Response(403), Response(ETag='W/"abc"'), Response(**{'Content-Length':'5'})]:
            self.conn.getresponse.return_value = head
            with self.assertRaises(ValueError):
                Ranges(self.file,[10])
        self.conn.getresponse.return_value = Response()
        with Ranges(self.file,[10],limit=1) as f, self.assertRaises(ValueError):
            f.read(2)

    def test_dictionary_expansion_is_bounded_before_python_conversion(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)/'huge.parquet'
            pq.write_table(pa.table({'id':['x'*300000]*5}),path)
            digest = 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()
            member = dict(url=f'https://data.spicygov.ai/generations/family/{digest[7:]}/huge.parquet',
                          byteSize=path.stat().st_size,rows=5,sha256=digest)
            table = dict(id='huge',family='family',artifactDigest=digest,members=[member],
                         key=[{'name':'id','type':'VARCHAR'}])
            with self.assertRaises(ValueError):
                sample(table,{digest:path},True,[0],0)

    def test_reuse_checks_hash_and_preserves_nulls_and_large_integers(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)/'fixture.parquet'
            pq.write_table(pa.table({'seq':[None,2**55,2,3,4], 'private':['hidden']*5}),path)
            digest = 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()
            member = dict(url=f'https://data.spicygov.ai/generations/family/{digest[7:]}/fixture.parquet',
                          byteSize=path.stat().st_size,rows=5,sha256=digest)
            table = dict(id='fixture',family='family',artifactDigest=digest,members=[member],key=[{'name':'seq','type':'BIGINT'}])
            r = sample(table,{digest:path},True,[0],128)
            self.assertEqual(r['rows'][0]['key'],[None])
            self.assertEqual(r['rows'][1]['key'],[str(2**55)])
            self.assertNotIn('hidden', str(r))
            with self.assertRaises(ValueError):
                sample(dict(table,id='other'),{digest:path},True,[0],0)
            with self.assertRaises(ValueError):
                sample(dict(table,key=[{'name':'seq','type':'VARCHAR'}]),{digest:path},True,[0],0)
            member['rows'] = 6
            with self.assertRaises(ValueError):
                sample(table,{digest:path},True,[0],0)
            path.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                sample(table,{digest:path},True,[0],0)
            with self.assertRaises(ValueError):
                sample(table,{},False,[1],0)
            self.conn.request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
