#!/usr/bin/env node
/* Copy the runtime files into www/ for Capacitor. Explicit list, so a new file
   is never silently left out of the APK. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'www');

const FILES = [
  'index.html',
  'style.css',
  'store.js',
  'import.js',
  'pdf.js',
  'sync.js',
  'app.js',
  'manifest.json',
  'version.js',
  'icon-192.png',
  'icon-512.png',
  'vendor/xlsx.full.min.js',
  'vendor/html5-qrcode.min.js'
];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let missing = 0;
for (const rel of FILES) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) {
    console.error('missing file: ' + rel);
    missing++;
    continue;
  }
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

if (missing) {
  console.error(missing + ' file(s) missing, build would ship a broken app');
  process.exit(1);
}
console.log('www/ ready with ' + FILES.length + ' files');
