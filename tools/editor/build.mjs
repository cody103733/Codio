// Run in a copy of this folder after npm install: node build.mjs OUT.js
import { build } from 'esbuild'; import fs from 'node:fs';
const names = fs.readdirSync('node_modules').filter(n => /^(prosemirror-|orderedmap|rope-sequence|w3c-keyname)/.test(n));
const about = n => JSON.parse(fs.readFileSync(`node_modules/${n}/package.json`)), mit = fs.readFileSync('node_modules/prosemirror-model/LICENSE', 'utf8').trim();
await build({ entryPoints: ['entry.js'], outfile: process.argv[2] || 'prosemirror.js', bundle: true, minify: true, format: 'esm', target: ['safari17.4', 'chrome110'], legalComments: 'none',
  banner: { js: `/* ProseMirror, bundled for Lantern by tools/editor. ${names.map(n => `${n} ${about(n).version}`).join(', ')}\n\n${mit}\n*/` } });
