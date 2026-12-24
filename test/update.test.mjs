import test from 'node:test'; import assert from 'node:assert/strict';
import { news, status, sidestore } from '../web/update.js';

test('what the line about a new version says', () => {
  assert.equal(news({ state: 'current' }), null); assert.equal(news({ state: 'getting', next: '1.0.2' }), null); assert.equal(news({ state: 'error', error: 'x' }), null);
  assert.deepEqual(news({ state: 'ready', next: '1.0.2' }), ['Lantern 1.0.2 is ready.', 'Restart now', 'apply']);
  assert.equal(news({ state: 'ready', next: '1.0.2' }, { ios: true })[1], 'Open it now');
  assert.equal(news({ state: 'sidestore', next: '1.0.2' }, { ios: true })[1], 'Open SideStore');
  assert.match(news({ state: 'ask', next: '1.0.2', edited: ['a', 'b', 'c', 'd', 'e'] }, { folder: 'C:\\x' })[0], /a, b, c and 2 more.*C:\\x\\edited/);
  assert.match(news({ state: 'ask', next: '1.0.2', total: 50 << 20 }, { ios: true })[0], /50 MB/);
});
test('what Settings says', () => {
  const now = 1e12;
  assert.match(status({ state: 'off' }), /by hand/); assert.equal(status({ state: 'current' }), 'The newest version');
  assert.equal(status({ state: 'current', checked: now - 5e3 }, { now }), 'The newest version, checked just now'); assert.match(status({ state: 'current', checked: now - 72e5 }, { now }), /2 hours ago/);
  assert.equal(status({ state: 'getting', next: '1.0.2', got: 5, total: 10 }), 'Getting 1.0.2: 50%'); assert.match(status({ state: 'getting', next: '1.0.2' }), /0%/);
  assert.equal(status({ state: 'error', error: 'The connection was lost. Try again' }), 'The connection was lost. Lantern tries again by itself.');
  assert.match(status({ state: 'current', failed: '1.0.3' }), /1.0.3 did not open/);
});
test('the link for SideStore', () => assert.equal(sidestore('https://a.b/c-1.0.ipa'), 'sidestore://install?url=https%3A%2F%2Fa.b%2Fc-1.0.ipa'));
