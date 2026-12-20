# OpenMinutes

Local-first meeting notes, tasks and pages for macOS. A workspace with an AI meeting recorder that runs on your Mac.

- Records mic + system audio (Zoom, Teams, Slack huddles, Meet in the browser), no bot joins the call
- Detects calls by which app uses the mic, asks to record, stops by itself when the call ends
- Local transcription with whisper.cpp (large-v3-turbo) plus ivrit.ai's Hebrew large-v3 fine-tune; language picked per turn with a per-speaker fallback, so mixed Hebrew/English meetings work
- Speaker diarization and voice profiles: name a speaker once, recognised in later meetings
- AI summary, decisions, action items, one click to tasks: Claude (your `claude` CLI login) or fully local with Ollama
- Tasks: board, table, by-due, quick add (`Fix login @dana #web !high tomorrow ABC-123`)
- Pages with a block editor, full text search (Cmd+K), Ask AI over everything (Cmd+J)
- Calendar: macOS Calendar (EventKit), any ICS URL, or Outlook through Claude's Microsoft 365 connector
- MCP server so Claude Code, Codex and other agents can read and write tasks, meetings and pages

Audio, transcripts and data never leave the machine. With AI set to Local, nothing does.

```
 Zoom/Teams/Slack/Meet         OpenMinutes.app (menu bar + window)
        |                                  |
   mic + system audio            Node server :4321  <---- MCP (Claude Code, Codex)
        v                                  |
   om-audio (Swift) --> WAVs --> live transcript (whisper turbo, every pause)
                                           |
                       call ends --> VAD + speakers (sherpa-onnx)
                                 --> whisper per turn, language per speaker
                                     (Hebrew: ivrit.ai large-v3)
                                 --> summary + action items
                                     (Claude, or Ollama locally)
                                           v
                       SQLite + full text search: meetings, tasks, pages
                       Calendar: macOS Calendar, ICS, Outlook via Claude
```

## Install

Apple Silicon Mac, macOS 14.4+.

1. Download `OpenMinutes-vX.Y.Z.dmg` from the [latest release](https://github.com/omeravr/openminutes/releases/latest), open it and drag OpenMinutes to Applications.
2. Open it. The first time, macOS may block it: System Settings > Privacy & Security > "Open Anyway".
3. Follow the setup: speech models download (~6GB), allow microphone, system audio and calendar, connect your Google or Outlook calendar (macOS Internet Accounts), pick AI (Claude or local with Ollama), connect Claude Code / Codex, choose a backup folder.

Updates: when a new release is out, the sidebar shows "Update to X.Y.Z" (also Settings > Updates). One click downloads it, replaces the app and reopens it.

Everything (Node, whisper.cpp, server, UI) is inside the app. Moving to a new Mac: point setup at your backup folder and restore.

### From source

```bash
./setup.sh      # dev install: Homebrew deps, builds ~/Applications/OpenMinutes.app from this checkout
./build.sh      # rebuild after changes (--skip-web for native/server only)
./release.sh    # self-contained dist/OpenMinutes.app + dist/OpenMinutes.dmg
```

## Use

- Join a call. OpenMinutes asks "Record?". Or click the menu bar waveform, or Record in the sidebar. Menu bar has "Open at Login".
- When the call ends it stops, transcribes, summarises. Open the meeting to rename speakers and push action items to Tasks.
- Drop any audio file on Meetings to transcribe it.
- Settings: languages, Hebrew model, summary language, auto record (ask/always/never), calendar sources, your name, Jira URL.

## MCP (Claude Code, Codex, Cursor...)

The app must be running (API on `localhost:4321`).

```bash
# Claude Code, app installed from the DMG
claude mcp add -s user openminutes -- /Applications/OpenMinutes.app/Contents/Resources/bin/node /Applications/OpenMinutes.app/Contents/Resources/app/server/bin/openminutes-mcp.js

# Claude Code, from a clone
claude mcp add -s user openminutes -- node ~/projects/openminutes/server/bin/openminutes-mcp.js

# Codex
codex mcp add openminutes -- node ~/projects/openminutes/server/bin/openminutes-mcp.js
```

Tools: `list_tasks`, `create_task`, `update_task`, `delete_task`, `list_meetings`, `get_meeting`, `meeting_action_items_to_tasks`, `search`, `ask`, `list_pages`, `get_page`, `create_page`, `append_to_page`, `list_events`, `recording`.

Try: "what did we decide in yesterday's SphereOS sync?", "turn my last meeting's action items into tasks", "what's on my plate this week?".

## Layout

```
native/   om-audio (Swift: Core Audio process tap, mic, call detection, EventKit) + OpenMinutes.app shell
server/   Node 24+ (node:sqlite + FTS5): API, recorder, pipeline (VAD, diarization, whisper), AI, calendar, MCP
web/      React + BlockNote UI
```

Data: `~/Library/Application Support/OpenMinutes`. Models: `~/.cache/openminutes/models`. Log: `~/Library/Logs/OpenMinutes/server.log`.

## License

MIT

## Releasing

Push a version tag and GitHub Actions builds the DMG and publishes the release:

```
git tag v1.0.0 && git push origin v1.0.0
```
