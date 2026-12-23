// Short courses with readings, something to try in Lantern, and a question at the end of each lesson.

export default function courses(app) {
  const { h, S, T, data, empty, VIEWS } = app, C = { course: '', lesson: -1, picked: null }, again = () => app.refresh('courses');
  const TRY = { word: 'the Word tab', guide: 'the Guide', atlas: 'People and places', find: 'Search', study: 'the Study builder', subjects: 'Subjects from A to Z', senses: 'Words by meaning', diagram: 'Passage diagram', quotes: 'Old Testament in the New', manuscripts: 'Manuscript differences', gospels: 'Gospels side by side', sermons: 'Sermons and teaching', timeline: 'the timeline' }, VIEW = { find: 'search', timeline: 'atlas' };
  const done = (c, i) => S.courses[c.id]?.done?.[i], count = c => c.lessons.filter((_, i) => done(c, i)).length;
  const finish = (c, i, on) => { const mine = S.courses[c.id] ||= { done: {} }; on ? mine.done[i] = Date.now() : delete mine.done[i]; app.save('courses'); };
  const open = (id, i) => { Object.assign(C, { course: id, lesson: i, picked: null }); again(); };
  const lines = text => { const out = []; for (const l of text) if (l.startsWith('- ')) { if (out.at(-1)?.tagName !== 'UL') out.push(h('ul')); out.at(-1).append(h('li', l.slice(2))); } else out.push(h('p', l)); return out; };
  /** The answers in an order that looks mixed but is the same each time. */
  const order = (c, i, n) => { let x = [...c.id].reduce((a, ch) => a + ch.charCodeAt(0), i * 7); const l = [...Array(n).keys()]; for (let k = n - 1; k > 0; k--) { x = (x * 31 + 17) % 1009; const j = x % (k + 1); [l[k], l[j]] = [l[j], l[k]]; } return l; };
  const bar = c => h('div.doneline', { role: 'progressbar', 'aria-label': 'Lessons finished', 'aria-valuemin': 0, 'aria-valuemax': c.lessons.length, 'aria-valuenow': count(c) }, h('i', { style: `width:${count(c) / c.lessons.length * 100}%` }));

  function lesson(c, i) {
    const l = c.lessons[i], q = l.q, last = i === c.lessons.length - 1;
    const answers = h('div.answers', order(c, i, q.answers.length).map(k => h('button' + (C.picked === null ? '' : k === 0 ? '.right' : k === C.picked ? '.wrong' : ''), { onclick: () => { C.picked = k; if (k === 0) finish(c, i, true); again(); }, 'aria-pressed': String(C.picked === k) }, q.answers[k])));
    return [h('button.link', { onclick: () => open(c.id, -1) }, `All lessons in ${c.title}`), h('div', h('p.quiet', `Lesson ${i + 1} of ${c.lessons.length}`), h('h3.gloss.big', l.title)),
      h('div', h('div.sub', 'Read first'), h('div.row', l.read.map(([a, z, name]) => { const r = T.unvid(a); return h('button.chip', { onclick: () => app.go(r.b, r.c, z ? r.v : 0) }, name); }))),
      h('div.prose.longread', lines(l.text)),
      h('div.card', h('b', 'Try it in Lantern'), h('p', { style: 'margin:4px 0' }, l.try), TRY[l.tool] ? h('button.link', { onclick: () => { app.reveal?.(); app.show(VIEW[l.tool] || l.tool); } }, `Open ${TRY[l.tool]}`) : null),
      h('div', h('div.sub', 'Check yourself'), h('p', q.ask), answers, C.picked === null ? null : h('p', { role: 'status' }, h('b', C.picked ? 'Not quite. ' : 'Yes. '), q.why)),
      h('div.row', done(c, i) ? h('span.quiet', 'Finished ', h('button.link', { onclick: () => { finish(c, i, false); C.picked = null; again(); } }, 'Mark as not finished')) : h('button.btn.plain', { onclick: () => { finish(c, i, true); again(); } }, 'Mark as finished'), last ? null : h('button.btn', { onclick: () => open(c.id, i + 1) }, 'Next lesson'))];
  }
  /** The next lesson of the course worked on last, for the home page. */
  app.nextLesson = async () => {
    const all = await data('courses.json') || [], last = c => Math.max(0, ...Object.values(S.courses[c.id]?.done || {}));
    const c = all.filter(c => last(c) && count(c) < c.lessons.length).sort((a, b) => last(b) - last(a))[0]; if (!c) return null;
    const i = c.lessons.findIndex((_, i) => !done(c, i)); return { title: c.lessons[i].title, about: `${c.title}, lesson ${i + 1} of ${c.lessons.length}`, open: () => { app.show('courses'); open(c.id, i); } };
  };
  VIEWS.courses = async () => {
    const all = await data('courses.json'); if (!all) return empty('The courses are missing from Lantern’s data folder.');
    const c = all.find(x => x.id === C.course), credit = h('p.quiet', 'The courses were written for Lantern by Claude, an AI, and have not been checked by a scholar.');
    if (c && C.lesson >= 0) return [...lesson(c, C.lesson), credit];
    if (c) return [h('button.link', { onclick: () => open('', -1) }, 'All courses'), h('div', h('h3.gloss.big', c.title), h('p.quiet', c.about)), bar(c), h('ol.outline.lessons', c.lessons.map((l, i) => h('li', h('button', { onclick: () => open(c.id, i) }, h('span', done(c, i) ? '✓' : `${i + 1}`), l.title, done(c, i) ? h('span.sr', ' (finished)') : null)))), credit];
    return [h('p.quiet', 'Each lesson takes about ten minutes with its readings. Your progress is saved with your notes.'), ...all.map(c => { const n = count(c), next = c.lessons.findIndex((_, i) => !done(c, i)); return h('div.card', h('button.link', { onclick: () => open(c.id, -1) }, h('b', c.title)), h('p', { style: 'margin:4px 0' }, c.about), bar(c), h('div.row', h('span.quiet', { style: 'flex:1' }, `${n} of ${c.lessons.length} finished`), next < 0 ? null : h('button.btn' + (n ? '' : '.plain'), { onclick: () => open(c.id, next) }, n ? 'Continue' : 'Start'))); }), credit];
  };
}
