// Where each text comes from: a line under it that names the source, a mark on what an AI wrote, and citations to copy.

/** The works in the library: [who, title, year, the word that joins a place to the title]. */
const WORKS = {
  mhc: ['Matthew Henry', 'An Exposition of the Old and New Testament', '1706–1714'], mhcc: ['Matthew Henry', 'Concise Commentary on the Whole Bible', 'shortened from the edition of 1706–1714'],
  jfb: ['Robert Jamieson, A. R. Fausset and David Brown', 'A Commentary, Critical and Explanatory, on the Old and New Testaments', '1871'], barnes: ['Albert Barnes', 'Notes on the New Testament', '1832–1851'],
  calvincommentaries: ['John Calvin', 'Commentaries', 'Edinburgh: Calvin Translation Society, 1844–1856'], clarke: ['Adam Clarke', 'The Holy Bible, with a Commentary and Critical Notes', '1810–1826'],
  wesley: ['John Wesley', 'Explanatory Notes upon the Old and New Testaments', '1755–1766'], geneva: ['', 'The Geneva Bible, marginal notes', '1599'], scofield: ['C. I. Scofield, ed.', 'The Scofield Reference Bible', '1917'],
  rwp: ['A. T. Robertson', 'Word Pictures in the New Testament', '1930–1933'], pnt: ['B. W. Johnson', 'The People’s New Testament', '1891'],
  openstudy: ['', 'Open Study Notes', 'Mission Mutual, 2026; adapted from Tyndale Open Study Notes, Tyndale House Publishers, 2023; CC BY-SA 4.0'], silnotes: ['', 'Open Translator’s Notes', 'SIL International, 2024; CC BY-SA 4.0'], biblica: ['', 'Biblica Study Notes', 'Biblica, 2023; CC BY-SA 4.0'],
  opendict: ['', 'Open Bible Dictionary', 'Mission Mutual, 2026; adapted from Tyndale Open Bible Dictionary, Tyndale House Publishers, 2023; CC BY-SA 4.0'],
  easton: ['M. G. Easton', 'Illustrated Bible Dictionary', '1897'], smith: ['William Smith', 'A Dictionary of the Bible', '1863'], isbe: ['James Orr, ed.', 'The International Standard Bible Encyclopaedia', '1915'],
  nave: ['Orville J. Nave', 'Nave’s Topical Bible', '1896'], torrey: ['R. A. Torrey', 'The New Topical Text Book', '1897'], hitchcock: ['Roswell D. Hitchcock', 'Hitchcock’s Bible Names Dictionary', '1869'],
};
/** A citation as it would stand in a footnote. at: a passage, or the heading of an article. */
export function citation(id, at, name, article = false) {
  const [who, title, year] = WORKS[id] || ['', name || id, ''], from = `${who ? who + ', ' : ''}${title}${year ? ` (${year})` : ''}`;
  if (!at) return from + '.';
  return article ? `“${at}${/[.?!]$/.test(at) ? '' : ','}” in ${from}.` : `${from}, on ${at}.`;
}

export default function sources(app) {
  const { h, T, S, icon, workName } = app;
  /** The citation of a commentary's note or a dictionary's article. */
  app.cite = (m, at, article) => citation(m.id, at, m.name || workName(m), article);
  app.citeButton = (make, title = 'Copy a citation of this for a footnote') => h('button.link.cite', { title, onmousedown: e => e.preventDefault(), onclick: () => app.copy(typeof make === 'function' ? make() : make, 'Citation copied') }, 'Copy citation');
  /** The line under a text that says where it comes from. text: a published source. ai: what an AI wrote. cite: a citation to copy. */
  app.source = ({ text, ai, cite }) => h('div.src' + (ai && !text ? '.ai' : ''), ai ? h('p', h('span.badge', { title: 'No scholar has checked this. Compare it with the dictionaries and commentaries before you rely on it.' }, 'AI-written'), ' ', ai) : null, text ? h('p', icon('book'), h('span', text)) : null, cite ? h('p', app.citeButton(cite)) : null);
}
