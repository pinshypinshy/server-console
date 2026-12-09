#!/bin/sh
# 起動用アプリ ServerConsoleLauncher.app を作る（launcher/launcher.c と docs/design.md を参照）。
# 使い方：scripts/build-launcher.sh [出力先のフォルダ]（既定はリポジトリの build/）
# ビルドし直すと署名が変わり、画面収録の許可を求め直される可能性がある。中身を変えないときはビルドし直さない。
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT_DIR=${1:-"$ROOT/build"}
APP="$OUT_DIR/ServerConsoleLauncher.app"
IDENTIFIER=local.server-console.launcher

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"

xcrun clang -std=c11 -O2 -Wall -Wextra -Werror -o "$APP/Contents/MacOS/ServerConsoleLauncher" "$ROOT/launcher/launcher.c"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>$IDENTIFIER</string>
  <key>CFBundleExecutable</key>
  <string>ServerConsoleLauncher</string>
  <key>CFBundleName</key>
  <string>ServerConsoleLauncher</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
PLIST

codesign --force --sign - --identifier "$IDENTIFIER" "$APP"
codesign --verify --strict "$APP"
echo "$APP"
