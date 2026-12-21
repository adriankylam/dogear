#!/usr/bin/env bash
# Copies the web app (public/) into ios/Web for the app bundle. The page's live shared
# stylesheet link becomes /shared/mini.css, which the app serves live with an offline copy
# (a copy is bundled here for the very first start without a connection).
set -euo pipefail
cd "$(dirname "$0")/../.."
rm -rf ios/Web
mkdir -p ios/Web
cp -R public/. ios/Web/
rm -f ios/Web/_headers ios/Web/robots.txt ios/Web/sw.js
for f in $(find ios/Web -name '*.html'); do
  sed -i.bak 's#https://adrianlam.com/shared/1/mini.css#/shared/mini.css#g; /name="mini-sw"/d' "$f"
  rm -f "$f.bak"
done
curl -fsSL --retry 3 https://adrianlam.com/shared/1/mini.css -o ios/Web/shared/mini.css

# Faster start (Adrian, 21 Dec: "Optimise app"): the 20-odd script and style files become one
# minified script (plus small chunks loaded when needed) and one stylesheet. The website keeps
# the separate files. Imports from the site root ('/share/...') become relative for esbuild.
ESBUILD="npx --yes esbuild@0.24.2"
sed -i.bak "s#from '/share/#from '../share/#g" ios/Web/assets/*.js && rm -f ios/Web/assets/*.js.bak
$ESBUILD ios/Web/assets/app.js --bundle --minify --splitting --format=esm --target=safari16 \
  --outdir=ios/Web/assets/min --chunk-names='c-[hash]' --external:'/assets/vendor/*' --log-level=warning
cat ios/Web/share/render.css ios/Web/assets/alerts.css ios/Web/assets/app.css \
  | $ESBUILD --loader=css --minify --target=safari16 --log-level=warning > ios/Web/assets/min/app.css
node -e '
const fs = require("fs"), f = "ios/Web/index.html"; let h = fs.readFileSync(f, "utf8");
const swaps = [
  [/\s*<link rel="stylesheet" href="\/share\/render\.css">/, ""],
  [/\s*<link rel="stylesheet" href="\/assets\/alerts\.css">/, ""],
  [/href="\/assets\/app\.css"/, "href=\"/assets/min/app.css\""],
  [/src="\/assets\/app\.js"/, "src=\"/assets/min/app.js\""],
];
for (const [re, to] of swaps) { if (!re.test(h)) { console.error("index.html: no match for " + re); process.exit(1); } h = h.replace(re, to); }
fs.writeFileSync(f, h);'
echo "Minified: $(du -k ios/Web/assets/min | tail -1 | cut -f1) KB in ios/Web/assets/min"
echo "Bundled $(find ios/Web -type f | wc -l | tr -d ' ') files into ios/Web"
