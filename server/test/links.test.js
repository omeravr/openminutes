import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// links.js opens the database on import: point it at a throwaway one first
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'om-links-'));
process.env.OM_DATA = dir;
process.env.OM_DB = path.join(dir, 't.db');
const { parseLinks, blocksToMd, journalTitle } = await import('../src/links.js');

const txt = (text) => ({ type: 'text', text, styles: {} });
const link = (href, text) => ({ type: 'link', href, content: [txt(text)] });

test('parseLinks finds in-app links, typed [[Name]] and table cells, deduped', () => {
  const blocks = [
    { type: 'paragraph', content: [txt('see '), link('#/page/abc', 'Plan'), txt(' and [[Dana Levi]] or [[Launch plan|the rollout]]')] },
    { type: 'bulletListItem', content: [link('#/person/Dana%20Levi', 'Dana'), link('#/tasks/t1', 'Fix'), link('#/meeting/m1?tab=notes', 'Sync')],
      children: [{ type: 'paragraph', content: [txt('[[dana levi]] again'), link('#/wiki/New%20Idea', 'New Idea')] }] },
    { type: 'table', content: { rows: [{ cells: [[txt('[[Cell Page]]')], { content: [link('#/page/xyz', 'X')] }] }] } },
    { type: 'paragraph', content: [link('https://example.com', 'web'), txt('[[]] [[ ]] not a link')] },
  ];
  assert.deepEqual(parseLinks(blocks), [
    { kind: 'page', id: 'abc' },
    { kind: 'wiki', id: 'Dana Levi' },
    { kind: 'wiki', id: 'Launch plan' },
    { kind: 'person', id: 'Dana Levi' },
    { kind: 'task', id: 't1' },
    { kind: 'meeting', id: 'm1' },
    { kind: 'wiki', id: 'New Idea' },
    { kind: 'wiki', id: 'Cell Page' },
    { kind: 'page', id: 'xyz' },
  ]);
  assert.deepEqual(parseLinks([]), []);
  assert.deepEqual(parseLinks([{ type: 'paragraph', content: [link('#/page/%E0%A4%A', 'bad escape')] }]), [{ kind: 'page', id: '%E0%A4%A' }]);
});

test('blocksToMd writes [[wikilinks]] with aliases and keeps lists', () => {
  const names = { 'page:abc': 'Plan', 'person:dana levi': 'Dana Levi' };
  const md = blocksToMd([
    { type: 'heading', props: { level: 2 }, content: [txt('Next')] },
    { type: 'checkListItem', props: { checked: true }, content: [link('#/page/abc', 'Plan'), txt(' with '), link('#/person/Dana%20Levi', 'Dana')] },
    { type: 'numberedListItem', content: [link('#/wiki/Idea', 'Idea')] },
    { type: 'numberedListItem', content: [link('https://x.io', 'x')] },
  ], (k, id) => names[`${k}:${k === 'person' ? id.toLowerCase() : id}`]);
  assert.equal(md, '## Next\n\n- [x] [[Plan]] with [[Dana Levi|Dana]]\n1. [[Idea]]\n2. [x](https://x.io)');
});

test('journalTitle reads like "Wed 16 Dec 2026"', () => {
  assert.equal(journalTitle('2026-12-16'), 'Wed 16 Dec 2026');
  assert.equal(journalTitle('2027-01-03'), 'Sun 3 Jan 2027');
});

test('appendToJournal turns typed [[Name]] into links and records them', async () => {
  const { appendToJournal, journal } = await import('../src/links.js');
  const r = appendToJournal([{ type: 'paragraph', content: [txt('Ping [[Hadar]] about [[ Gitea ]] [[]]')] }], '2026-12-16');
  assert.equal(r.title, 'Wed 16 Dec 2026');
  const [b] = journal('2026-12-16').content;
  assert.deepEqual(b.content.map((x) => x.type === 'link' ? x.href : x.text), ['Ping ', '#/wiki/Hadar', ' about ', '#/wiki/Gitea', ' [[]]']);
});
