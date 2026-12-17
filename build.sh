#!/bin/bash
# Builds OpenMinutes.app into ~/Applications. Usage: ./build.sh [--skip-web]
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
APP="${OM_APP:-$HOME/Applications/OpenMinutes.app}"
NODE=$(command -v node)

if [[ "${1:-}" != "--skip-web" ]]; then (cd web && npm install --silent && npm run build); fi
(cd server && npm install --silent)

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
xcrun swiftc -O -swift-version 5 native/om-audio.swift -o "$APP/Contents/MacOS/om-audio" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist
cp "$APP/Contents/MacOS/om-audio" native/om-audio
xcrun swiftc -O -swift-version 5 native/OpenMinutesApp.swift -o "$APP/Contents/MacOS/OpenMinutes"
[[ -f native/AppIcon.icns ]] && cp native/AppIcon.icns "$APP/Contents/Resources/"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>app.openminutes</string>
  <key>CFBundleName</key><string>OpenMinutes</string>
  <key>CFBundleDisplayName</key><string>OpenMinutes</string>
  <key>CFBundleExecutable</key><string>OpenMinutes</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${OM_VERSION:-0.1.0}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>14.4</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSMicrophoneUsageDescription</key><string>OpenMinutes records your side of meetings to transcribe them.</string>
  <key>NSAudioCaptureUsageDescription</key><string>OpenMinutes records the other participants in your meetings to transcribe them.</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>OpenMinutes reads your calendar to name meetings and attendees.</string>
  <key>OMNodePath</key><string>$NODE</string>
  <key>OMServerDir</key><string>$ROOT/server</string>
</dict></plist>
PLIST
# A real signing identity keeps macOS permissions across rebuilds (unsigned builds lose mic/system audio each time).
ID=$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development|Developer ID/{print $2; exit}')
if [ -n "$ID" ]; then
  codesign --force --sign "$ID" "$APP/Contents/MacOS/om-audio" && codesign --force --sign "$ID" "$APP"
fi
echo "Built $APP"
