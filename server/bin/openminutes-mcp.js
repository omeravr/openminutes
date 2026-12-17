#!/usr/bin/env node
// MCP server for OpenMinutes: lets Claude Code, Codex, Cursor and other agents read and
// update your tasks, meetings, pages and calendar. Talks to the running app's local API.
//   claude mcp add openminutes -- openminutes-mcp
//   codex mcp add openminutes -- openminutes-mcp
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = `http://127.0.0.1:${process.env.OM_PORT || 4321 + Math.max(0, process.getuid() - 501)}/api`;

async function call(path, method = 'GET', body) {
  let r;
  try {
    r = await fetch(BASE + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('OpenMinutes is not running. Open OpenMinutes.app (or run `npm start` in server/).');
  }
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const tool = (fn) => async (args) => { try { return ok(await fn(args)); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; } };

// Markdown -> BlockNote blocks (headings, bullets, numbered, checkboxes, paragraphs)
function mdToBlocks(md) {
  return md.split('\n').filter((l) => l.trim()).map((l) => {
    const text = (t) => [{ type: 'text', text: t, styles: {} }];
    let m;
    if ((m = /^(#{1,3})\s+(.*)/.exec(l))) return { type: 'heading', props: { level: m[1].length }, content: text(m[2]) };
    if ((m = /^\s*[-*]\s+\[( |x)\]\s+(.*)/i.exec(l))) return { type: 'checkListItem', props: { checked: m[1].toLowerCase() === 'x' }, content: text(m[2]) };
    if ((m = /^\s*[-*]\s+(.*)/.exec(l))) return { type: 'bulletListItem', content: text(m[1]) };
    if ((m = /^\s*\d+[.)]\s+(.*)/.exec(l))) return { type: 'numberedListItem', content: text(m[1]) };
    return { type: 'paragraph', content: text(l) };
  });
}
const STATUS = z.enum(['todo', 'doing', 'blocked', 'done']);
const PRIORITY = z.enum(['urgent', 'high', 'medium', 'low']);
const slimMeeting = (m, transcript) => ({
  id: m.id, title: m.title, status: m.status, started_at: m.started_at, ended_at: m.ended_at, app: m.app,
  attendees: m.attendees?.map((a) => a.name || a.email), summary: m.summary,
  ...(transcript ? { transcript: m.transcript.map((l) => `[${Math.floor(l.start / 60)}:${String(Math.floor(l.start % 60)).padStart(2, '0')}] ${m.speakers?.[l.speaker]?.name || l.speaker}: ${l.text}`).join('\n') } : {}),
});

const server = new McpServer({ name: 'openminutes', version: '0.1.0' });

server.registerTool('list_tasks', {
  description: 'List tasks. Filter by status, owner, project or due date. Returns id, title, status, priority, due, owner, project, jira.',
  inputSchema: { status: STATUS.optional(), open_only: z.boolean().optional().describe('exclude done tasks'), owner: z.string().optional(), project: z.string().optional(), due_before: z.string().optional().describe('YYYY-MM-DD') },
}, tool(async (a) => (await call('/tasks')).filter((t) =>
  (!a.status || t.status === a.status) && (!a.open_only || t.status !== 'done') && (!a.owner || t.owner.toLowerCase() === a.owner.toLowerCase()) &&
  (!a.project || t.project.toLowerCase() === a.project.toLowerCase()) && (!a.due_before || (t.due && t.due <= a.due_before)))
  .map(({ id, title, status, priority, due, owner, project, jira, notes, meeting_title }) => ({ id, title, status, priority, due, owner, project, jira, notes: notes || undefined, from_meeting: meeting_title || undefined }))));

server.registerTool('create_task', {
  description: 'Create a task.',
  inputSchema: { title: z.string(), status: STATUS.optional(), priority: PRIORITY.optional(), due: z.string().optional().describe('YYYY-MM-DD'), owner: z.string().optional(), project: z.string().optional(), jira: z.string().optional().describe('ticket key, e.g. ABC-123'), notes: z.string().optional() },
}, tool((a) => call('/tasks', 'POST', a)));

server.registerTool('update_task', {
  description: 'Update fields of a task (e.g. mark done, change due date or owner).',
  inputSchema: { id: z.string(), title: z.string().optional(), status: STATUS.optional(), priority: PRIORITY.optional(), due: z.string().nullable().optional(), owner: z.string().optional(), project: z.string().optional(), jira: z.string().optional(), notes: z.string().optional() },
}, tool(({ id, ...p }) => call(`/tasks/${id}`, 'PATCH', p)));

server.registerTool('delete_task', { description: 'Delete a task.', inputSchema: { id: z.string() } }, tool(({ id }) => call(`/tasks/${id}`, 'DELETE')));

server.registerTool('list_meetings', {
  description: 'List recorded meetings, newest first, with a one-line gist.',
  inputSchema: { limit: z.number().int().optional(), query: z.string().optional().describe('filter by title or gist text') },
}, tool(async ({ limit = 20, query }) => (await call('/meetings')).filter((m) => !query || `${m.title} ${m.gist}`.toLowerCase().includes(query.toLowerCase()))
  .slice(0, limit).map(({ id, title, status, started_at, ended_at, app, gist }) => ({ id, title, status, started_at, ended_at, app, gist }))));

server.registerTool('get_meeting', {
  description: 'Get a meeting: attendees, AI summary (decisions, action items, topics) and optionally the full speaker-labelled transcript.',
  inputSchema: { id: z.string(), include_transcript: z.boolean().optional() },
}, tool(async ({ id, include_transcript }) => slimMeeting(await call(`/meetings/${id}`), include_transcript)));

server.registerTool('meeting_action_items_to_tasks', {
  description: "Create tasks from a meeting's AI action items (all of them, or the given indexes).",
  inputSchema: { id: z.string(), indexes: z.array(z.number().int()).optional(), project: z.string().optional() },
}, tool(async ({ id, indexes, project }) => {
  const m = await call(`/meetings/${id}`);
  const items = (m.summary?.action_items || []).filter((_, i) => !indexes || indexes.includes(i));
  return call(`/meetings/${id}/tasks`, 'POST', { items, project });
}));

server.registerTool('search', {
  description: 'Full-text search across people, pages, journal, meetings (summaries and transcripts) and tasks.',
  inputSchema: { query: z.string() },
}, tool(({ query }) => call(`/search?q=${encodeURIComponent(query)}`)));

server.registerTool('ask', {
  description: 'Ask a natural-language question answered from the workspace (meetings, tasks, pages).',
  inputSchema: { question: z.string() },
}, tool(async ({ question }) => (await call('/ask', 'POST', { question })).answer));

server.registerTool('list_pages', { description: 'List pages (id, parent_id, title).', inputSchema: {} },
  tool(async () => (await call('/pages')).map(({ id, parent_id, title, icon }) => ({ id, parent_id, title, icon }))));

server.registerTool('get_page', { description: 'Read a page as blocks.', inputSchema: { id: z.string() } }, tool(({ id }) => call(`/pages/${id}`)));

server.registerTool('create_page', {
  description: 'Create a page from Markdown (headings, bullets, numbered lists, - [ ] checkboxes, paragraphs).',
  inputSchema: { title: z.string(), markdown: z.string().optional(), parent_id: z.string().optional(), icon: z.string().optional() },
}, tool(({ title, markdown = '', parent_id, icon }) => call('/pages', 'POST', { title, parent_id, icon, content: mdToBlocks(markdown) })));

server.registerTool('append_to_page', {
  description: 'Append Markdown content to the end of a page.',
  inputSchema: { id: z.string(), markdown: z.string() },
}, tool(async ({ id, markdown }) => {
  const p = await call(`/pages/${id}`);
  return call(`/pages/${id}`, 'PATCH', { content: [...p.content, ...mdToBlocks(markdown)] });
}));

server.registerTool('get_backlinks', {
  description: 'What links to a page, meeting, person or task ([[links]] in pages, journal and meeting notes), plus unlinked mentions of its title.',
  inputSchema: { kind: z.enum(['page', 'meeting', 'person', 'task']), id: z.string().describe('page/meeting/task id, or the person name') },
}, tool(({ kind, id }) => call(`/backlinks/${kind}/${encodeURIComponent(id)}`)));

server.registerTool('get_person', {
  description: 'A person (from meeting attendees, named speakers and task owners): their meetings, open tasks, action items not yet tasks, and notes that link to or mention them. Without a name, lists people.',
  inputSchema: { name: z.string().optional() },
}, tool(({ name }) => call(name ? `/persons/${encodeURIComponent(name)}` : '/persons')));

server.registerTool('append_to_journal', {
  description: "Append Markdown to a day's journal page (today by default; created if missing). [[Name]] links to pages, meetings and people.",
  inputSchema: { markdown: z.string(), date: z.string().optional().describe('YYYY-MM-DD, default today') },
}, tool(({ markdown, date }) => call('/journal/append', 'POST', { blocks: mdToBlocks(markdown), date })));

server.registerTool('list_events', {
  description: 'Calendar events (from macOS Calendar / Outlook ICS) for the next N days, with attendees, room and join link.',
  inputSchema: { days: z.number().int().optional() },
}, tool(async ({ days = 7 }) => (await call(`/calendar?from=${new Date().toISOString()}&to=${new Date(Date.now() + days * 86400e3).toISOString()}`))
  .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, location: e.location, join_url: e.join_url, organizer: e.organizer,
    attendees: e.attendees.map((a) => a.name || a.email), meeting_notes_id: e.meeting?.id }))));

server.registerTool('recording', {
  description: 'Start or stop recording the current meeting, or get recording status.',
  inputSchema: { action: z.enum(['start', 'stop', 'status']) },
}, tool(({ action }) => (action === 'status' ? call('/status') : call(`/record/${action}`, 'POST'))));

await server.connect(new StdioServerTransport());
