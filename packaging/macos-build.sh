#!/bin/bash
set -euo pipefail

binary="$1"
version="$2"
target="$3"
architecture="${target#macos-}"
payload="build/macos-${architecture}"
scripts="build/macos-scripts"
package_name="ShadowLinguaCompanion-${target}.pkg"

mkdir -p "$payload/Applications/ShadowLingua" "$payload/Library/LaunchAgents" release
mkdir -p "$scripts"
cp packaging/macos-postinstall "$scripts/postinstall"
chmod 755 "$scripts/postinstall"
cp "$binary" "$payload/Applications/ShadowLingua/ShadowLinguaCompanion"
chmod 755 "$payload/Applications/ShadowLingua/ShadowLinguaCompanion"
cat > "$payload/Library/LaunchAgents/com.shadowlingua.caption-companion.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.shadowlingua.caption-companion</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/ShadowLingua/ShadowLinguaCompanion</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
PLIST
pkgbuild \
  --root "$payload" \
  --identifier com.shadowlingua.caption-companion \
  --version "${version#v}" \
  --install-location / \
  --scripts "$scripts" \
  "release/$package_name"
