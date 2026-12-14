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
SECONDS_PER_CARD=300
TONE_SECONDS=3
FRAME_RATE=10
DRY_RUN=0

# ─────────────────────────────────────────────────────────────────────────────
# Functions
# ─────────────────────────────────────────────────────────────────────────────

usage() {
    cat <<EOF
Usage: $(basename "${BASH_SOURCE[0]}") [-n] [-o FILE] [-h]

Draws two test cards, a monoscope-style card and colour bars, and holds each for
${SECONDS_PER_CARD} seconds, with a 1 kHz tone over the first ${TONE_SECONDS} seconds of each.
Everything is generated here; nothing is downloaded.

Both cards carry the same furniture in the same place: the GROOT ident disc with an empty
clock window, an empty caption plate under it, and a clear strip along the bottom. The app
draws the time and its status into those blanks (OfflineActivity.kt), so the positions in
draw_cards and in that file must match.

  -o FILE  write the clip to FILE (default: the app's res/raw/offline_clip.mp4)
  -n       dry run: say what would be written and stop
  -h       show this help
EOF
}

require() {
    command -v "$1" >/dev/null 2>&1 || { echo "missing dependency: $1" >&2; exit 1; }
}

draw_cards() {
    python3 - "$1" "$2" "$FONT" <<'PY'
import math
import sys
from PIL import Image, ImageDraw, ImageFont

card_path, bars_path, font_path = sys.argv[1:4]
W, H = 1280, 720
CX, CY = 640, 335          # centre of the ident disc; the clock is drawn at CY
STRIP = 640                # below this the frame is left clear for the app's buttons
BG, INK, GREY = (16, 18, 20), (232, 232, 232), (110, 116, 122)
BLUE, CYAN, PLATE = (94, 161, 255), (94, 241, 255), (6, 7, 8)


def font(size):
    return ImageFont.truetype(font_path, size)


def centred(d, text, y, size, fill):
    f = font(size)
    d.text((CX - d.textlength(text, font=f) / 2, y), text, font=f, fill=fill)


def furniture(d):
    """The parts both cards share. The two plates are left empty for the app."""
    d.ellipse([CX - 185, CY - 185, CX + 185, CY + 185], fill=BG, outline=INK, width=3)
    centred(d, "GROOT", CY - 147, 84, (20, 40, 70))
    centred(d, "GROOT", CY - 150, 84, BLUE)
    d.rounded_rectangle([CX - 150, CY - 45, CX + 150, CY + 45], radius=8, fill=PLATE, outline=GREY, width=2)
    centred(d, "STATICGROOT TELEVISION", CY + 62, 28, CYAN)
    d.rounded_rectangle([CX - 235, CY + 200, CX + 235, CY + 262], radius=8, fill=PLATE, outline=INK, width=2)


def monoscope():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    for x in range(0, W + 1, 80):
        d.line([(x, 0), (x, H)], fill=(40, 44, 50), width=1)
    for y in range(0, H + 1, 80):
        d.line([(0, y), (W, y)], fill=(40, 44, 50), width=1)
    for x, y in ((150, 130), (W - 150, 130), (150, 540), (W - 150, 540)):
        for r in (90, 60, 30):
            d.ellipse([x - r, y - r, x + r, y + r], outline=GREY, width=2)
        d.line([(x - 100, y), (x + 100, y)], fill=GREY, width=1)
        d.line([(x, y - 100), (x, y + 100)], fill=GREY, width=1)
    for x in (262, 990):
        for i in range(10):
            v = int(255 * i / 9)
            d.rectangle([x, 180 + i * 31, x + 28, 211 + i * 31], fill=(v, v, v))
        d.rectangle([x, 180, x + 28, 490], outline=GREY, width=1)
    for r in (290, 245):
        d.ellipse([CX - r, CY - r, CX + r, CY + r], outline=INK, width=3)
    for i in range(48):
        a = math.radians(i * 7.5)
        r0 = 245 if i % 2 == 0 else 263
        d.line([(CX + r0 * math.cos(a), CY + r0 * math.sin(a)), (CX + 290 * math.cos(a), CY + 290 * math.sin(a))],
               fill=INK, width=2)
    for i in range(0, 24, 2):
        d.pieslice([CX - 237, CY - 237, CX + 237, CY + 237], i * 15, i * 15 + 15, fill=(52, 58, 66))
    furniture(d)
    return img


def bars():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    top = [(191, 191, 191), (191, 191, 0), (0, 191, 191), (0, 191, 0), (191, 0, 191), (191, 0, 0), (0, 0, 191)]
    mid = [(0, 0, 191), BG, (191, 0, 191), BG, (0, 191, 191), BG, (191, 191, 191)]
    for i in range(7):
        x0, x1 = round(i * W / 7), round((i + 1) * W / 7)
        d.rectangle([x0, 0, x1, 520], fill=top[i])
        d.rectangle([x0, 520, x1, 570], fill=mid[i])
    for x in range(W):
        v = int(255 * x / (W - 1))
        d.line([(x, 570), (x, STRIP)], fill=(v, v, v))
    d.rectangle([0, STRIP, W, H], fill=BG)
    d.ellipse([CX - 290, CY - 290, CX + 290, CY + 290], outline=INK, width=3)
    furniture(d)
    return img


monoscope().save(card_path)
bars().save(bars_path)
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
draw_cards "$work/card.png" "$work/bars.png"

# One keyframe every 30 s keeps the file small (the picture never moves) while still giving a
# decoder that restarts mid-clip somewhere close to pick up from.
mkdir -p "$(dirname "$OUT")"
ffmpeg -hide_banner -loglevel error -y \
    -loop 1 -framerate "$FRAME_RATE" -t "$SECONDS_PER_CARD" -i "$work/card.png" \
    -loop 1 -framerate "$FRAME_RATE" -t "$SECONDS_PER_CARD" -i "$work/bars.png" \
    -f lavfi -t "$total" -i "sine=frequency=1000:sample_rate=16000" \
    -filter_complex "[0:v]format=yuv420p,setsar=1[a];[1:v]format=yuv420p,setsar=1[b];[a][b]concat=n=2:v=1:a=0[v];\
[2:a]volume='if(lt(mod(t,${SECONDS_PER_CARD}),${TONE_SECONDS}),0.12,0)':eval=frame[au]" \
    -map "[v]" -map "[au]" \
    -c:v libx264 -profile:v main -preset veryslow -crf 28 -g $((FRAME_RATE * 30)) -pix_fmt yuv420p \
    -c:a aac -b:a 12k -ac 1 -movflags +faststart -t "$total" "$OUT"

echo "wrote $OUT ($(stat -c %s "$OUT") bytes, ${total}s)"
