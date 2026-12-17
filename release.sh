#!/bin/bash
# Builds a self-contained OpenMinutes.app (node, whisper.cpp, server, UI inside) and dist/OpenMinutes.dmg.
# Needs: Xcode command line tools, cmake (brew install cmake). Usage: ./release.sh
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
NODE_V=v26.14.0
WHISPER_V=v1.9.6
WORK="$ROOT/dist/work"
APP="$ROOT/dist/OpenMinutes.app"
mkdir -p "$WORK"

# official node runtime, checksum verified
if [ ! -x "$WORK/node-$NODE_V-darwin-arm64/bin/node" ]; then
  (cd "$WORK" && curl -fsSLO "https://nodejs.org/dist/$NODE_V/node-$NODE_V-darwin-arm64.tar.gz" \
    && curl -fsSL "https://nodejs.org/dist/$NODE_V/SHASUMS256.txt" | grep " node-$NODE_V-darwin-arm64.tar.gz" | shasum -a 256 -c \
    && tar xzf "node-$NODE_V-darwin-arm64.tar.gz")
fi

# static whisper-server with the Metal shaders embedded: no Homebrew libraries needed at runtime
if [ ! -x "$WORK/whisper.cpp/build/bin/whisper-server" ]; then
  rm -rf "$WORK/whisper.cpp"
  git clone -q --depth 1 --branch "$WHISPER_V" https://github.com/ggml-org/whisper.cpp "$WORK/whisper.cpp"
  (cd "$WORK/whisper.cpp" && cmake -B build -DBUILD_SHARED_LIBS=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON \
    -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release >/dev/null && cmake --build build -j --target whisper-server)
fi

rm -rf "$APP"
OM_APP="$APP" ./build.sh
/usr/libexec/PlistBuddy -c "Delete :OMNodePath" -c "Delete :OMServerDir" "$APP/Contents/Info.plist"

R="$APP/Contents/Resources"
mkdir -p "$R/bin" "$R/app/server" "$R/app/web"
cp "$WORK/node-$NODE_V-darwin-arm64/bin/node" "$WORK/whisper.cpp/build/bin/whisper-server" "$R/bin/"
cp -R server/src server/bin server/package.json server/package-lock.json "$R/app/server/"
(cd "$R/app/server" && "$R/bin/node" "$WORK/node-$NODE_V-darwin-arm64/lib/node_modules/npm/bin/npm-cli.js" ci --omit=dev --silent)
cp -R web/dist "$R/app/web/"
echo "${OM_VERSION:-0.1.0}" > "$R/app/VERSION"  # in-app updates compare against this
# Google sign-in client for Drive backups: CI passes it as secrets, local builds use google-client.json
if [ -n "${OM_GOOGLE_CLIENT_ID:-}" ]; then
  printf '{"client_id":"%s","client_secret":"%s"}' "$OM_GOOGLE_CLIENT_ID" "$OM_GOOGLE_CLIENT_SECRET" > "$R/app/google-client.json"
elif [ -f google-client.json ]; then cp google-client.json "$R/app/"; fi

# sign everything inside out, with the first signing identity found (ad hoc if none)
ID=$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application|Apple Development/{print $2; exit}')
ID=${ID:--}
find "$R" -type f \( -name '*.node' -o -name '*.dylib' \) -exec codesign --force --sign "$ID" {} \;
codesign --force --sign "$ID" "$R/bin/node" "$R/bin/whisper-server" "$APP/Contents/MacOS/om-audio"
codesign --force --sign "$ID" "$APP"

rm -f dist/OpenMinutes.dmg
STAGE="$WORK/dmg"; rm -rf "$STAGE"; mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/" && ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname OpenMinutes -srcfolder "$STAGE" -ov -format UDZO dist/OpenMinutes.dmg
echo "Built dist/OpenMinutes.dmg ($(du -h dist/OpenMinutes.dmg | cut -f1))"
