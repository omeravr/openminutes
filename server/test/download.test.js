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

test('model download resumes after the connection drops', async () => {
  const data = Buffer.alloc(200_000, 7);
  let calls = 0;
  const srv = http.createServer((req, res) => {
    calls++;
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start });
    if (calls === 1) { res.write(data.subarray(0, 50_000)); setTimeout(() => res.destroy(), 50); return; }
    res.end(data.subarray(start));
  });
  await new Promise((r) => srv.listen(0, r));
  const dest = path.join(dir, 'm.bin');
  await fetchTo({ id: 't', url: `http://127.0.0.1:${srv.address().port}/m.bin`, size: data.length }, dest);
  srv.close();
  assert.strictEqual(calls, 2);
  assert.ok(fs.readFileSync(dest).equals(data));
});
