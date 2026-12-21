#!/usr/bin/env node
/* versionCode/versionName come from package.json so every APK carries a real,
   increasing version instead of the Capacitor template default 1 / "1.0". */
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const [major, minor, patch] = pkg.version.split('.').map((n) => parseInt(n, 10) || 0);
const versionCode = major * 10000 + minor * 100 + patch;

const file = path.join(__dirname, '..', 'android', 'app', 'build.gradle');
let gradle = fs.readFileSync(file, 'utf8');

const before = gradle;
gradle = gradle.replace(/versionCode\s+\d+/, 'versionCode ' + versionCode);
gradle = gradle.replace(/versionName\s+"[^"]*"/, 'versionName "' + pkg.version + '"');

if (gradle === before) {
  console.error('versionCode/versionName not found in android/app/build.gradle');
  process.exit(1);
}
fs.writeFileSync(file, gradle);
console.log('version ' + pkg.version + ' (versionCode ' + versionCode + ')');
