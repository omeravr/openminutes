import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const DATA_DIR = process.env.OM_DATA || path.join(os.homedir(), 'Library/Application Support/Minuty');
// renamed from OpenMinutes: move the old data folder once, before anything opens the database
const OLD_DATA = path.join(os.homedir(), 'Library/Application Support/OpenMinutes');
if (!process.env.OM_DATA && !fs.existsSync(DATA_DIR) && fs.existsSync(OLD_DATA)) fs.renameSync(OLD_DATA, DATA_DIR);
export const MODELS_DIR = process.env.OM_MODELS || path.join(os.homedir(), '.cache/openminutes/models');
export const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');
export const DB_PATH = path.join(DATA_DIR, 'openminutes.db');
export const OM_AUDIO = process.env.OM_AUDIO || path.join(ROOT, 'native/om-audio');
export const WEB_DIST = path.join(ROOT, 'web/dist');
// one port per Mac user, so two logged-in users never reach each other's data (first user keeps 4321)
export const PORT = Number(process.env.OM_PORT || 4321 + Math.max(0, process.getuid() - 501));

export const MODELS = {
  turbo: path.join(MODELS_DIR, 'ggml-large-v3-turbo.bin'),
  hebrew: path.join(MODELS_DIR, 'ggml-ivrit-turbo.bin'),
  hebrewLarge: path.join(MODELS_DIR, 'ggml-ivrit-large-v3.bin'),
  segmentation: path.join(MODELS_DIR, 'sherpa-onnx-pyannote-segmentation-3-0/model.onnx'),
  embedding: path.join(MODELS_DIR, '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'),
  vad: path.join(MODELS_DIR, 'silero_vad.onnx'),
};

export const WHISPER_PORTS = { turbo: 18801, hebrew: 18802, hebrewLarge: 18803 };

// bundle id -> friendly name; apps whose mic use means "you are in a call"
export const MEETING_APPS = {
  'us.zoom.xos': 'Zoom',
  'com.microsoft.teams2': 'Teams',
  'com.microsoft.teams': 'Teams',
  'com.tinyspeck.slackmacgap': 'Slack',
  'com.apple.FaceTime': 'FaceTime',
  'com.cisco.webexmeetingsapp': 'Webex',
  'com.google.Chrome': 'Browser',
  'com.microsoft.edgemac': 'Browser',
  'com.apple.Safari': 'Browser',
  'company.thebrowser.Browser': 'Browser',
  'org.mozilla.firefox': 'Browser',
};

export const DEFAULT_SETTINGS = {
  aiProvider: 'auto',            // 'claude' | 'local' | 'auto' (Claude if installed, else local Ollama)
  localModel: os.totalmem() >= 30e9 ? 'qwen3-coder:30b' : 'qwen3:8b',  // MoE ~3B active on 32GB+ Macs, small dense model below
  setupDone: false,              // welcome wizard finished
  systemAudioOk: false,
  languages: ['he', 'en', 'ru', 'uk'],        // allowed spoken languages; detection is restricted to these
  hebrewFast: false,             // false: ivrit large-v3 (accurate), true: ivrit turbo
  hebrewModel: true,              // route Hebrew speech to the ivrit.ai fine-tuned model
  mcpRoot: '',                   // app path the MCP entry was last registered for
  vocabulary: '',                // comma-separated names and terms the transcriber and summary should spell right
  summaryLanguage: 'en',          // 'en' | 'he' | 'auto'
  aiModel: 'sonnet',
  backupDir: '',                 // folder for daily database backups ('' = off)
  lastBackupAt: '',
  lastDriveBackupAt: '',
  autoRecord: 'ask',              // 'ask' | 'always' | 'off'
  autoStop: true,
  icsUrl: '',
  hiddenCalendars: [],            // 'account/calendar' keys of macOS calendars to skip
  outlookViaClaude: false,      // read Outlook through Claude's Microsoft 365 connector
  myName: '',
  jiraUrl: '',
};
