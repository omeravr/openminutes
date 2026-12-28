// AI via Claude Code headless mode: no API keys, uses the local `claude` login.
import { spawn, execFile } from 'node:child_process';

export function claude(prompt, input = '', { model = 'sonnet', timeoutMs = 300000 } = {}) {
  return new Promise((resolve, reject) => {
    // Lean mode: no CLAUDE.md, MCP, plugins or tools. ~500 tokens of overhead instead of ~110k.
    const p = spawn('claude', ['-p', 'Follow the system instructions for the input on stdin.', '--system-prompt', prompt,
      '--model', model, '--output-format', 'json', '--max-turns', '1', '--tools', '', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--disable-slash-commands', '--setting-sources', '']);
    let out = '', err = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('AI timed out')); }, timeoutMs);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      clearTimeout(t);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(j.result || 'AI error'));
        resolve(j.result);
      } catch { reject(new Error(`AI failed (${code}): ${(err || out).slice(0, 300)}`)); }
    });
    p.stdin.end(input);
  });
}

const OLLAMA = process.env.OM_OLLAMA || 'http://127.0.0.1:11434';

async function startOllama() {
  const bin = await new Promise((res) => execFile('/bin/zsh', ['-lc', 'command -v ollama'], (e, out) => res(e ? null : out.trim())));
  if (!bin) return false;
  spawn(bin, ['serve'], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((ok) => setTimeout(ok, 500));
    if (await fetch(OLLAMA).then((x) => x.ok, () => false)) return true;
  }
  return false;
}

// Fully local alternative: any Ollama model, nothing leaves the Mac.
export async function local(prompt, input = '', opts = {}) {
  const { model, json = false, timeoutMs = 600000 } = opts;
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model, stream: false, think: false, keep_alive: '10m', ...(json ? { format: 'json' } : {}),
      options: { num_ctx: 32768, temperature: 0.2 },
      messages: [{ role: 'system', content: prompt }, { role: 'user', content: input }],
    }),
  }).catch(async (e) => {
    // Ollama installed but not running: start it once and retry
    if (!opts.started && (await startOllama())) return local(prompt, input, { ...opts, started: true });
    throw new Error(`Local AI (Ollama) not reachable: ${e.message}`);
  });
  if (!(r instanceof Response)) return r;
  // First use: download the model once, then retry.
  if (r.status === 404 && !opts.pulled) {
    const pull = await fetch(`${OLLAMA}/api/pull`, { method: 'POST', body: JSON.stringify({ model, stream: false }) });
    if (!pull.ok) throw new Error(`Could not download local model ${model}: ${(await pull.text()).slice(0, 200)}`);
    return local(prompt, input, { ...opts, model, json, timeoutMs, pulled: true });
  }
  if (!r.ok) throw new Error(`Local AI error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).message?.content || '';
}

let claudeOk;
const hasClaude = () => (claudeOk ??= new Promise((res) => spawn('/bin/zsh', ['-lc', 'command -v claude']).on('close', (c) => res(c === 0))));

// settings.aiProvider: 'claude' | 'local' | 'auto' (Claude when installed, otherwise local)
export async function ai(prompt, input, settings, opts = {}) {
  const useLocal = settings.aiProvider === 'local' || (settings.aiProvider !== 'claude' && !(await hasClaude()));
  if (useLocal) return local(prompt, input, { model: settings.localModel, ...opts });
  try { return await claude(prompt, input, { model: settings.aiModel }); } catch (e) {
    if (settings.aiProvider === 'claude') throw e;
    // Auto: Claude down or out of credit, so fall back to the local model
    console.log('Claude failed, using local AI:', String(e.message).slice(0, 150));
    return local(prompt, input, { model: settings.localModel, ...opts }).catch((l) => { throw new Error(`${e.message} Local AI also failed: ${l.message}`); });
  }
}

export function extractJson(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
  return JSON.parse(m ? m[1] : text);
}

export async function summarize(meeting, transcriptText, settings) {
  const lang = { en: 'English', he: 'Hebrew', auto: 'the main language of the meeting' }[settings.summaryLanguage] || 'English';
  const attendees = meeting.attendees.map((a) => a.name || a.email).filter(Boolean).join(', ');
  const prompt = `You are a meeting-notes assistant. The meeting transcript is on stdin (lines are "[Ns] Speaker: text", N = seconds from start; "Me"/${settings.myName || 'Me'} is the user).
Unnamed speakers appear as "Speaker N". Work out their real names when the conversation makes it clear (someone addresses them by name, they introduce themselves, or they are the only other attendee) and return them in "speaker_names". For an owner use the real name; if the owner is a speaker whose name you don't know, use their "Speaker N" label; leave owner empty only when nobody took the item. Action items the user (Me/${settings.myName || 'Me'}) takes get owner "${settings.myName || 'Me'}".
Meeting: "${meeting.title}". Attendees: ${attendees || 'unknown'}.${meeting.callContext ? `
Text read from the call app's windows during the call (noisy UI text: a huddle/call bar or call window title usually lists the participants; sidebar lists of channels, DMs and people are NOT participants):
${meeting.callContext}
Use it to fill "speaker_names" when a participant clearly matches a speaker (e.g. a 1:1 call with one other participant).` : ''}
The transcript is machine-generated and may contain Hebrew and English; fix obvious mis-hearings using context.${settings.vocabulary?.trim() ? `
Known names and terms (use this exact spelling; a word that sounds like one of these is almost certainly it): ${settings.vocabulary.trim()}` : ''}
Write everything in ${lang}. Keep product, system and ticket names in their original form.
Return ONLY a JSON object, no prose:
{"title": "specific title from the content, at most 6 words", "matches_event": true or false (does the conversation plausibly belong to the meeting named above?), "summary": "3-6 sentence overview", "speaker_names": {"Speaker N": "name"} (only names you are confident about, else {}),
 "decisions": ["..."],
 "action_items": [{"task": "imperative, specific", "owner": "name or empty", "due": "YYYY-MM-DD or empty", "at": N}],
 "topics": [{"title": "...", "points": [{"text": "...", "at": N}]}],
 "open_questions": ["..."]}
Today is ${new Date().toISOString().slice(0, 10)}. Only include action items someone actually committed to or was asked to do.
"at" is the N of the transcript line the item or point comes from.`;
  return extractJson(await ai(prompt, transcriptText, settings, { json: true }));
}

export async function ask(question, context, settings) {
  const prompt = `Answer the user's question using only the workspace context on stdin (meeting notes, transcripts, tasks, pages).
Be concise. Plain text only, no markdown. Cite the meeting or page title in brackets like [Weekly sync] when you use it.
Talk about the user's meetings, tasks and pages, never about "context" or how you were given the information. If the answer isn't there, say you couldn't find it.
Question: ${question}`;
  return ai(prompt, context, settings);
}
