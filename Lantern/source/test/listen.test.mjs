import test from 'node:test'; import assert from 'node:assert';
import { align, spoken, verseAt } from '../web/align.js';
import { GROUPS, verseFor, whole } from '../web/home.js';

/** A made-up recording: verses with pauses inside them, and a longer pause between most of them. */
function make(n, seed, intro, joined = 0) {
  let x = seed; const r = () => (x = (x * 16807) % 2147483647) / 2147483647, texts = [], starts = [], quiet = []; let t = .4;
  if (intro) { t += intro; quiet.push([t, t + .9]); t += .9; }
  for (let i = 0; i < n; i++) {
    starts.push(t); let text = '';
    for (let k = 1 + Math.floor(r() * 5), j = 0; j < k; j++) { const words = 3 + Math.floor(r() * 9), part = Array.from({ length: words }, () => 'abcdefghij'.slice(0, 2 + Math.floor(r() * 7))).join(' '); text += (j ? ' ' : '') + part + (j < k - 1 ? ',' : '.'); t += spoken(part) * .068 * (.9 + r() * .2); if (j < k - 1) { const p = .15 + r() * .35; quiet.push([t, t + p]); t += p; } }
    const p = r() < joined ? .08 : .5 + r() * .5; quiet.push([t, t + p]); t += p; texts.push(text);
  }
  return { texts, starts, sound: { length: t + .5, quiet } };
}
test('verses are found from the pauses', () => {
  for (const [n, seed, intro, joined] of [[31, 5, 0, 0], [31, 7, 2, .1], [36, 11, 4, .2], [80, 13, 1.5, .1], [176, 17, 3, .1]]) {
    const m = make(n, seed, intro, joined), got = align(m.texts, m.sound), wrong = got.filter((s, i) => Math.abs(s - m.starts[i]) > 1).length;
    assert.equal(got.length, n); assert.ok(wrong <= n * .06, `${wrong} of ${n} verses are off`); assert.ok(got.every((s, i) => !i || s > got[i - 1]));
  }
});
test('without pauses the verses are spread by length', () => {
  const a = align(['aaaa aaaa', 'aaaa aaaa aaaa aaaa', 'aa'], { length: 60, quiet: [] }); assert.equal(a.length, 3); assert.ok(a[2] - a[1] > a[1] - a[0]); assert.deepEqual(align([], { length: 5, quiet: [] }), []);
});
test('the verse at a moment', () => { assert.equal(verseAt([1, 5, 9], 0), -1); assert.equal(verseAt([1, 5, 9], 5), 1); assert.equal(verseAt([1, 5, 9], 99), 2); });
test('home page', () => {
  assert.notEqual(verseFor(20000), verseFor(20001)); assert.ok(verseFor(-1)); assert.equal(whole('but to serve.”'), 'but to serve.'); assert.equal(whole('“Yes,” he said.'), '“Yes,” he said.'); assert.equal(whole('“Come to me'), 'Come to me');
  const all = GROUPS.flatMap(g => g[1].map(x => x[0])); assert.equal(new Set(all).size, all.length);
});
