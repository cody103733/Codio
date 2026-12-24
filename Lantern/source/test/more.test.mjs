// The parts of the newer tools that work without a browser.   DIR=<unzipped data> node --test test/more.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { greekSounds, hebrewSounds } from '../web/say.js';
import { headings } from '../web/subjects.js';
import { meaningAt, tally } from '../web/senses.js';
import { heights } from '../web/charts.js';
const DIR = process.env.DIR || 'data', data = f => JSON.parse(fs.readFileSync(`${DIR}/${f}`, 'utf8'));

test('dictionary headings', () => {
  assert.deepEqual(headings('ABIA; ABIAH'), ['abia', 'abiah']);
  assert.deepEqual(headings('AFFECTIONS, THE'), ['affections']);
});
test('Greek and Hebrew sounds', () => {
  assert.match(JSON.stringify(greekSounds('ἀγάπη')), /GAH/);
  assert.notDeepEqual(greekSounds('ἀγάπη'), greekSounds('ἀγάπη', true));
  assert.ok(hebrewSounds('che.sed', 'חֶסֶד'));
});
test('the meaning a word has in one verse', () => {
  const at = [[1, 0], [2, 0], [2, 0], [3, 0], [3, 0]];
  assert.equal(meaningAt('ABAAA', at, 1, 0), 0);
  assert.equal(meaningAt('ABAAA', at, 2, 0), 1);
  assert.equal(meaningAt('ABAAA', at, 2, 5), -1, 'two meanings and no way to tell');
  assert.equal(meaningAt('ABAAA', at, 3, 5), 0, 'both uses agree');
  assert.equal(meaningAt('.BAAA', at, 1, 0), -1);
  assert.deepEqual(tally('ABA.A', at, 2), [{ n: 3, v: [1, 2, 3] }, { n: 1, v: [2] }]);
});
test('every word with meanings has one letter for each use, and every group points to real words', () => {
  const groups = data('senses/groups.json'), seen = {};
  for (const f of fs.readdirSync(`${DIR}/senses`).filter(f => f !== 'groups.json')) {
    const s = data(`senses/${f}`), c = data(`conc/${f}`); Object.assign(seen, s);
    for (const [k, e] of Object.entries(s)) { assert.equal(e.u.length, c[k].o.length, k); for (const m of e.m) assert.ok(m[2] === -1 || groups[m[2]], k); }
  }
  for (const g of groups) { assert.ok(g[1] < 0 || groups[g[1]]); for (const [s, m] of g[3]) assert.ok(seen[s].m[m], s); }
});
test('chart heights', () => {
  assert.deepEqual(heights({ 1: 5, 2: 10 }, [100, 400, 50], false), { top: 10, bars: [.5, 1, 0] });
  assert.deepEqual(heights({ 1: 5, 2: 10 }, [100, 400, 50], true), { top: .05, bars: [1, .5, 0] });
  assert.deepEqual(heights({}, [1, 1], true).bars, [0, 0]);
});
