#!/bin/bash
# Repeated-run median harness for progdiff: single runs are noise (veil
# coverage itself varies 96-124 programs across identical configs), so
# hitch magnitudes and net-new counts only mean anything as medians.
# Usage: ./_tools/e2e/_progmedian.sh [n] [secs]
N="${1:-3}"; SECS="${2:-30}"
for i in $(seq 1 "$N"); do
  E2E_GPU=1 timeout 200 /c/Users/JPrice/.bun/bin/bun _tools/e2e/_progdiff.ts --secs "$SECS" > "_scratch/pdmed_$i.log" 2>&1
  echo "--- run $i ---"
  grep -oE "at veil drop: [0-9]+ programs" "_scratch/pdmed_$i.log"
  grep -oE "worst=[0-9.]+ms hitches=[0-9]+" "_scratch/pdmed_$i.log" | head -1
  grep -oE "[0-9]+ created post-veil" "_scratch/pdmed_$i.log" | tail -1
done
echo "=== medians need eyeball or paste to devin; logs in _scratch/pdmed_*.log ==="
