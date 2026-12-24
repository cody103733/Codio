// People and places: the map, family pages and the timeline.
import { createMap } from './map.js';
import { TIMELINE, LANES, ROUTES, BOOK_YEAR, year, span, personOf } from './timeline.js';

const TIMES = { 'before the Flood': 'before the flood, which the Bible does not date', Patriarchs: 'in the time of the patriarchs, roughly 2100 to 1700 BC', 'Egypt and Wilderness': 'in the time of Egypt and the wilderness, up to about 1400 or 1230 BC', Conquest: 'in the time of Joshua', 'before Israel’s Monarchy': 'before Israel had kings, up to about 1050 BC', "before Israel's Monarchy": 'before Israel had kings, up to about 1050 BC', 'United Monarchy': 'in the time of Saul, David and Solomon, about 1050 to 930 BC', 'Divided Monarchy': 'in the time of the two kingdoms, about 930 to 586 BC', 'Exile and Return': 'in the time of the exile and return, about 600 to 400 BC', 'New Testament': 'in New Testament times, about 5 BC to AD 100' };
const AREA = new Set(['region', 'people group', 'body of water', 'natural area', 'mountain range', 'island', 'river', 'valley']);
const KIND = { settlement: 'town', special: 'place' };

export default function atlas(app) {
  const { h, $, S, T, api, data, empty, icon, iconBtn, hit, VIEWS } = app;
  const A = app.A = { mode: 'places', place: null, person: '', route: -1, scope: 'chapter', when: null, zoom: 1 };
  let ready;
  /** Loads people and places once and numbers them. */
  const load = () => ready ||= Promise.all([data('people.json'), data('places.json')]).then(([people, places]) => {
    places = (places || []).map((p, id) => ({ id, name: p.n, kind: p.k, v: p.v, sites: p.at, lon: p.at[0]?.[0], lat: p.at[0]?.[1], score: p.at[0]?.[2] || 0, sure: (p.at[0]?.[2] || 0) >= 500 && !p.u, unknown: !!p.u, area: AREA.has(p.k), weight: p.v.length, strong: p.s || [], text: p.d || '' }));
    const by = new Map();
    for (const [id, p] of Object.entries(people || {})) for (const s of p.s || []) (by.get(s) || by.set(s, {}).get(s)).person ||= id;
    for (const p of places) for (const s of p.strong) { const x = by.get(s) || by.set(s, {}).get(s); if (!x.place || p.weight > x.place.weight) x.place = p; }
    return { people: people || {}, places, by };
  });
  app.atlas = load;
  const inScope = v => A.scope === 'book' ? Math.floor(v / 1e6) === S.b : Math.floor(v / 1000) === S.b * 1000 + S.c;
  const scopeName = () => A.scope === 'book' ? S.books[S.b - 1].name : app.chapterName([S.b, S.c]);
  const open = (o, wide) => { Object.assign(A, o); if ($('#dialog').open && $('#dialog').classList.contains('wide')) return wide ? fullView() : drawFull(); app.show('atlas'); app.refresh('atlas'); };
  app.openPlace = p => open({ mode: 'places', place: p, route: -1 });
  app.openPerson = id => open({ mode: 'people', person: id });
  /** Chips that lead from a clicked name to its map or family page. */
  app.nameLinks = async code => {
    const { by, people } = await load(), x = by.get(code); if (!x) return null;
    return h('div.row', x.place ? h('button.chip', { onclick: () => app.openPlace(x.place) }, 'Show on the map') : null, x.person || x.place ? h('button.chip', { onclick: () => x.person ? app.openSubject(people[x.person].n, 'person', x.person) : app.openSubject(x.place.name, 'place', x.place.id) }, 'Subject page') : null, x.person ? h('button.chip', { onclick: () => app.openPerson(x.person) }, 'Family and dates') : null);
  };
  /** The people and places of a chapter, most often named first. */
  app.namesIn = async (b, c) => {
    const { people, places } = await load(), here = v => Math.floor(v / 1000) === b * 1000 + c, n = l => l?.filter(here).length || 0;
    return { people: Object.entries(people).map(([id, p]) => [id, p, n(p.v)]).filter(x => x[2] && !/^(God|Israel|Judah)$/.test(x[1].n)).sort((a, b) => b[2] - a[2]), places: places.map(p => [p, n(p.v)]).filter(x => x[1]).sort((a, b) => b[1] - a[1]) };
  };

  // ---------- the panel
  const seg = again => h('div.seg.fill', [['places', 'Map'], ['people', 'People'], ['time', 'Timeline']].map(([k, n]) => h('button', { 'aria-pressed': String(A.mode === k), onclick: () => { A.mode = k; again(); } }, n)));
  const body = (tall, again) => A.mode === 'places' ? placesView(tall, again) : A.mode === 'people' ? peopleView(tall, again) : timeView(tall);
  let last = '';
  VIEWS.atlas = async () => { if (last !== `${S.b}.${S.c}`) { last = `${S.b}.${S.c}`; A.when = null; } const again = () => app.refresh('atlas'); return [h('div.row', { style: 'flex-wrap:nowrap' }, seg(again), iconBtn('wide', 'Open in a large window', () => fullView())), await body(false, again)]; };
  let full;
  const drawFull = async () => { const kids = await body(true, drawFull); full.replaceChildren(seg(drawFull), ...[kids].flat(3).filter(Boolean)); };
  const fullView = async () => { full = h('div.full'); app.dialog('People and places', full).classList.add('wide'); await drawFull(); };

  // ---------- finding by name
  function finder(all, name, pick, hint) {
    const q = h('input.field', { placeholder: hint, 'aria-label': hint, oninput: () => {
      const t = q.value.trim().toLowerCase(); if (!t) return list.replaceChildren();
      const exact = x => +(name(x)[0].toLowerCase() === t), often = x => (x.v || x[1]?.v || []).length, hits = all.filter(x => name(x).some(n => n.toLowerCase().startsWith(t))).sort((a, b) => exact(b) - exact(a) || often(b) - often(a)).slice(0, 12);
      list.replaceChildren(...(hits.length ? hits.map(pick) : [empty('No name starts with these letters.')]));
    } }), list = h('div.found');
    return h('div', q, list);
  }
  const verses = ids => {
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'), box = h('div', h('div.sub', `Named in ${ids.length.toLocaleString('en-US')} ${ids.length === 1 ? 'verse' : 'verses'}`), list, h('p', { style: 'margin-top:12px' }, more)); let n = 0;
    const next = async () => { const part = ids.slice(n, n += 12); more.hidden = n >= ids.length; if (part.length) list.append(...(await api(`/api/verses?v=${app.quoted()}&ids=${part}`)).map(v => hit(v))); };
    more.onclick = next; next(); return box;
  };

  // ---------- places
  async function placesView(tall, again) {
    const { places } = await load(), route = ROUTES[A.route], here = places.filter(p => p.v.some(inScope));
    const stops = route && route.stops.map(([n, v]) => places.find(p => p.name === n && p.v.includes(v))).filter(p => p?.lon !== undefined);
    let shown = (route ? [...new Set(stops)] : A.scope === 'all' ? places : here).filter(p => p.lon !== undefined).map(p => { p.stop = route ? stops.indexOf(p) + 1 : 0; return p; });
    if (A.place && A.place.lon !== undefined && !shown.includes(A.place)) { A.place.stop = 0; shown = [...shown, A.place]; }
    const map = createMap(app, { tall, label: 'Map of Bible lands. The list beside it names the same places.', onpick: p => { A.place = p; again(); } });
    map.set(shown, route ? [stops] : []);
    if (A.place?.lon !== undefined) { map.pick(A.place); map.fit(A.place.area ? [A.place] : shown.length > 1 && !route && A.scope !== 'all' ? nearest(A.place, shown) : [A.place], A.place.area ? 2.5 : 6); }
    else if (shown.length) map.fit(A.scope === 'all' && !route ? [{ lon: 34.3, lat: 31 }, { lon: 36, lat: 33.3 }] : core(shown)); else map.fit([{ lon: 34.3, lat: 31 }, { lon: 36, lat: 33.3 }]);
    const which = h('select.field', { 'aria-label': 'What the map shows', onchange: () => { const v = which.value; A.place = null; if (v[0] === 'r') A.route = +v.slice(1); else { A.route = -1; A.scope = v; } again(); } },
      h('option', { value: 'chapter', selected: !route && A.scope === 'chapter' }, `Places in ${app.chapterName([S.b, S.c])}`), h('option', { value: 'book', selected: !route && A.scope === 'book' }, `Places in ${S.books[S.b - 1].name}`), h('option', { value: 'all', selected: !route && A.scope === 'all' }, 'Every place in the Bible'),
      h('optgroup', { label: 'Journeys' }, ROUTES.map((r, i) => h('option', { value: 'r' + i, selected: A.route === i }, r.name))));
    const row = p => h('button.found-row', { 'aria-pressed': String(p === A.place), onclick: () => { A.place = p; again(); } }, h('b', p.stop ? `${p.stop}. ${p.name}` : p.name), h('span.quiet', p.lon === undefined ? 'site unknown' : p.sure ? KIND[p.kind] || p.kind : `${KIND[p.kind] || p.kind}, site uncertain`));
    const list = route ? h('div', h('p.quiet', `${route.refs}. The lines join the stops and do not show the exact roads.`), h('div.found', stops.map((p, i) => { p.stop = i + 1; const r = row(p); return r; })))
      : A.scope === 'all' ? empty('Zoom in to see more names. Filled dots are sites most scholars agree on, and open dots are uncertain.') : here.length ? h('div.found', here.sort((a, b) => b.v.filter(inScope).length - a.v.filter(inScope).length).map(row)) : empty(`No places are named in ${scopeName()}.`);
    if (route) for (const p of stops) p.stop = stops.indexOf(p) + 1;
    const side = [finder(places, p => [p.name], p => row(p), 'Find any place'), A.place ? placeCard(A.place, again) : null, h('div', h('div.sub', route ? route.name : A.scope === 'all' ? 'About this map' : `In ${scopeName()}`), list)];
    return tall ? h('div.cols', h('div', which, map.el), h('div.side', side)) : [which, map.el, ...side];
  }
  /** Leaves out far places when most lie close together, so that the map opens on the main scene. */
  function core(list) { if (list.length < 4) return list; const mid = k => [...list].map(p => p[k]).sort((a, b) => a - b)[list.length >> 1], x = mid('lon'), y = mid('lat'), d = p => Math.hypot(p.lon - x, p.lat - y), far = list.map(d).sort((a, b) => a - b)[Math.floor(list.length * .75)]; return list.filter(p => d(p) <= Math.max(far * 1.6, .3)); }
  function nearest(p, list) { return [p, ...list.filter(q => q !== p && !q.area).sort((a, b) => Math.hypot(a.lon - p.lon, a.lat - p.lat) - Math.hypot(b.lon - p.lon, b.lat - p.lat)).slice(0, 3).filter(q => Math.hypot(q.lon - p.lon, q.lat - p.lat) < 2)]; }
  function placeCard(p, again) {
    const best = p.sites[0], same = best && best[3].toLowerCase() === p.name.toLowerCase(), told = best && !same ? /^(another|within|in |near|on |at |along|part|about|a |the |somewhere|between)/i.test(best[3]) ? `, ${best[3]}` : `, today ${best[3]}` : '';
    const sure = !best ? 'Nobody knows where this was.' : p.unknown ? `The site is unknown. One suggestion is on the map${told.replace(', today ', ': ').replace(/^, /, ': ')}.` : p.score >= 700 ? `The site is well established${told}.` : p.score >= 300 ? `This is the most likely site${told}.` : `The site is uncertain. The best guess is on the map${told.replace(', today ', ': ').replace(/^, /, ': ')}.`;
    const others = p.sites.slice(1).filter(s => s[2] >= 60 && s[3] !== best[3]);
    const code = p.strong[0]?.replace(/^([HG])0*(\d+).*/, '$1$2');
    return h('div.card', h('div.row', h('h3.gloss', { style: 'flex:1' }, p.name), iconBtn('close', 'Close', () => { A.place = null; again(); })), h('p.quiet', `${(KIND[p.kind] || p.kind).replace(/^./, c => c.toUpperCase())}. ${sure}`), p.text ? [h('p', { style: 'margin-top:8px' }, app.linkify(document.createTextNode(p.text))), app.source({ ai: 'STEPBible’s descriptions of people and places were written by Claude, an AI.' })] : null,
      others.length ? h('p.quiet', { style: 'margin-top:8px' }, `Other suggestions: ${others.map(s => s[3]).join('; ')}.`) : null,
      h('div.row', { style: 'margin:12px 0' }, code && S.gloss?.[code] ? h('button.chip', { onclick: () => leave(() => app.studyStrong(code)) }, 'Study the name') : null, h('button.chip', { onclick: () => leave(() => app.openSubject(p.name, 'place', p.id)) }, 'Everything on this place'), app.addButton?.(() => ({ t: 'place', name: p.name, text: [sure, p.text].filter(Boolean).join(' ') }))), verses(p.v));
  }
  const leave = f => { if ($('#dialog').open) $('#dialog').close(); f(); };

  // ---------- people
  async function peopleView(tall, again) {
    const { people } = await load(), pick = id => { A.person = id; again(); };
    const button = ([id, p]) => h('button.found-row', { onclick: () => pick(id) }, h('b', p.n), h('span.quiet', p.b || p.r || ''));
    const find = finder(Object.entries(people), ([, p]) => [p.n, ...(p.a || [])], button, 'Find any person');
    if (A.person && people[A.person]) return [find, personPage(A.person, people, pick, again)];
    const { people: here } = await app.namesIn(S.b, S.c);
    return [find, h('div', h('div.sub', `In ${app.chapterName([S.b, S.c])}`), here.length ? h('div.found', here.map(button)) : empty('Nobody is named in this chapter.'))];
  }
  function personPage(id, people, pick, again) {
    const p = people[id], when = TIMELINE.find(t => personOf(t, people) === id), she = p.x === 'f', group = p.x === 'g';
    const box = ([k, n, mark = '']) => h('button.kin' + (k === id ? '.me' : people[k]?.x === 'f' ? '.f' : ''), { disabled: !people[k] || k === id, title: people[k]?.b || '', onclick: () => pick(k) }, n, mark.includes('?') ? h('span.quiet', ' (uncertain)') : mark.includes('a') ? h('span.quiet', ' (ancestor)') : '');
    const row = (n, l) => l?.length ? h('div.kinrow', h('span.quiet', n), h('div', l.map(box))) : null;
    const line = []; for (let k = id, seen = new Set([id]); line.length < 80;) { const up = (people[k]?.p || []).find(x => people[x[0]]?.x === 'm'); if (!up || seen.has(up[0])) break; seen.add(up[0]); line.unshift(up); k = up[0]; }
    const parents = p.p || [], kids = p.k || [];
    return h('div.person', h('div.row', h('h3.gloss', { style: 'flex:1' }, p.n), iconBtn('close', 'Back to the list', () => { A.person = ''; again(); })),
      p.a?.length ? h('p.quiet', `Also called ${p.a.join(', ')}`) : null, p.d || p.b ? [h('p', app.linkify(document.createTextNode(p.d || p.b))), app.source({ ai: 'STEPBible’s descriptions of people and places were written by Claude, an AI.' })] : p.r ? h('p.quiet', p.r) : null,
      h('p', { style: 'margin:8px 0' }, when ? [`${when.lane === 'judah' || when.lane === 'israel' ? 'Reigned' : when.lane === 'prophet' ? 'Active' : 'Lived'} about ${span(when)}. `, app.noai() ? '' : when.note, ' '] : p.e && TIMES[p.e] ? `${group ? 'Known' : 'Lived'} ${TIMES[p.e]}. ` : 'The Bible does not say when. ', p.t ? `${p.t}.` : ''),
      h('div.row', { style: 'margin-bottom:14px' }, when ? h('button.chip', { onclick: () => { A.mode = 'time'; A.when = when; again(); } }, 'See on the timeline') : null, h('button.chip', { onclick: () => leave(() => app.openSubject(p.n, 'person', id)) }, `Everything on ${p.n}`), app.addButton?.(() => ({ t: 'person', name: p.n, text: [p.d || p.b, when ? `About ${span(when)}.` : ''].filter(Boolean).join(' ') }))),
      parents.length || kids.length || p.i?.length || p.m?.length ? h('div.tree', row(parents.length > 1 ? 'Parents' : 'Parent', parents), row('Brothers and sisters', p.i), h('div.kinrow.self', h('span.quiet', ''), h('div', box([id, p.n]), p.m?.length ? [h('span.quiet', she ? 'married to' : 'married to'), p.m.map(box)] : null)), row(kids.length === 1 ? 'Child' : 'Children', kids)) : empty('No relatives are named.'),
      line.length > 2 ? h('details', h('summary', `Family line, ${line.length + 1} generations`), h('p.line', [...line, [id, p.n]].map((x, i) => [i ? ', ' : '', x[0] === id ? h('b', x[1]) : h('button.link', { onclick: () => pick(x[0]) }, x[1])]), h('span.quiet', ' From the earliest known ancestor down. The Bible’s lists sometimes skip generations.'))) : null,
      p.v?.length ? verses(p.v) : null);
  }

  // ---------- timeline
  async function timeView(tall) {
    const { people } = await load(), from = -2200, to = 110, info = h('div.card.timeinfo'), box = h('div.time' + (tall ? '.tall' : ''), { tabIndex: 0, role: 'region', 'aria-label': 'Timeline. Scroll sideways to move through time.' });
    const pen = document.createElement('canvas').getContext('2d'); pen.font = '600 13px Figtree, sans-serif';
    const now = BOOK_YEAR[S.b - 1], tell = t => {
      A.when = t; for (const e of box.querySelectorAll('[aria-pressed]')) e.setAttribute('aria-pressed', String(e.t === t));
      const id = personOf(t, people), p = T.unvid(t.ref);
      info.replaceChildren(h('div.row', h('b', { style: 'flex:1' }, t.name), h('span.quiet', `${t.lane === 'judah' || t.lane === 'israel' ? 'reigned ' : ''}about ${span(t)}`)), ...[t.note && !app.noai() ? h('p', t.note) : null, h('div.row', { style: 'margin-top:8px' }, t.ref ? h('button.chip', { onclick: () => leave(() => app.go(p.b, p.c, p.v)) }, `Read ${T.refName(t.ref)}`) : null, id ? h('button.chip', { onclick: () => { A.mode = 'people'; A.person = id; $('#dialog').open ? drawFull() : app.refresh('atlas'); } }, 'Family and verses') : null, app.addButton?.(() => ({ t: 'person', name: t.name, text: `About ${span(t)}. ${app.noai() ? '' : t.note}`.trim() })))].filter(Boolean));
    };
    const draw = center => {
      const px = A.zoom, x = y => (y - from) * px, step = [500, 200, 100, 50, 20, 10, 5].filter(k => k * px >= 70).pop() || 500, inner = h('div', { style: `width:${x(to) + 60}px` }), ticks = h('div.ticks');
      for (let y = Math.ceil(from / step) * step; y <= to; y += step) ticks.append(h('span', { style: `left:${x(y)}px` }, y === 0 ? 'AD 1' : year(y)));
      inner.append(ticks, h('i.now', { style: `left:${x(now)}px`, title: `About where ${S.books[S.b - 1].name} is set` }));
      for (const [lane, name] of LANES) {
        const rows = [], el = h('div.lane.' + lane);
        for (const t of TIMELINE.filter(t => t.lane === lane).sort((a, b) => a.from - b.from)) {
          const a = x(t.from), w = Math.max((t.to - t.from) * px, t.point ? 9 : 5), text = pen.measureText(t.name).width + 14, end = (w < text ? a + w + text : a + w) + 4;
          let r = rows.findIndex(z => z <= a); if (r < 0) r = rows.length; rows[r] = end;
          const b = h('button.t' + (t.point ? '.pt' : w < text ? '.out' : ''), { 'aria-pressed': String(t === A.when), title: `${t.name}, about ${span(t)}`, style: `left:${a}px;top:${r * 25}px;--w:${w}px`, onclick: () => tell(t) }, h('i'), h('span', t.name)); b.t = t; el.append(b);
        }
        el.style.height = rows.length * 25 + 'px'; inner.append(lane === 'era' ? '' : h('div.lanename', name), el);
      }
      box.replaceChildren(inner); requestAnimationFrame(() => { box.scrollLeft = x(center) - box.clientWidth / 2; });
    };
    const middle = () => from + (box.scrollLeft + box.clientWidth / 2) / A.zoom, zoom = f => { const m = middle(); A.zoom = Math.max(.25, Math.min(10, A.zoom * f)); draw(m); };
    box.addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : .8); } }, { passive: false });
    draw(A.when ? A.when.from : now); if (A.when) tell(A.when); else info.append(empty('Choose a name or event. The dotted line marks the time of the book you are reading.'));
    return [h('div.row', h('span.quiet', { style: 'flex:1' }, 'Dates are approximate, above all before David.'), iconBtn('minus', 'Show more years', () => zoom(.6)), iconBtn('plus', 'Show fewer years', () => zoom(1.67))), box, info, app.source({ ai: 'The dates and the notes on them were put together by Claude, an AI, from widely used chronologies.', sorted: 'Claude, an AI, put the dates together from widely used chronologies.' })];
  }
}
