// The home page: today's reading, verses to review, the work you left off in, and every tool in one place.

const DAY = 864e5;
/** Passages for the verse of the day. Each day of the year takes the next one, and the list starts again at its end. */
const VERSES = `Genesis 1:1|Genesis 28:15|Exodus 14:14|Exodus 33:14|Numbers 6:24-26|Deuteronomy 6:4-5|Deuteronomy 31:8|Deuteronomy 33:27|Joshua 1:9|1 Samuel 16:7|1 Chronicles 16:11|2 Chronicles 7:14|Nehemiah 8:10|Job 19:25|Psalm 1:1-2|Psalm 4:8|Psalm 8:3-4|Psalm 16:11|Psalm 18:2|Psalm 19:1|Psalm 19:14|Psalm 23:1-3|Psalm 27:1|Psalm 27:14|Psalm 28:7|Psalm 30:5|Psalm 32:8|Psalm 34:8|Psalm 34:18|Psalm 37:4-5|Psalm 40:1-2|Psalm 42:1|Psalm 46:1|Psalm 46:10|Psalm 51:10|Psalm 55:22|Psalm 56:3|Psalm 62:1-2|Psalm 63:1|Psalm 73:26|Psalm 84:11|Psalm 86:11|Psalm 90:12|Psalm 91:1-2|Psalm 95:6-7|Psalm 100:4-5|Psalm 103:1-2|Psalm 103:11-12|Psalm 118:24|Psalm 119:11|Psalm 119:105|Psalm 121:1-2|Psalm 126:5|Psalm 130:5|Psalm 133:1|Psalm 136:1|Psalm 139:13-14|Psalm 139:23-24|Psalm 143:8|Psalm 145:18|Psalm 147:3|Proverbs 3:5-6|Proverbs 4:23|Proverbs 9:10|Proverbs 15:1|Proverbs 16:3|Proverbs 16:9|Proverbs 17:17|Proverbs 18:10|Proverbs 27:17|Ecclesiastes 3:1|Ecclesiastes 3:11|Isaiah 6:8|Isaiah 9:6|Isaiah 26:3|Isaiah 30:15|Isaiah 40:8|Isaiah 40:28-29|Isaiah 40:31|Isaiah 41:10|Isaiah 43:1-2|Isaiah 53:5|Isaiah 55:8-9|Isaiah 61:1|Jeremiah 17:7-8|Jeremiah 29:11|Jeremiah 31:3|Lamentations 3:22-23|Ezekiel 36:26|Daniel 2:20-21|Hosea 6:3|Joel 2:13|Micah 6:8|Micah 7:18|Nahum 1:7|Habakkuk 3:17-18|Zephaniah 3:17|Zechariah 4:6|Malachi 3:6|Matthew 5:3-4|Matthew 5:6|Matthew 5:14-16|Matthew 6:9-10|Matthew 6:33|Matthew 7:7-8|Matthew 11:28-30|Matthew 16:24-25|Matthew 22:37-39|Matthew 28:19-20|Mark 9:24|Mark 10:45|Mark 12:30|Luke 1:37|Luke 2:10-11|Luke 6:27-28|Luke 9:23|Luke 12:32|Luke 15:7|Luke 19:10|John 1:1|John 1:14|John 3:16-17|John 6:35|John 8:12|John 8:31-32|John 10:10-11|John 11:25-26|John 13:34-35|John 14:6|John 14:27|John 15:5|John 16:33|John 17:3|John 20:29|Acts 1:8|Acts 4:12|Acts 17:27-28|Romans 1:16|Romans 5:1|Romans 5:8|Romans 6:23|Romans 8:1|Romans 8:26|Romans 8:28|Romans 8:38-39|Romans 10:9|Romans 11:33|Romans 12:1-2|Romans 12:12|Romans 15:13|1 Corinthians 1:18|1 Corinthians 10:13|1 Corinthians 10:31|1 Corinthians 13:4-7|1 Corinthians 13:13|1 Corinthians 15:57-58|1 Corinthians 16:13-14|2 Corinthians 1:3-4|2 Corinthians 4:16-18|2 Corinthians 5:7|2 Corinthians 5:17|2 Corinthians 5:21|2 Corinthians 9:8|2 Corinthians 12:9|Galatians 2:20|Galatians 5:1|Galatians 5:22-23|Galatians 6:2|Galatians 6:9|Ephesians 1:7|Ephesians 2:8-10|Ephesians 3:16-17|Ephesians 3:20-21|Ephesians 4:2-3|Ephesians 4:32|Ephesians 6:10-11|Philippians 1:6|Philippians 1:21|Philippians 2:3-4|Philippians 3:13-14|Philippians 4:4-5|Philippians 4:6-7|Philippians 4:8|Philippians 4:13|Philippians 4:19|Colossians 1:15-17|Colossians 3:2|Colossians 3:12-13|Colossians 3:16|Colossians 3:23-24|1 Thessalonians 5:16-18|2 Thessalonians 3:3|1 Timothy 1:15|1 Timothy 2:5|1 Timothy 6:6-7|2 Timothy 1:7|2 Timothy 2:15|2 Timothy 3:16-17|Titus 3:5|Hebrews 1:1-2|Hebrews 4:12|Hebrews 4:15-16|Hebrews 10:23-25|Hebrews 11:1|Hebrews 12:1-2|Hebrews 13:5|Hebrews 13:8|James 1:2-4|James 1:5|James 1:17|James 1:22|James 4:8|James 5:16|1 Peter 1:3|1 Peter 2:9|1 Peter 3:15|1 Peter 5:6-7|2 Peter 1:3|2 Peter 3:9|1 John 1:9|1 John 3:1|1 John 4:7-8|1 John 4:18-19|1 John 5:14|Jude 1:24-25|Revelation 1:8|Revelation 3:20|Revelation 4:11|Revelation 21:3-4|Revelation 22:20`.split('|');
/** The passage for a day, counted in days since 1970. */
export const verseFor = day => VERSES[(day % VERSES.length + VERSES.length) % VERSES.length];
export const verseList = VERSES;
/** Quoted text without a quotation mark at its start or end whose partner stands in another verse. */
export function whole(t) {
  t = t.trim(); const n = c => t.split(c).length - 1;
  if (n('“') > n('”') && t.startsWith('“')) t = t.slice(1); else if (n('”') > n('“') && /”$/.test(t)) t = t.slice(0, -1);
  return t;
}

/** Every tool, by what it is for. */
export const GROUPS = [
  ['Words', [['word', 'What a word meant, and why it was translated so'], ['lexicon', 'Every word of the chapter in one table'], ['senses', 'Greek and Hebrew words grouped by what they mean'], ['search', 'Find a word, a phrase or a form of grammar']]],
  ['The passage', [['guided', 'Three steps: what it says, what it means, how to live it'], ['guide', 'What the chapter is about, with an outline'], ['verse', 'One verse word by word, and in other translations'], ['comment', 'Notes by commentators, verse by verse'], ['fathers', 'What Augustine, Chrysostom and others said about it'], ['spurgeon', 'What Spurgeon preached on it'], ['confessions', 'Which confessions and catechisms cite it, and what for'], ['hard', 'Verses that seem to disagree, and how Christians answer'], ['xref', 'Other verses that belong with this one'], ['sentence', 'Every sentence taken apart: what each part does'], ['ancient', 'The Greek Old Testament and the Latin Vulgate'], ['speakers', 'Who says what, and to whom'], ['quotes', 'Where the New Testament uses the Old'], ['gospels', 'The same event told by each Gospel'], ['diagram', 'Lay out the flow of thought, line by line'], ['manuscripts', 'Where the old copies are not the same']]],
  ['People and subjects', [['atlas', 'Maps, family trees and a timeline'], ['subjects', 'A page for each subject, person and place']]],
  ['Your work', [['plans', 'Reading plans, and verses to learn by heart'], ['notes', 'Write, sort into folders, and link to verses and to each other'], ['study', 'Put a study together, then print or save it'], ['sermons', 'Plan a year, with illustrations and questions'], ['courses', 'Short lessons with a question at the end'], ['books', 'Your own documents and printed books']]],
];

export default function home(app) {
  const { h, $, S, T, data, icon, VIEWS } = app, page = $('#home'), desk = $('#desk'), button = $('#homebtn');
  const today = () => { const d = new Date(); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
  const named = (n, o) => new Date(n * DAY).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });
  const ago = t => { const n = today() - Math.round((t - new Date(t).getTimezoneOffset() * 6e4 - DAY / 2) / DAY); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 7 ? `${n} days ago` : `on ${new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`; };
  let open = false, run = 0;

  app.home = on => {
    if (on === open) return;
    if (on) app.notesPage.shut(); open = on; page.hidden = !on; desk.classList.toggle('athome', on); button.setAttribute('aria-pressed', String(on));
    if (on) { app.markVerse(); draw(); page.scrollTop = 0; page.focus({ preventScroll: true }); }
  };
  /** Brings the page up to date after something on it changed. */
  app.homeAgain = () => { if (open) draw(); };
  button.onclick = () => app.home(!open);
  addEventListener('keydown', e => { if (e.altKey && e.key === 'Home') { e.preventDefault(); app.home(!open); } else if (open && e.key === 'Escape' && !$('#dialog').open) app.home(false); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') app.homeAgain(); }); // the day may have changed

  const use = k => { if (k === 'notes') { app.notesPage.begin(); return app.notesPage.show(); } app.home(false); app.show(k); };
  const card = (title, ...kids) => h('section.homecard', h('h2', title), kids);
  const item = (label, title, about, act) => h('button.left', { onclick: act }, h('span', label), h('b', title), about ? h('small', about) : null);

  async function verse(box) {
    const ref = verseFor(today()), r = T.parseRef(ref), a = T.vid(r.b, r.c, r.v), z = T.vid(r.b, r.c, r.end || r.v), own = S.set.version, ver = own !== 'ESV' && app.versions().some(x => x.id === own) ? own : 'BSB';
    const put = (vs, v) => box.replaceChildren(h('blockquote', whole(vs.map(x => x[1]).join(' '))), h('div.row', h('button.link', { onclick: () => app.go(r.b, r.c, r.v, r.end) }, `${T.refName(a, z > a ? z : 0)}`), h('span.quiet', app.label(v))));
    let vs = await app.passage(a, z, ver).catch(() => []), v = ver; if (!vs.length) { vs = await app.passage(a, z, 'BSB'); v = 'BSB'; } put(vs, v);
  }
  function reading() {
    const t = app.todaysReading();
    if (!t) return card('Today’s reading', h('p.quiet', 'A plan gives you a few chapters for each day and keeps your place.'), h('button.btn.plain', { onclick: () => { app.openPlans('read'); app.home(false); } }, 'Choose a reading plan'));
    return card('Today’s reading', h('p.quiet', t.note), t.list.length ? h('div.homereads', t.list.map(r => h('div.reading', h('input', { type: 'checkbox', checked: r.done, 'aria-label': `${r.name} read`, onchange: e => { r.set(e.target.checked); draw(); } }), h('button.link', { onclick: r.go }, r.name), h('span.quiet', r.time)))) : null,
      h('button.link', { onclick: () => { app.openPlans('read'); app.home(false); } }, t.behind ? `See the plan, ${t.behind} ${t.behind === 1 ? 'day' : 'days'} behind` : 'See the whole plan'));
  }
  function review() {
    const { due, all, next } = app.toReview();
    if (!all) return card('Verses to review', h('p.quiet', 'To learn a verse by heart, choose its number in the text, then Learn. It comes back here when it is time to review it.'));
    if (!due.length) return card('Verses to review', h('p', 'Nothing is due today.'), h('p.quiet', `You are learning ${all} ${all === 1 ? 'passage' : 'passages'}. The next one is due ${next}.`));
    return card('Verses to review', h('p', due.slice(0, 5).join(', ') + (due.length > 5 ? ` and ${due.length - 5} more` : '')), h('button.btn', { onclick: () => app.reviewDue() }, due.length === 1 ? 'Review 1 passage' : `Review ${due.length} passages`));
  }
  async function left() {
    const study = [...S.studies].sort((a, b) => (b.updated || 0) - (a.updated || 0))[0], [course, sermon] = await Promise.all([app.nextLesson().catch(() => null), app.nextSermon()]), steps = app.nextGuided(), out = [];
    if (steps) out.push(item('Guided study', steps.title, steps.about, () => { app.home(false); steps.open(); }));
    if (study) out.push(item('Study', study.title, `Last changed ${ago(study.updated)}`, () => { app.home(false); app.openStudy(study.id); }));
    if (sermon) out.push(item('Next sermon or lesson', sermon.title, sermon.when, () => { app.home(false); sermon.open(); }));
    if (course) out.push(item('Course', course.title, course.about, () => { app.home(false); course.open(); }));
    return card('Where you left off', out.length ? h('div.lefts', out) : [h('p.quiet', 'Studies, sermons and courses you begin will wait for you here.'), h('div.row', h('button.btn.plain', { onclick: () => use('study') }, 'Begin a study'), h('button.btn.plain', { onclick: () => use('courses') }, 'See the courses'))]);
  }
  function notes() {
    const l = [...S.notes].sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 3), go = id => { app.notesPage.begin(); app.notesPage.show(id); };
    const box = card('Notes', l.length ? h('div.lefts.across', l.map(n => item(n.folder || (n.ref ? 'On a verse' : 'Note'), app.noteTitle(n), n.updated ? `Last changed ${ago(n.updated)}` : app.noteText(n).slice(0, 60), () => go(n.id)))) : h('p.quiet', 'Write what you see, sort it into folders, and link it to verses and to other notes.'),
      h('div.row', h('button.btn', { onclick: () => go('') }, l.length ? `Open all ${S.notes.length > 1 ? S.notes.length + ' ' : ''}notes` : 'Open Notes'), h('button.btn.plain', { onclick: () => { go(''); app.newNote(); } }, 'New note'))); box.classList.add('both'); return box;
  }
  async function draw() {
    const n = ++run, d = today(), quote = h('div.dayverse'), [guide, work] = await Promise.all([data('guide.json').catch(() => null), left()]); if (n !== run) return;
    const title = guide?.[S.b]?.c?.[S.c]?.[0], at = page.scrollTop, had = page.querySelector('.dayverse[data-day]'), names = app.toolNames(), focus = page.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : '';
    const tools = GROUPS.map(([name, list]) => h('section', h('h3', name), h('div.toollist', list.filter(([k]) => VIEWS[k] && !app.hides(k)).map(([k, about]) => h('button', { onclick: () => use(k) }, h('b', names[k]), h('span', about))))));
    page.replaceChildren(h('div.homein', h('header', h('h1', named(d, { weekday: 'long', month: 'long', day: 'numeric' })), +had?.dataset.day === d ? had : quote),
      h('div.homecards', h('section.homecard.go', h('h2', 'Continue reading'), h('p.where', T.refName({ b: S.b, c: S.c, v: S.v })), title ? h('p.quiet', title) : null, h('div.row', h('button.btn', { onclick: () => app.home(false) }, 'Continue'), app.canListen?.() ? h('button.btn.plain', { onclick: () => { app.home(false); app.listen(); } }, icon('audio'), 'Listen') : null)), reading(), notes(), review(), work),
      h('div.hometools', h('h2', 'Tools'), h('div.toolgroups', tools))));
    page.scrollTop = at; if (focus) page.querySelector(`[aria-label="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    if (quote.isConnected) { quote.dataset.day = d; verse(quote).catch(() => quote.remove()); }
  }
}
