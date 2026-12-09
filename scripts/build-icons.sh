#!/bin/sh
# assets/icon.svg から、ホーム画面のアイコン（PNG）を作って src/web/public/ に置く。
# macOS の qlmanage で SVG を描く。アイコンを変えたときだけ実行し、できた PNG はコミットする。
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
for size in 180 192 512; do
  qlmanage -t -s "$size" -o "$TMP" "$ROOT/assets/icon.svg" >/dev/null
  mv "$TMP/icon.svg.png" "$TMP/icon-$size.png"
done
cp "$TMP/icon-180.png" "$ROOT/src/web/public/apple-touch-icon.png"
cp "$TMP/icon-192.png" "$ROOT/src/web/public/icon-192.png"
cp "$TMP/icon-512.png" "$ROOT/src/web/public/icon-512.png"
