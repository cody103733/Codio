// The offline map: two relief pictures in the Mercator projection, with places drawn on top.
// One unit is one pixel of the overview picture. The detailed picture of the Holy Land is eight times finer.

const Z = 128 * 256; // the world's width at the overview's scale
const project = (lon, lat) => [(lon + 180) / 360 * Z, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * Z];
const WIDE = { src: 'map/near-east.webp', at: project(8.5, 45.5), w: 4096, h: 2657 }, NEAR = { src: 'map/holy-land.webp', at: project(33.7, 34.1), w: 2476 / 8, h: 4194 / 8 };
const pictures = new Map();
const picture = src => { if (!pictures.has(src)) { const i = new Image(); i.src = src; pictures.set(src, i.decode().then(() => i)); } return pictures.get(src); };
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/** onpick(place) is called when a place is clicked. */
export function createMap(app, { label, onpick, tall }) {
  const { h, iconBtn } = app;
  const canvas = h('canvas', { role: 'img', 'aria-label': label }), el = h('div.map' + (tall ? '.tall' : ''), canvas, h('div.zoom', iconBtn('plus', 'Zoom in', () => zoom(1.6)), iconBtn('minus', 'Zoom out', () => zoom(1 / 1.6))), h('div.maphint'));
  const g = canvas.getContext('2d'), imgs = {};
  let W = 0, H = 0, cx = project(35.2, 32)[0], cy = project(35.2, 32)[1], s = 2, places = [], routes = [], picked = null, hits = [], frame = 0, want = null, hover = null;
  const draw = () => { frame ||= requestAnimationFrame(paint); };
  for (const [k, p] of [['wide', WIDE], ['near', NEAR]]) picture(p.src).then(i => { imgs[k] = i; draw(); }, () => { el.lastChild.textContent = 'The map picture could not be loaded.'; });
  const toScreen = (x, y) => [(x - cx) * s + W / 2, (y - cy) * s + H / 2];
  function hold() {
    s = Math.max(Math.max(W / WIDE.w, H / WIDE.h), Math.min(s, 22));
    cx = Math.max(WIDE.at[0] + W / 2 / s, Math.min(WIDE.at[0] + WIDE.w - W / 2 / s, cx)); cy = Math.max(WIDE.at[1] + H / 2 / s, Math.min(WIDE.at[1] + WIDE.h - H / 2 / s, cy));
  }
  function zoom(f, x = W / 2, y = H / 2) { const wx = cx + (x - W / 2) / s, wy = cy + (y - H / 2) / s; s *= f; hold(); cx = wx - (x - W / 2) / s; cy = wy - (y - H / 2) / s; hold(); draw(); }
  function fit(points, closest = 5) {
    if (!points.length) return;
    if (!W) { want = [points, closest]; return; }
    const ps = points.map(p => project(p.lon, p.lat)), x = ps.map(p => p[0]), y = ps.map(p => p[1]), x0 = Math.min(...x), x1 = Math.max(...x), y0 = Math.min(...y), y1 = Math.max(...y);
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2; s = Math.min(closest, (W - 110) / Math.max(x1 - x0, 1), (H - 90) / Math.max(y1 - y0, 1)); hold(); draw();
  }
  function paint() {
    frame = 0; if (!W || !el.isConnected) return;
    const dpr = devicePixelRatio || 1, dark = document.documentElement.dataset.theme === 'dark', ink = dark ? '#f2f5f4' : '#1a2422', halo = dark ? '#0b1211d0' : '#fffef5d8';
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#98bac4'; g.fillRect(0, 0, W, H); g.imageSmoothingQuality = 'high';
    const put = (i, p) => { const [x, y] = toScreen(...p.at); g.drawImage(i, x, y, p.w * s, p.h * s); };
    if (imgs.wide) put(imgs.wide, WIDE);
    if (imgs.near && s > 1.3) { g.globalAlpha = Math.min(1, (s - 1.3) / .5); put(imgs.near, NEAR); g.globalAlpha = 1; }
    if (dark) { g.fillStyle = '#0a1614a6'; g.fillRect(0, 0, W, H); }
    for (const r of routes) {
      g.lineWidth = 3; g.lineJoin = 'round'; g.strokeStyle = dark ? '#f0b45c' : '#a3401a'; g.setLineDash([7, 5]); g.beginPath();
      r.forEach((p, i) => { const [x, y] = toScreen(...project(p.lon, p.lat)); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); g.setLineDash([]);
    }
    hits = []; const taken = [], order = [...places].sort((a, b) => (b === picked) - (a === picked) || (b.stop ? 1 : 0) - (a.stop ? 1 : 0) || b.weight - a.weight);
    const free = r => !taken.some(t => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]);
    const words = [];
    for (const p of order) {
      const [x, y] = toScreen(...project(p.lon, p.lat)); if (x < -60 || y < -20 || x > W + 60 || y > H + 20) continue;
      const on = p === picked, area = p.area && !on;
      if (!area) {
        g.beginPath(); g.arc(x, y, on ? 7 : 4.5, 0, 7); g.lineWidth = 2; g.fillStyle = on ? '#f4c65a' : p.sure ? (dark ? '#7cc9c0' : '#0f5c56') : halo; g.strokeStyle = on ? '#3a2a05' : p.sure ? halo : (dark ? '#7cc9c0' : '#0f5c56'); g.fill(); g.stroke();
        taken.push([x - 5, y - 5, x + 5, y + 5]);
      }
      hits.push([x, y, p]);
      const name = p.stop ? `${p.stop}. ${p.name}` : p.name;
      g.font = `${on ? 700 : 600} ${area ? 'italic ' : ''}${on ? 15 : 13}px Figtree, Hebrew, sans-serif`; const w = g.measureText(name).width, t = on ? 9 : 7;
      const spots = area ? [[x - w / 2, y + 4]] : [[x + 10, y + 4], [x - w - 10, y + 4], [x - w / 2, y - 11], [x - w / 2, y + 20]];
      for (const [a, b] of spots) { const r = [a - 2, b - t - 4, a + w + 2, b + 5]; if (on || free(r)) { taken.push(r); words.push([name, a, b, g.font, area]); break; } }
    }
    g.lineJoin = 'round';
    for (const [t, x, y, font, area] of words.reverse()) { g.font = font; g.strokeStyle = halo; g.lineWidth = 3.5; g.strokeText(t, x, y); g.fillStyle = area ? (dark ? '#cfd8c8' : '#574a2a') : ink; g.fillText(t, x, y); }
    // a scale bar in kilometers and miles
    const km = 40075 * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * cy / Z)))) / Z / s, n = [5, 10, 20, 50, 100, 200, 500, 1000].filter(k => k / km < 130).pop() || 5;
    g.strokeStyle = ink; g.lineWidth = 2; g.beginPath(); g.moveTo(12, H - 18); g.lineTo(12, H - 12); g.lineTo(12 + n / km, H - 12); g.lineTo(12 + n / km, H - 18); g.stroke();
    g.font = '600 11.5px Figtree, sans-serif'; g.strokeStyle = halo; g.lineWidth = 3; const bar = `${n} km, ${Math.round(n * .621)} miles`; g.strokeText(bar, 18, H - 18); g.fillStyle = ink; g.fillText(bar, 18, H - 18);
  }
  const near = e => { const b = canvas.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; return hits.map(q => [Math.hypot(q[0] - x, q[1] - y), q[2]]).filter(q => q[0] < 16).sort((a, b) => a[0] - b[0])[0]?.[1]; };
  const down = new Map(); let moved = 0, gap = 0;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); down.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; gap = 0; });
  canvas.addEventListener('pointermove', e => {
    if (!down.has(e.pointerId)) { const p = near(e); if (p !== hover) { hover = p; canvas.style.cursor = p ? 'pointer' : 'grab'; canvas.title = p ? p.name : ''; } return; }
    const [x, y] = down.get(e.pointerId), dx = e.clientX - x, dy = e.clientY - y; down.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
    if (down.size === 2) { const [a, b] = [...down.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), r = canvas.getBoundingClientRect(); if (gap) zoom(d / gap, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top); gap = d; }
    else { cx -= dx / s; cy -= dy / s; hold(); draw(); }
  });
  const up = e => { if (down.delete(e.pointerId) && moved < 6 && e.type === 'pointerup') { const p = near(e); if (p) onpick?.(p); } };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', e => { e.preventDefault(); const r = canvas.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * (e.deltaMode ? .05 : .0016)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  canvas.addEventListener('dblclick', e => { const r = canvas.getBoundingClientRect(); zoom(2, e.clientX - r.left, e.clientY - r.top); });
  new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1; if (!r.width) return;
    W = r.width; H = r.height; canvas.width = W * dpr; canvas.height = H * dpr; if (want) { const w = want; want = null; fit(...w); } else { hold(); paint(); }
  }).observe(canvas);
  new MutationObserver(draw).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return { el, fit, redraw: draw,
    set(list, lines = []) { places = list; routes = lines; picked = null; draw(); },
    pick(p, closest) { picked = p; if (p && closest) fit([p], closest); else draw(); } };
}
