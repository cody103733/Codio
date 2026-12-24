// Backup: save the reader's work to one file, and bring it back here or on another computer.
import { merge, summary } from './merge.js';
import { HERE, TAP } from './phone.js';

export default function backup(app) {
  const { h, S, api, dialog, empty, toast } = app;
  const day = t => new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const clock = t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  app.backupDialog = async () => {
    await app.saveNow();
    const mine = S.lib.filter(m => m.user), msg = h('p', { role: 'status' }), look = h('div');
    const books = h('input', { type: 'checkbox', checked: mine.length > 0 }), key = h('input', { type: 'checkbox' });
    const now = () => ({ notes: [...S.notes, ...S.trash], folders: S.folders, marks: S.marks, topics: S.topics, studies: S.studies, plans: S.plans, memory: S.memory, diagrams: S.diagrams, shelf: S.shelf, sermons: S.sermons, stories: S.stories, courses: S.courses });
    const save = h('button.btn', { onclick: () => {
      h('a', { href: `/api/backup?books=${+books.checked}&key=${+key.checked}`, download: '' }).click();
      msg.className = ''; msg.textContent = S.ios ? 'Choose “Save to Files” or send the backup to yourself. Keep a copy somewhere besides this device.' : 'The backup is in your Downloads folder. Keep a copy somewhere else too, such as a USB drive or a cloud folder.';
    } }, 'Save a backup');
    const open = async (body, copy = '') => {
      msg.className = ''; msg.textContent = 'Opening…'; look.replaceChildren();
      try { const b = await api('/api/backup/open?copy=' + copy, { method: 'POST', body }); msg.textContent = ''; preview(b, !!copy); }
      catch (e) { msg.className = 'bad'; msg.textContent = e.message; }
    };
    const preview = (b, copy) => {
      const withBooks = h('input', { type: 'checkbox', checked: true }), withKey = h('input', { type: 'checkbox', checked: !S.hasKey });
      const put = async (state, done) => {
        app.dropSaves();
        try {
          const r = await api('/api/backup/apply', { method: 'POST', body: JSON.stringify({ state, books: b.books.length > 0 && withBooks.checked, key: b.key && withKey.checked }) });
          sessionStorage.setItem('said', [done, r.trouble?.length ? `These books could not be read: ${r.trouble.join(', ')}.` : '', r.lostPictures ? `${r.lostPictures} ${r.lostPictures === 1 ? 'picture' : 'pictures'} could not be brought back.` : ''].filter(Boolean).join(' '));
          location.reload();
        } catch (e) { msg.className = 'bad'; msg.textContent = e.message; }
      };
      look.replaceChildren(h('div.why', h('div.sub', `Backup from ${day(b.made)}, ${clock(b.made)}`), h('p', `It holds ${summary(b.state)}.${b.books.length ? ` It also has ${b.books.length} ${b.books.length === 1 ? 'work' : 'works'} you added.` : ''}`),
        b.books.length ? h('label.check', withBooks, 'Bring back the works I added') : null, b.key ? h('label.check', withKey, 'Use the ESV key from the backup') : null,
        h('div.row', { style: 'margin-top:12px' },
          h('button.btn', { onclick: () => put(merge(JSON.parse(JSON.stringify({ ...now(), settings: { ...S.set, place: [S.b, S.c, S.v] } })), b.state), 'The backup was added to your work.') }, 'Add to what I have'),
          h('button.btn.plain', { onclick: e => { if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = `${TAP()} again to replace everything`; return; } put(b.state, 'Your work was replaced with the backup.'); } }, 'Replace everything')),
        h('p.quiet', { style: 'margin-top:10px' }, 'Adding keeps everything on both sides. Before either one, Lantern saves a copy of your present work in the list below, so you can go back.')));
      if (!copy) look.scrollIntoView({ block: 'nearest' });
    };
    const file = h('input', { type: 'file', accept: '.zip', hidden: true, onchange: () => { if (file.files[0]) open(file.files[0]); file.value = ''; } });
    const copies = await api('/api/backup/copies');
    dialog('Backup',
      h('div', h('p', `You have ${summary(now())}.`), mine.length ? h('label.check', books, `Include the ${mine.length} ${mine.length === 1 ? 'work' : 'works'} I added`) : null, S.hasKey ? h('label.check', key, 'Include my ESV key. Do this only for your own use, since the key is personal.') : null, h('div.row', { style: 'margin-top:12px' }, save, h('button.btn.plain', { onclick: () => file.click() }, 'Open a backup'), file)),
      msg, look, h('div', h('div.sub', `Automatic copies on ${HERE()}`), empty('Lantern keeps a copy of your notes, highlights and other work for each of the last 14 days you used it.'),
        copies.length ? h('div.copies', copies.map(c => h('button.link', { onclick: () => open(null, c.name) }, c.name.startsWith('before') ? `Before a restore on ${day(c.time)}, ${clock(c.time)}` : `Start of ${day(c.time)}`))) : empty('The first copy is made the next time Lantern starts.')),
      empty(S.ios ? 'To bring your work from Lantern on a computer, save a backup there, send the file to this device, and choose Open a backup. It works the other way too. Saved ESV chapters are never part of a backup.' : 'To move to another computer, save a backup here, copy Lantern’s folder and the backup to the other computer, and choose Open a backup there. Saved ESV chapters are never part of a backup.'));
  };
  const said = sessionStorage.getItem('said');
  if (said) { sessionStorage.removeItem('said'); setTimeout(() => toast(said), 600); }
}
