#!/bin/bash
set -euo pipefail

binary="$1"
version="$2"
package_root="build/linux-package"
package_name="ShadowLinguaCompanion-linux-x64.deb"

mkdir -p \
  "$package_root/DEBIAN" \
  "$package_root/usr/bin" \
  "$package_root/etc/xdg/autostart" \
  release
install -m 755 "$binary" "$package_root/usr/bin/shadowlingua-companion"
cat > "$package_root/DEBIAN/control" <<CONTROL
Package: shadowlingua-companion
Version: ${version#v}
Section: utils
Priority: optional
Architecture: amd64
Maintainer: ShadowLingua
Description: Local caption service for ShadowLingua
CONTROL
cat > "$package_root/etc/xdg/autostart/shadowlingua-companion.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=ShadowLingua Caption Companion
Comment=Local caption processing for ShadowLingua
Exec=/usr/bin/shadowlingua-companion
Terminal=false
NoDisplay=true
DESKTOP
dpkg-deb --build "$package_root" "release/$package_name"
