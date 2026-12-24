// Search by meaning: a question or an idea in the reader's own words finds passages about it, even when they share no words with it.

const TRY = ['I am worried about the future', 'How do I forgive someone who hurt me?', 'God takes care of the lonely', 'Why do good people suffer?', 'Being tired and worn out', 'Leaders who serve'];

export default function meaning(app) {
  const { h, S, T, api, empty, hit, VIEWS } = app;
  const M = { q: '', like: 0, scope: '0-66' }, again = () => app.refresh('search');
  /** Finds passages that say much the same as a verse. */
  app.moreLike = id => { M.like = id; M.q = ''; app.searchMode('meaning'); app.show('search'); again(); };
  VIEWS.meaning = async () => {
    const field = h('input.field', { value: M.q, placeholder: 'A question or an idea, in your own words', 'aria-label': 'Search by meaning' });
    const scopes = [['0-66', 'Whole Bible'], ['1-39', 'Old Testament'], ['40-66', 'New Testament'], [`${S.b}-${S.b}`, S.books[S.b - 1].name]]; if (!scopes.some(s => s[0] === M.scope)) M.scope = '0-66';
    const scope = h('select.field', { style: 'width:auto', 'aria-label': 'Where to search', onchange: () => { M.scope = scope.value; again(); } }, scopes.map(([v, n]) => h('option', { value: v, selected: v === M.scope }, n)));
    const ask = q => { M.q = q.trim(); M.like = 0; again(); }, out = [h('form.row', { style: 'flex-wrap:nowrap', onsubmit: e => { e.preventDefault(); ask(field.value); } }, field, scope, h('button.btn', 'Search'))];
    if (!M.q && !M.like) return [...out, empty('Describe what you are looking for. Lantern looks for passages with a similar meaning, not only the same words.'), h('div', h('div.sub', 'Try one'), h('div.row', TRY.map(t => h('button.chip', { onclick: () => ask(t) }, t))))];
    const [from, to] = M.scope.split('-'), subject = M.q && await app.hasSubject(M.q.replace(/[?.!]+$/, '')), plain = M.q.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const found = await api(`/api/meaning?v=${app.quoted()}&from=${from}&to=${to}&${M.like ? `like=${M.like}` : `q=${encodeURIComponent(plain)}`}`);
    if (M.like) out.push(h('div.sub', `Passages like ${T.refName(M.like)}`));
    if (subject) out.push(h('div.row', h('button.chip', { onclick: () => app.openSubject(M.q.replace(/[?.!]+$/, '')) }, `Subject page: ${subject}`)));
    if (!found.length) return [...out, empty('Lantern does not know these words. Try saying it another way.')];
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = () => { list.append(...found.slice(n, n += 12).map(p => { const e = hit({ id: p.id, text: p.text }); e.querySelector('strong').textContent = T.refName(p.id, p.end > p.id ? T.unvid(p.end).v : 0); return e; })); more.hidden = n >= found.length; };
    more.onclick = next; next();
    return [...out, list, h('p', more), h('p.quiet', 'The closest passages come first. This list was made by a small language model from the Berean Standard Bible and old topic lists, so it can miss a passage or include one that does not fit. It works without the internet, and your words stay on this device.')];
  };
}
