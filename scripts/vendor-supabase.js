#!/usr/bin/env node
/* Copy the supabase-js UMD build into vendor/ so the app carries it inside the
   APK and never depends on a CDN at runtime. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const candidates = [
  'node_modules/@supabase/supabase-js/dist/umd/supabase.js',
  'node_modules/@supabase/supabase-js/dist/umd/supabase.min.js'
];

const src = candidates.map((p) => path.join(ROOT, p)).find((p) => fs.existsSync(p));
if (!src) {
  console.error('supabase-js UMD build not found. Run npm install first.');
  process.exit(1);
}

const dest = path.join(ROOT, 'vendor', 'supabase.js');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(src, dest);
console.log('vendored ' + path.relative(ROOT, src) + ' -> vendor/supabase.js (' +
  Math.round(fs.statSync(dest).size / 1024) + ' KB)');
