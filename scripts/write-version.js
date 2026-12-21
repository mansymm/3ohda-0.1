#!/usr/bin/env node
/* Write version.js so the app can show exactly which build it is, without
   anyone having to guess from a screenshot of the settings screen. */
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const [major, minor, patch] = pkg.version.split('.').map((n) => parseInt(n, 10) || 0);
const code = major * 10000 + minor * 100 + patch;

const out = 'window.OHDA_VERSION = ' + JSON.stringify({
  name: pkg.version,
  code: String(code),
  builtAt: new Date().toISOString().slice(0, 16).replace('T', ' ')
}) + ';\n';

fs.writeFileSync(path.join(__dirname, '..', 'version.js'), out, 'utf8');
console.log('version.js: ' + pkg.version + ' (' + code + ')');
