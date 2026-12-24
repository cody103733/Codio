// A stand-in for api.esv.org used in tests. It answers in the ESV API's shape but with
// Berean Standard Bible text, so no ESV text is needed. Run: DIR=... node mock_esv.mjs PORT
import http from 'node:http'; import fs from 'node:fs';
const D = process.env.DIR, j = p => JSON.parse(fs.readFileSync(`${D}/${p}`)), books = j('books.json');
http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), s = u.searchParams.get('q') || '', send = (c, b) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
  if (q.headers.authorization !== 'Token good') return send(401, { detail: 'Invalid token.' });
  if (u.pathname.includes('/search/')) return send(200, { page: 1, total_results: 1, total_pages: 1, results: [{ reference: 'John 3:16', content: 'MOCK result for ' + s }] });
  if (u.pathname.includes('/audio/')) { r.writeHead(302, { location: process.env.AUDIO || 'http://127.0.0.1:1/none.mp3' }); return r.end(); }
  const m = s.match(/^(.*?)(?: (\d+))?$/), bk = books.find(b => b.name === (m[1] === 'Psalm' ? 'Psalms' : m[1])), c = +(m[2] || 1), id = v => String(bk.n).padStart(2, '0') + String(c).padStart(3, '0') + String(v).padStart(3, '0');
  const ch = j(`bsb/${bk.n}/${c}.json`), txt = v => ch[v].map(k => k[0] + k[1]).join(' ').replace(/ ([,.;:!?])/g, '$1').replace(/LORD/g, '<span class="divine-name">Lord</span>');
  let h = '<h3 id="p1">A Section Heading</h3>', fn = 0, notes = '';
  if (ch[0]) h += `<h4 class="psalm-title">${txt(0)}</h4>`;
  for (const v of Object.keys(ch).map(Number).filter(Boolean)) {
    let t = txt(v);
    if (v === 3) { fn++; t += `<sup class="footnote"><a class="fn" href="#f${fn}-1" id="fb${fn}-1">${fn}</a></sup>`; notes += `<span class="footnote"><a href="#fb${fn}-1" id="f${fn}-1">[${fn}]</a></span> <span class="footnote-ref">${c}:${v}</span> <note class="translation">Or <i>another wording</i></note>`; }
    const num = v === 1 ? `<b class="chapter-num" id="v${id(v)}-1">${c}:1&nbsp;</b>` : `<b class="verse-num" id="v${id(v)}-1">${v}&nbsp;</b>`;
    h += bk.n === 19 ? `<p class="block-indent"><span class="begin-line-group"></span><span id="l${v}" class="line">${num}&nbsp;&nbsp;${t}</span><br /></p>` : `<p id="x${v}" class="starts-chapter">${num}${v % 5 === 0 ? `<span class="woc">${t}</span>` : t}</p>`;
  }
  send(200, { query: s, canonical: s, passages: [h + (notes ? `<div class="footnotes extra_text"><h3>Footnotes</h3><p>${notes}</p></div>` : '') + '<script>window.BAD=1</script>'] });
}).listen(+process.argv[2]);
