#!/usr/bin/env node
/* Capacitor's generated AndroidManifest has no CAMERA permission, and the
   barcode scanner needs it. Insert it once, idempotently. */
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = fs.readFileSync(file, 'utf8');

if (xml.includes('android.permission.CAMERA')) {
  console.log('CAMERA permission already present');
  process.exit(0);
}

const line = '    <uses-permission android:name="android.permission.CAMERA" />\n';
if (!xml.includes('<application')) {
  console.error('could not find <application> in the generated manifest');
  process.exit(1);
}
xml = xml.replace('<application', line + '\n    <application');
fs.writeFileSync(file, xml);
console.log('CAMERA permission added');
