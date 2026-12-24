// Run: node --test test/editor.test.mjs (needs no data and no browser)
import test from 'node:test'; import assert from 'node:assert';
import { parse, serialize, safeHref } from '../web/editor.js';
const round = t => serialize(parse(t)), kinds = d => { const l = []; d.forEach(n => l.push(n.type.name)); return l.join(' '); };
/** Reads, writes and reads again: the same document and the same text. */
const steady = t => { const d = parse(t), s = serialize(d), e = parse(s); assert.ok(d.eq(e), JSON.stringify([t, s, d.toString(), e.toString()])); assert.equal(serialize(e), s); return s; };

test('old plain notes keep every character and line break', () => {
  for (const t of ['', 'One line', 'a\nb\nc', 'a\n\nb', 'a\n\n\nb', 'a\n\n\n\nb\n', '\n\na', 'a\n \nb', '  set in\n\ttab', '2 * 3 = 6 and 4 * 5', '2*3*4', '[sic]', '[sic](1)', '#5 and # 7', '#5', 'a_b_c and __init__', 'C++, D++ or C++/D++', 'x == y == z', 'a = b, ~5 ~ 6, ~~~', '>90% of it', 'see note* and that*', '*',
    '5 stars ***** here', 'C:\\new\\_x \\o/', '\\\\server', 'e.g. [a] (b) [c]', '1984. It was a year', '- ', 'John 3:16-18; Rom 8:28', '<b>not html</b> &amp;', 'a **', '** a **', '[bad](javascript:alert(1))', '10.5 is a number', '-5 degrees', '+1', 'Ἐν ἀρχῇ\nבְּרֵאשִׁית 📖', '= = ='])
    { assert.equal(round(t), t, t); assert.equal(steady(t), t); if (t !== '- ') { const flat = parse(t); let s = []; flat.forEach(n => s.push(n.textBetween(0, n.content.size, '\n', '\n'))); assert.equal(s.join('\n\n'), t); } }
});
test('blocks', () => {
  const t = '# Title\n\n## Two\n\n### Three\n\nWords with\na break\n\n- one\n- two\n  - deeper\n    1. deepest\n\n  more of two\n- [ ] to do\n- [x] done\n\n3. three\n4. four\n\n> quoted\n> lines\n>\n> - in it\n\n---\n\n![A map](/files/0123456789abcdef01234567.png)\n\nend';
  assert.equal(steady(t), t); assert.equal(kinds(parse(t)), 'heading heading heading paragraph bullet_list ordered_list blockquote horizontal_rule image paragraph');
  assert.equal(kinds(parse('Points:\n- a\n- b\nNext')), 'paragraph bullet_list paragraph'); assert.equal(steady('- a\n- b\n\n- c'), '- a\n- b\n\n- c'); assert.equal(steady('1. a\n1. b'), '1. a\n2. b'); assert.equal(steady('1. a\n3. b'), '1. a\n\n3. b');
  assert.equal(steady('* a\n\t* b'), '- a\n  - b'); assert.equal(steady('- [ ] \n- [x] a'), '- [ ] \n- [x] a'); assert.equal(steady('a\r\nb'), 'a\nb'); assert.equal(steady('# A\ntext'), '# A\n\ntext');
});
test('marks', () => {
  for (const t of ['**bold** *it* ~~no~~ ==hi== ++un++', '***both***', '***a** b*', '**a *b***', 'un**believ**able', '**a***b*', '**[John](note:abc)** and [x **y** z](https://a.b/c?d=e#f)', '==a **b** c==', '[p](doc:x#12) [t](topic:1) [s](study:2) [b](shelf:3) [m](sermon:4) [e](mailto:a@b.co)', '**two\nlines**', '2 * 3 and *real*'])
    assert.equal(steady(t), t, t);
  const marks = t => { const l = []; parse(t).descendants(n => { if (n.isText) l.push(n.text + ':' + n.marks.map(m => m.type.name).join('+')); }); return l.join(' '); };
  assert.equal(marks('a **b** *c*'), 'a : b:strong  : c:em'); assert.equal(marks('\\*a\\*'), '*a*:'); assert.equal(marks('[x](JavaScript:1)'), '[x](JavaScript:1):');
});
test('addresses', () => {
  for (const s of ['https://a.b', 'http://a', 'mailto:a@b.c', 'note:v43003016', 'doc:a#3']) assert.equal(safeHref(s), s);
  for (const s of ['javascript:alert(1)', ' java\nscript:x', 'data:text/html,x', 'file:///x', '//x.y', 'note:', 'https://', 'vbscript:x', '/files/a.png', 'blob:x']) assert.equal(safeHref(s), '', s);
});
test('any text and any document come back the same', () => {
  let seed = 11; const rnd = n => (seed = seed * 16807 % 2147483647) % n, bits = ['*', '**', '***', '~~', '==', '++', '[', ']', '(', ')', '](note:a)', '\\', '#', '# ', '- ', '1. ', '2. ', '> ', '>', '---', '\n', '\n', '\n\n', '  ', ' ', ' ', 'a', 'b', 'word', '5', '.', ',', '- [ ] ', '[x] ', '![a](/files/a.png)', '\t'];
  for (let i = 0; i < 30000; i++) { let t = ''; for (let n = 1 + rnd(14); n--;) t += bits[rnd(bits.length)]; const s = round(t), u = round(s); assert.equal(round(u), u, JSON.stringify([t, s, u])); assert.equal(u.replace(/\s/g, ''), s.replace(/\s/g, '')); } // only spaces after a list may settle a second time
  const S = parse('').type.schema, { marks: M, nodes: N } = S, texts = ['a', 'word', ' ', '*', '**', '\\', '[x]', '- ', '# ', '1. ', '=', '==', '+', '++', '~~', '5', '.', '![', '(b)', '[ ] ', '> ', '---'];
  const inline = br => { const l = []; for (let n = rnd(7); n--;) { const m = Object.keys(M).filter(() => !rnd(5)).map(k => M[k].create(k === 'link' ? { href: 'note:a' + rnd(2) } : null)); l.push(br && !rnd(6) ? N.hard_break.create() : S.text(texts[rnd(texts.length)], m)); } return l; };
  const flat = d => { let s = ''; d.forEach(n => { s += n.type.name + n.textBetween(0, n.content.size, '\n', '\n') + '|'; }); return s; };
  for (let i = 0; i < 30000; i++) { // the words survive exactly, whatever the marks
    const p = rnd(3) ? N.paragraph.create(null, inline(false)) : N.heading.create({ level: 1 + rnd(3) }, inline(false)), d = N.doc.create(null, p), s = serialize(d); assert.equal(flat(parse(s)), flat(d), JSON.stringify([d.toString(), s])); assert.equal(round(s), s);
  }
});
test('long notes and awkward ones are quick', () => {
  const t0 = Date.now(); for (const t of ['> '.repeat(20000) + 'a', '*a '.repeat(30000), '['.repeat(50000), '**a*'.repeat(20000), '\\'.repeat(50000), '- a\n'.repeat(10000), 'John 3:16 is a verse.\n'.repeat(5000), '[a](b'.repeat(20000)]) round(t); const ms = Date.now() - t0; assert.ok(ms < 4000, ms + ' ms');
});
