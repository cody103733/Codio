// Stands in for GitHub in the tests of updates. Usage: node test/update_site.mjs PORT DIR
// DIR/update.json is the list. The files come from DIR/files, and from the folder named in DIR/root.txt when they are
// not there. DIR/fault.txt can hold "cut <path>": that file arrives half.
// With DIR/github.txt the files come from GitHub itself.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [port, dir] = process.argv.slice(2), read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch { return ''; } };
http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.slice(1)), p = u.replace(/^[0-9a-f]{40}\/(Lantern\/)?/, '');
  const f = u.endsWith('/update.json') ? path.join(dir, 'update.json') : [path.join(dir, 'files', p), path.join(read('root.txt'), p)].find(f => fs.existsSync(f));
  fs.appendFileSync(path.join(dir, 'asked.txt'), p + '\n');
  if (read('github.txt') && !u.endsWith('/update.json')) { r.writeHead(302, { Location: 'https://raw.githubusercontent.com/cody103733/Codio' + q.url }); return r.end(); }
  if (!f || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const b = fs.readFileSync(f); r.writeHead(200, { 'Content-Length': b.length });
  if (read('fault.txt') === 'cut ' + p) { r.write(b.subarray(0, b.length >> 1)); setTimeout(() => r.destroy(), 200); } else r.end(b);
}).listen(+port, '127.0.0.1');
