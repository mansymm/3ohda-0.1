#!/usr/bin/env node
/* Configure a release signing config in the Android project that `cap add
   android` generates inside CI.

   The keystore never lives in the repository. It arrives as a repository
   secret, is written to disk for the length of the job, and the four values
   Gradle needs come from environment variables. Every future update must be
   signed with the same keystore, otherwise Android refuses to install it over
   the previous version. */
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'android', 'app', 'build.gradle');

const need = ['OHDA_KEYSTORE_FILE', 'OHDA_KEY_ALIAS', 'OHDA_KEYSTORE_PASSWORD'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) {
  console.error('missing signing environment: ' + missing.join(', '));
  process.exit(1);
}

let gradle = fs.readFileSync(file, 'utf8');

if (gradle.includes('ohdaSigning')) {
  console.log('signing already configured');
  process.exit(0);
}

const configBlock = [
  '    signingConfigs {',
  '        ohdaSigning {',
  '            storeFile file(System.getenv("OHDA_KEYSTORE_FILE"))',
  '            storePassword System.getenv("OHDA_KEYSTORE_PASSWORD")',
  '            keyAlias System.getenv("OHDA_KEY_ALIAS")',
  '            keyPassword System.getenv("OHDA_KEY_PASSWORD")',
  '        }',
  '    }'
].join('\n');

if (/signingConfigs\s*\{/.test(gradle)) {
  gradle = gradle.replace(/signingConfigs\s*\{/, (m) => m + '\n        ohdaSigning {\n' +
    '            storeFile file(System.getenv("OHDA_KEYSTORE_FILE"))\n' +
    '            storePassword System.getenv("OHDA_KEYSTORE_PASSWORD")\n' +
    '            keyAlias System.getenv("OHDA_KEY_ALIAS")\n' +
    '            keyPassword System.getenv("OHDA_KEY_PASSWORD")\n' +
    '        }');
} else {
  gradle = gradle.replace(/android\s*\{/, (m) => m + '\n' + configBlock);
}

gradle = gradle.replace(/release\s*\{/, 'release {\n            signingConfig signingConfigs.ohdaSigning');

if (!gradle.includes('signingConfig signingConfigs.ohdaSigning')) {
  console.error('could not attach the signing config to the release build type');
  process.exit(1);
}

fs.writeFileSync(file, gradle);
console.log('release signing configured for alias ' + process.env.OHDA_KEY_ALIAS);
