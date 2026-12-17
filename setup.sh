#!/bin/bash
# One command install: tools, app, MCP for Claude Code / Codex. The app's setup wizard then downloads
# the speech models, asks for permissions and connects your calendar.
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

[[ "$(uname -m)" == arm64 ]] || { echo "OpenMinutes needs an Apple Silicon Mac."; exit 1; }

if ! xcode-select -p >/dev/null 2>&1; then
  say "Installing Apple's command line tools (a macOS window opens, click Install), then run ./setup.sh again"
  xcode-select --install || true
  exit 1
fi

if ! command -v brew >/dev/null; then
  say "Installing Homebrew (asks for your Mac password)"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
fi
eval "$(/opt/homebrew/bin/brew shellenv)"

need_node() { ! command -v node >/dev/null || [[ $(node -p 'process.versions.node.split(".")[0]') -lt 24 ]]; }
need_node && { say "Installing Node.js"; brew install node; }
command -v whisper-server >/dev/null || { say "Installing the speech engine (whisper.cpp)"; brew install whisper-cpp; }

# summaries need Claude Code or a local model: without Claude, install Ollama (the app downloads the model on first use)
if ! command -v claude >/dev/null && ! command -v ollama >/dev/null; then
  say "Installing Ollama for private, on-device summaries"
  brew install ollama && brew services start ollama
fi

say "Building OpenMinutes"
./build.sh

MCP="$ROOT/server/bin/openminutes-mcp.js"
if command -v claude >/dev/null; then
  claude mcp remove -s user openminutes >/dev/null 2>&1 || true
  claude mcp add -s user openminutes -- "$(command -v node)" --use-system-ca "$MCP" && say "Added the OpenMinutes MCP to Claude Code"
fi
if command -v codex >/dev/null; then
  codex mcp remove openminutes >/dev/null 2>&1 || true
  codex mcp add openminutes -- "$(command -v node)" --use-system-ca "$MCP" && say "Added the OpenMinutes MCP to Codex"
fi

osascript -e 'tell application "System Events" to if not (exists login item "OpenMinutes") then make login item at end with properties {path:"'"$HOME"'/Applications/OpenMinutes.app", hidden:true}' >/dev/null 2>&1 || true
open "$HOME/Applications/OpenMinutes.app"
say "Done. OpenMinutes is open: follow the setup steps in its window."
