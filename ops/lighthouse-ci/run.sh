#!/bin/bash
# Lighthouse against staging from a clean container. Prints one line per run, then serves the reports.
B=${BASE:-https://atreid.run}
mkdir -p /out
lhci collect --settings.chromeFlags="--no-sandbox --headless=new" -n 3 --settings.preset=desktop \
  --url=$B/ --url=$B/line --url=$B/anchor --url=$B/agent/1000 --url=$B/build/1000 --url=$B/terms > /out/collect.txt 2>&1
for f in .lighthouseci/lhr-*.json; do
  node -e 'const r=require(require("path").resolve(process.argv[1]));const a=r.audits;console.log("LH",r.finalDisplayedUrl,"perf",r.categories.performance.score,"a11y",r.categories.accessibility.score,"bp",r.categories["best-practices"].score,"TBT",Math.round(a["total-blocking-time"].numericValue),"LCP",Math.round(a["largest-contentful-paint"].numericValue))' "$f"
done
lhci assert --config=/w/lighthouserc.json 2>&1 | sed 's/^/ASSERT /'
echo "LH DONE"
cp -r .lighthouseci /out/ 2>/dev/null
cd /out && python3 -m http.server ${PORT:-8080}
