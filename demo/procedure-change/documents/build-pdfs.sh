#!/usr/bin/env bash
# Renders documents/src/*.html to documents/*.pdf with headless Chrome (text-based PDFs, so unpdf extracts them).
set -euo pipefail
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for html in src/*.html; do
  name="$(basename "$html" .html)"
  "$chrome" --headless --disable-gpu --no-pdf-header-footer \
    --print-to-pdf="$PWD/$name.pdf" "file://$PWD/$html" 2>/dev/null
  echo "$name.pdf"
done
