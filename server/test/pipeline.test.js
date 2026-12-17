import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeTurns, pickLanguage, isHallucination, dropEcho, cosine } from '../src/pipeline.js';

test('mergeTurns joins close turns of same speaker, keeps others apart', () => {
  const out = mergeTurns([{ speaker: 0, start: 0, end: 2 }, { speaker: 0, start: 2.5, end: 4 }, { speaker: 1, start: 4.2, end: 6 }]);
  assert.deepEqual(out.map((t) => [t.speaker, t.start, t.end]), [[0, 0, 4], [1, 4.2, 6]]);
});

test('pickLanguage chooses highest allowed probability, ignores others', () => {
  assert.equal(pickLanguage({ language_probabilities: { pt: 0.6, he: 0.3, en: 0.1 } }, ['he', 'en']), 'he');
  assert.equal(pickLanguage({ detected_language: 'english' }, ['he', 'en']), 'en');
  assert.equal(pickLanguage({ detected_language: 'spanish' }, ['he', 'en']), 'he');
});

test('isHallucination drops quiet "thank you" but keeps real speech', () => {
  assert.equal(isHallucination('תודה רבה', { segments: [{ no_speech_prob: 0.9 }] }), true);
  assert.equal(isHallucination('Thanks, I will send the doc today', {}), false);
});

test('dropEcho removes mic line repeating the system channel', () => {
  const lines = [
    { channel: 'system', start: 0, end: 3, text: 'we need to deploy the new version tomorrow' },
    { channel: 'mic', start: 0.2, end: 3.1, text: 'we need to deploy the new version tomorrow' },
    { channel: 'mic', start: 4, end: 6, text: 'sounds good to me' },
  ];
  assert.deepEqual(dropEcho(lines).map((l) => l.channel + ':' + l.start), ['system:0', 'mic:4']);
});

test('cosine', () => assert.equal(cosine([1, 0], [1, 0]), 1));

test('appFor matches helper processes by bundle prefix', async () => {
  const { appFor } = await import('../src/recorder.js');
  assert.equal(appFor('com.tinyspeck.slackmacgap.helper'), 'Slack');
  assert.equal(appFor('com.google.Chrome.helper.Renderer'), 'Browser');
  assert.equal(appFor('us.zoom.xos'), 'Zoom');
  assert.equal(appFor('com.example.dictation.helper'), null);
  assert.equal(appFor('com.microsoft.teams2x'), null);
});

test('chooseLanguage falls back to speaker language on unsure short turns', async () => {
  const { chooseLanguage, speakerLanguages } = await import('../src/pipeline.js');
  const al = ['he', 'en'];
  assert.equal(chooseLanguage({ language_probabilities: { ja: 0.34, en: 0.16 } }, al, 'he'), 'he');
  assert.equal(chooseLanguage({ language_probabilities: { he: 0.53, en: 0.28 } }, al, 'en'), 'en');
  assert.equal(chooseLanguage({ language_probabilities: { en: 0.64, es: 0.1 } }, al, 'he'), 'he');  // Hebrew with English words
  assert.equal(chooseLanguage({ language_probabilities: { en: 0.93, es: 0.02 } }, al, 'he'), 'en');
  assert.equal(chooseLanguage({ language_probabilities: { he: 0.95 } }, al, 'en'), 'he');
  const usual = speakerLanguages([
    { turn: { speaker: 'S1', start: 0, end: 3 }, res: { language_probabilities: { en: 0.3 } } },
    { turn: { speaker: 'S1', start: 3, end: 30 }, res: { language_probabilities: { he: 0.95, en: 0.03 } } },
  ], al);
  assert.deepEqual(usual, { S1: 'he' });
  // a small cluster of short English-sounding turns falls back to its channel's language
  const mixed = speakerLanguages([
    { turn: { speaker: 'S2', channel: 'system', start: 0, end: 60 }, res: { language_probabilities: { he: 0.9 } } },
    { turn: { speaker: 'S3', channel: 'system', start: 60, end: 62 }, res: { language_probabilities: { en: 0.8 } } },
  ], al);
  assert.deepEqual(mixed, { S2: 'he', S3: 'he' });
});

test('collapseRepeats removes whisper loops', async () => {
  const { collapseRepeats } = await import('../src/pipeline.js');
  assert.equal(collapseRepeats('Okay, back to it. Okay, back to it. Okay, back to it. Done.').trim(), 'Okay, back to it. Done.');
  assert.equal(collapseRepeats('כל השאר מגיעים, כל השאר מגיעים, כל השאר מגיעים, סוף').trim(), 'כל השאר מגיעים, סוף');
  assert.equal(collapseRepeats('no no that is fine'), 'no no that is fine');
});

test('live: cutPoint waits, cuts at a pause, caps at 15s', async () => {
  const { cutPoint } = await import('../src/live.js');
  const r = 1000, tone = (n) => Float32Array.from({ length: n }, (_, i) => 0.1 * Math.sin(i));
  assert.equal(cutPoint(tone(3 * r), r), -1);
  const withPause = new Float32Array(8 * r); withPause.set(tone(5 * r)); withPause.set(tone(2 * r), 6 * r);
  const c = cutPoint(withPause, r); assert.ok(c > 5 * r && c <= 6 * r, String(c));
  assert.ok(cutPoint(tone(30 * r), r) <= 15 * r);
});

test('collapseRepeats handles a phrase said twice', async () => {
  const { collapseRepeats } = await import('../src/pipeline.js');
  assert.equal(collapseRepeats("I'm sorry. I'm sorry. I'm going to the next video. I'm going to the next video. ok").trim(), "I'm sorry. I'm going to the next video. ok");
});

test('isHallucination drops sound tags', async () => {
  const { isHallucination } = await import('../src/pipeline.js');
  for (const t of ['*outro music*', '[applause]', '(laughs)', '♪ ♪']) assert.equal(isHallucination(t, {}), true, t);
});

test('isHallucination drops a lone "you"/"bye"/"thank you" on silence, keeps real sentences', async () => {
  const { isHallucination } = await import('../src/pipeline.js');
  for (const t of ['you', 'You.', 'Bye.', 'bye-bye!', 'Thank you.', 'THANK YOU!']) assert.equal(isHallucination(t, {}), true, t);
  for (const t of ['Thank you for the update on staging', 'Did you see the ticket?', 'Bye for now, talk Thursday']) assert.equal(isHallucination(t, {}), false, t);
});

test('scriptLanguage trusts unambiguous scripts', async () => {
  const { scriptLanguage } = await import('../src/pipeline.js');
  const al = ['he', 'en', 'ru', 'uk'];
  assert.equal(scriptLanguage('נכון.', 'en', al), 'he');
  assert.equal(scriptLanguage('Назад следим', 'he', al), 'ru');
  assert.equal(scriptLanguage('Okay.', 'he', al), 'en');
  assert.equal(scriptLanguage('ה-PR של dev', 'he', al), 'he');
});

test('mergeSpeakers folds matching voices and tiny leftovers', async () => {
  const { mergeSpeakers } = await import('../src/pipeline.js');
  const map = mergeSpeakers({ S1: [1, 0, 0], S2: [0.95, 0.1, 0], S3: [0, 1, 0], S4: [0.2, 0.5, 0.1] }, { S1: 60, S2: 20, S3: 40, S4: 1 });
  assert.deepEqual(map, { S2: 'S1', S4: 'S3' });
});

test('chooseLanguage: short turn needs very high confidence', async () => {
  const { chooseLanguage } = await import('../src/pipeline.js');
  assert.equal(chooseLanguage({ language_probabilities: { ru: 0.7, he: 0.2 } }, ['he', 'en', 'ru'], 'he', 1.2), 'he');
  assert.equal(chooseLanguage({ language_probabilities: { ru: 0.93, he: 0.05 } }, ['he', 'en', 'ru'], 'he', 10), 'ru');
});

test('drops punctuation-only lines and foreign thank-you fillers', () => {
  assert.equal(isHallucination('- -', {}), true);
  assert.equal(isHallucination('--', {}), true);
  assert.equal(isHallucination('Dziękuję.', {}), true);
  assert.equal(isHallucination('Good idea.', {}), false);
});

test('chooseLanguage: short turns keep the speaker language even when detection is confident', async () => {
  const { chooseLanguage } = await import('../src/pipeline.js');
  assert.equal(chooseLanguage({ language_probabilities: { en: 0.97 } }, ['he', 'en'], 'he', 0.8), 'he');
  assert.equal(chooseLanguage({ language_probabilities: { en: 0.97 } }, ['he', 'en'], 'he', 6), 'en');
  assert.equal(chooseLanguage({ language_probabilities: { en: 0.97 } }, ['he', 'en'], null, 0.8), 'en');
});

test('fixWavHeader repairs a WAV left open by a crashed recorder', async () => {
  const fs = await import('node:fs');
  const { fixWavHeader } = await import('../src/pipeline.js');
  const { wavBuffer } = await import('../src/whisper.js');
  const good = wavBuffer(new Float32Array(1600).fill(0.1));
  const bad = Buffer.from(good);
  bad.writeUInt32LE(0xff8, 4);
  const dataAt = bad.indexOf('data');
  bad.writeUInt32LE(0, dataAt + 4);
  const f = `${process.env.TMPDIR || '/tmp'}/om-fixwav-${process.pid}.wav`;
  fs.writeFileSync(f, bad);
  fixWavHeader(f);
  assert.deepEqual(fs.readFileSync(f), good);
  fs.rmSync(f);
});
