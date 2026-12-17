// Runs the transcription pipeline in its own process: diarization and VAD are synchronous native calls
// that would otherwise freeze the API (and the live transcript) for minutes.
import { processMeeting } from './pipeline.js';
import { stopServers } from './whisper.js';

process.on('message', async ({ dir, settings }) => {
  let msg;
  try { msg = { result: await processMeeting(dir, settings, (p, label) => process.send({ progress: [p, label] })) }; }
  catch (e) { msg = { error: String(e.message || e) }; }
  stopServers();
  process.send(msg, () => process.exit(0));
});
