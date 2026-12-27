#!/usr/bin/env bash
# Records the REAL Mnemex CLI (npm run demo + demo:gui) in an xterm on a headless
# Xvfb :99, captured with ffmpeg x11grab at 1920x1080/30fps. Recording starts AFTER
# the banner has painted, so the clip begins with text on screen (no black lead-in).
set -u
REEL=/home/diogo/Documentos/mnemex-contextcon/docs/reel
OUT=$REEL/out
DISP=:99
DONE=/tmp/claude-0/reel/termdone
mkdir -p /tmp/claude-0/reel

pkill -f "Xvfb $DISP" 2>/dev/null || true
rm -f "$DONE"
Xvfb $DISP -screen 0 1920x1080x24 -nolisten tcp >/dev/null 2>&1 &
XVFB_PID=$!
sleep 1.5
export DISPLAY=$DISP
xsetroot -solid "#0d1117" 2>/dev/null || true

# xterm overfills the screen so its dark bg covers 1920x1080; content sits top-left.
xterm -geometry 240x80+0+0 -b 14 +sb \
  -fa "DejaVu Sans Mono" -fs 20 \
  -bg "#0d1117" -fg "#c9d1d9" \
  -xrm 'XTerm*cursorColor: #d7dde3' \
  -e bash "$REEL/termseq.sh" >/dev/null 2>&1 &
XTERM_PID=$!

sleep 1.1   # let the banner paint before recording begins (no black lead-in)

ffmpeg -y -f x11grab -framerate 30 -video_size 1920x1080 -i $DISP \
  -c:v libx264 -crf 20 -preset medium -pix_fmt yuv420p -an "$OUT/term_raw.mp4" \
  >/dev/null 2>&1 &
FF_PID=$!

# stop shortly after the sequence signals completion
for i in $(seq 1 120); do [ -f "$DONE" ] && break; sleep 0.3; done
sleep 0.4
kill -INT $FF_PID 2>/dev/null; wait $FF_PID 2>/dev/null
kill $XTERM_PID 2>/dev/null
kill $XVFB_PID 2>/dev/null

# normalise to a clean term.mp4 (even fps/timebase for concat)
ffmpeg -y -i "$OUT/term_raw.mp4" -c:v libx264 -crf 20 -preset medium -pix_fmt yuv420p -an "$OUT/term.mp4" >/dev/null 2>&1
echo "TERM_DUR=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$OUT/term.mp4")"
