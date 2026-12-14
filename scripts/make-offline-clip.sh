#!/usr/bin/env bash
#  ▄████  ██▀███   ▒█████   ▒█████  ▄▄▄█████▓
# ██▒ ▀█▒▓██ ▒ ██▒▒██▒  ██▒▒██▒  ██▒▓  ██▒ ▓▒
#▒██░▄▄▄░▓██ ░▄█ ▒▒██░  ██▒▒██░  ██▒▒ ▓██░ ▒░
#░▓█  ██▓▒██▀▀█▄  ▒██   ██░▒██   ██░░ ▓██▓ ░
#░▒▓███▀▒░██▓ ▒██▒░ ████▓▒░░ ████▓▒░  ▒██▒ ░
# ░▒   ▒ ░ ▒▓ ░▒▓░░ ▒░▒░▒░ ░ ▒░▒░▒░   ▒ ░░
#  ░   ░   ░▒ ░ ▒░  ░ ▒ ▒░   ░ ▒ ▒░     ░
#░ ░   ░   ░░   ░ ░ ░ ░ ▒  ░ ░ ░ ▒    ░
#      ░    ░         ░ ░      ░ ░
# Script: make-offline-clip.sh
# Purpose: Generate the looping test-card clip the Android app plays on its Offline Screen
# Dependencies: ffmpeg, python3 (with Pillow)
# Author: groot
# Modified: 2026-12-13

set -euo pipefail

# ─────────────────────────────────────────────────────────────────────────────
# Configuration
# ─────────────────────────────────────────────────────────────────────────────

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/android/app/src/main/res/raw/offline_clip.mp4"
FONT="$ROOT/android/app/src/main/res/font/vt323_regular.ttf"
SECONDS_PER_CARD=20
TONE_SECONDS=3
DRY_RUN=0

# ─────────────────────────────────────────────────────────────────────────────
# Functions
# ─────────────────────────────────────────────────────────────────────────────

usage() {
    cat <<EOF
Usage: $(basename "${BASH_SOURCE[0]}") [-n] [-o FILE] [-h]

Draws a monoscope-style test card with the GROOT mark, then SMPTE colour bars, each for
${SECONDS_PER_CARD} seconds, with a 1 kHz tone over the first ${TONE_SECONDS} seconds of each.
Everything is generated here; nothing is downloaded.

  -o FILE  write the clip to FILE (default: the app's res/raw/offline_clip.mp4)
  -n       dry run: say what would be written and stop
  -h       show this help
EOF
}

require() {
    command -v "$1" >/dev/null 2>&1 || { echo "missing dependency: $1" >&2; exit 1; }
}

draw_test_card() {
    python3 - "$1" "$FONT" <<'PY'
import math
import sys
from PIL import Image, ImageDraw, ImageFont

out, font_path = sys.argv[1], sys.argv[2]
W, H = 1280, 720
BG, INK, GREY = (16, 18, 20), (232, 232, 232), (110, 116, 122)
BLUE, CYAN = (94, 161, 255), (94, 241, 255)
img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)
cx, cy = W // 2, H // 2

for x in range(0, W + 1, 80):
    d.line([(x, 0), (x, H)], fill=(40, 44, 50), width=1)
for y in range(0, H + 1, 80):
    d.line([(0, y), (W, y)], fill=(40, 44, 50), width=1)

for corner_x, corner_y in ((150, 130), (W - 150, 130), (150, H - 130), (W - 150, H - 130)):
    for r in (90, 60, 30):
        d.ellipse([corner_x - r, corner_y - r, corner_x + r, corner_y + r], outline=GREY, width=2)
    d.line([(corner_x - 100, corner_y), (corner_x + 100, corner_y)], fill=GREY, width=1)
    d.line([(corner_x, corner_y - 100), (corner_x, corner_y + 100)], fill=GREY, width=1)

for r in (300, 250):
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=INK, width=3)
for i in range(48):
    a = math.radians(i * 7.5)
    r0 = 250 if i % 2 == 0 else 268
    d.line([(cx + r0 * math.cos(a), cy + r0 * math.sin(a)), (cx + 300 * math.cos(a), cy + 300 * math.sin(a))],
           fill=INK, width=2)
for i in range(24):
    a0 = i * 15
    if i % 2 == 0:
        d.pieslice([cx - 240, cy - 240, cx + 240, cy + 240], a0, a0 + 15, fill=(52, 58, 66))
d.ellipse([cx - 150, cy - 150, cx + 150, cy + 150], fill=BG, outline=INK, width=3)

steps = 10
for i in range(steps):
    v = int(255 * i / (steps - 1))
    d.rectangle([cx - 400 + i * 80, H - 70, cx - 400 + (i + 1) * 80, H - 34], fill=(v, v, v))
d.rectangle([cx - 400, H - 70, cx + 400, H - 34], outline=GREY, width=1)

title = ImageFont.truetype(font_path, 96)
small = ImageFont.truetype(font_path, 34)
text = "GROOT"
w = d.textlength(text, font=title)
d.text((cx - w / 2 + 3, cy - 64 + 3), text, font=title, fill=(20, 40, 70))
d.text((cx - w / 2, cy - 64), text, font=title, fill=BLUE)
sub = "STATICGROOT TELEVISION"
w = d.textlength(sub, font=small)
d.text((cx - w / 2, cy + 34), sub, font=small, fill=CYAN)
img.save(out)
PY
}

# ─────────────────────────────────────────────────────────────────────────────
# Main
# ─────────────────────────────────────────────────────────────────────────────

while getopts "no:h" opt; do
    case "$opt" in
        n) DRY_RUN=1 ;;
        o) OUT="$OPTARG" ;;
        h) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
done

require ffmpeg
require python3

total=$((SECONDS_PER_CARD * 2))
if ((DRY_RUN)); then
    echo "would write a ${total}s clip to $OUT"
    exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
draw_test_card "$work/card.png"

mkdir -p "$(dirname "$OUT")"
ffmpeg -hide_banner -loglevel error -y \
    -loop 1 -framerate 15 -t "$SECONDS_PER_CARD" -i "$work/card.png" \
    -f lavfi -t "$SECONDS_PER_CARD" -i "smptehdbars=size=1280x720:rate=15" \
    -f lavfi -t "$total" -i "sine=frequency=1000:sample_rate=44100" \
    -filter_complex "[0:v]format=yuv420p,setsar=1[a];[1:v]format=yuv420p,setsar=1[b];[a][b]concat=n=2:v=1:a=0[v];\
[2:a]volume='if(lt(mod(t,${SECONDS_PER_CARD}),${TONE_SECONDS}),0.12,0)':eval=frame[au]" \
    -map "[v]" -map "[au]" \
    -c:v libx264 -profile:v main -preset veryslow -crf 30 -g 150 -pix_fmt yuv420p \
    -c:a aac -b:a 32k -ac 1 -movflags +faststart -t "$total" "$OUT"

echo "wrote $OUT ($(stat -c %s "$OUT") bytes, ${total}s)"
