// Larger texts that some devices get only when the reader asks for them, and the button that gets them.

import { HERE } from './phone.js';

/** What can be added: [name, what it is]. The program knows the sizes. */
const PACKS = {
  fathers: ['Early church writers', 'What Augustine, Chrysostom and more than forty other early Christians wrote about a verse'],
  spurgeon: ['Spurgeon’s sermons', 'More than 3,500 sermons, each beside the passage he preached on'],
  ancient: ['Greek Old Testament and Latin Vulgate', 'Both whole, each with an English translation, and how the Greek words match the Hebrew'],
  grammar: ['Sentence grammar', 'Every sentence of the Bible taken apart, clause by clause'],
};

export default function packs(app) {
  const { h, S, api, empty, workName, workAbout } = app, size = n => `${Math.max(1, Math.round(n / 1048576))} MB`;
  /** Whether this device does not have a pack yet. */
  app.lacks = id => id in (S.extras || {});
  const named = id => PACKS[id] || [workName({ id }), workAbout(id)];

  /** A button that gets a pack, with a line that says how it goes. */
  function getter(id, done) {
    const said = h('p', { role: 'status' }), name = named(id)[0], b = h('button.btn', { onclick: async () => {
      b.disabled = true; b.textContent = 'Adding…'; said.className = 'quiet'; said.textContent = 'This can take a minute. You can go on reading.';
      try {
        const r = await api('/api/extra/' + id, { method: 'POST' }); S.extras = r.extras; S.lib = r.library;
        if (S.lib.some(m => m.id === id && m.kind === 'commentary') && !S.set.shown.includes(id)) { S.set.shown.push(id); app.saveSet(); }
        app.toast(`Added: ${name}`); done();
      } catch (e) { said.className = 'bad'; said.textContent = `${e.message}.`; b.disabled = false; b.textContent = 'Try again'; }
    } }, `Add (${size(S.extras[id])})`);
    return [b, said];
  }
  /** What a tool shows until its texts are on the device. */
  app.offerPack = (id, done) => {
    const [name, about] = named(id), [b, said] = getter(id, done);
    return [h('h3.gloss', name), h('p', `${about}. The texts are large, so they are not part of the app itself.`), h('div', b), said, empty(`You need the internet once. After that they stay on ${HERE()}.`)];
  };
  /** The part of the Library with everything that can still be added, or null. */
  app.packList = done => Object.keys(S.extras || {}).length ? [h('div.sub', 'More to add, free'), h('p.quiet', { style: 'margin-bottom:6px' }, `These are large, so they are not part of the app itself. They stay on ${HERE()} once added.`),
    ...Object.keys(S.extras).map(id => { const [name, about] = named(id), [b, said] = getter(id, done); return h('div.work.pack', h('span', h('b', name), h('div.quiet', about), said), b); }), h('div', { style: 'height:20px' })] : null;
}
