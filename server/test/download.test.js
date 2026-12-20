import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'om-dl-'));
process.env.OM_MODELS = dir;
process.env.OM_DATA = dir;
const { fetchTo } = await import('../src/setup.js');

// serves data with byte ranges; the first GET drops after 50KB
async function server(data) {
  const s = { gets: 0 };
  s.srv = http.createServer((req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'accept-ranges': 'bytes', 'content-length': data.length }); return res.end(); }
    s.gets++;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const from = Number(m?.[1] || 0), to = m?.[2] ? Number(m[2]) : data.length - 1;
    res.writeHead(m ? 206 : 200, { 'content-length': to - from + 1 });
    if (s.gets === 1) { res.write(data.subarray(from, from + 50_000)); setTimeout(() => res.destroy(), 50); return; }
    res.end(data.subarray(from, to + 1));
  });
  await new Promise((r) => s.srv.listen(0, r));
  s.url = `http://127.0.0.1:${s.srv.address().port}/m.bin`;
  return s;
}

const data = Buffer.from(Array.from({ length: 400_000 }, (_, i) => i % 251));

test('single download resumes after the connection drops', async () => {
  const s = await server(data);
  const dest = path.join(dir, 'a.bin');
  await fetchTo({ id: 'a', url: s.url, size: data.length }, dest, 1);
  s.srv.close();
  assert.strictEqual(s.gets, 2);
  assert.ok(fs.readFileSync(dest).equals(data));
});

test('parallel ranges reassemble the exact file, one part retried', async () => {
  const s = await server(data);
  const dest = path.join(dir, 'b.bin');
  await fetchTo({ id: 'b', url: s.url.replace('m.bin', 'n.bin'), size: data.length }, dest, 4);
  s.srv.close();
  assert.strictEqual(s.gets, 5);
  assert.ok(fs.readFileSync(dest).equals(data));
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.part')), []);
});
