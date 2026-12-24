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

/** Where the writers stand: [the tradition, a line on it]. It names the tradition and does not rate the writer. Each was checked in reference works. */
export const STANDS = {
  mhc: ['Presbyterian', 'An English Presbyterian minister, outside the Church of England. He died after finishing Acts, and other ministers wrote Romans to Revelation.'],
  mhcc: ['Presbyterian', 'Shortened from the work of Matthew Henry, an English Presbyterian minister outside the Church of England.'],
  calvincommentaries: ['Reformed', 'The Reformer of Geneva. Reformed and Presbyterian churches build on his teaching.'],
  geneva: ['Reformed', 'Notes by English Protestants who had fled to Geneva. They are Calvinist and Puritan in character.'],
  jfb: ['Presbyterian and Anglican', 'Jamieson was a minister of the Church of Scotland and Brown of the Free Church of Scotland. Fausset was an evangelical Anglican.'],
  barnes: ['Presbyterian, New School', 'He taught that Christ died for all people. Other Presbyterians had him tried for heresy in 1836, mostly over his notes on Romans, and he was not convicted.'],
  wesley: ['Methodist', 'The founder of Methodism. He taught that grace is offered to all people, and opposed the Calvinist view of election.'],
  clarke: ['Methodist', 'He followed Wesley and opposed the Calvinist view of election. He held that Christ is God from eternity but became the Son only at his birth, a view that most Methodists rejected.'],
  scofield: ['Dispensational', 'A Congregational and later a Presbyterian minister. He divides history into seven eras, keeps Israel and the church distinct, and expects Christ to return before the thousand years.'],
  rwp: ['Southern Baptist', 'He taught New Testament at the Southern Baptist Theological Seminary for more than forty years.'],
  pnt: ['Restoration Movement', 'Johnson belonged to the movement of Alexander Campbell, from which the Disciples of Christ and the Churches of Christ come.'],
  openstudy: ['Tradition not stated', 'Written by a team of scholars for Tyndale House Publishers. No statement of one tradition was found.'],
  silnotes: ['Tradition not stated', 'Written for Bible translators by SIL, a Christian organization. No statement of one tradition was found.'],
  biblica: ['Tradition not stated', 'Written for Biblica, the Bible society that holds the rights to the New International Version. No statement of one tradition was found.'],
  easton: ['Scottish Presbyterian', 'A minister of the Reformed Presbyterian Church and then of the Free Church of Scotland.'],
  nave: ['Methodist', 'A Methodist chaplain in the United States Army. The work is mostly an index of verses.'],
  isbe: ['Conservative, several churches', 'By writers from several churches. Its editor, James Orr, set out partly to answer the critical scholarship of his day.'],
};

export default function sources(app) {
  const { h, T, S, icon, workName } = app;
  /** The citation of a commentary's note or a dictionary's article. */
  app.cite = (m, at, article) => citation(m.id, at, m.name || workName(m), article);
  app.citeButton = (make, title = 'Copy a citation of this for a footnote') => h('button.link.cite', { title, onmousedown: e => e.preventDefault(), onclick: () => app.copy(typeof make === 'function' ? make() : make, 'Citation copied') }, 'Copy citation');
  /** The line under a text that says where it comes from. text: a published source. ai: what an AI wrote. cite: a citation to copy.
   *  sorted: what is left of it when the reader hides what an AI wrote, for a list that Claude only put together. */
  app.source = ({ text, ai, cite, sorted }) => { if (ai && app.noai()) { ai = ''; if (!text && !cite && !sorted) return null; } else sorted = ''; return h('div.src' + (ai && !text ? '.ai' : ''), ai ? h('p', h('span.badge', { title: 'No scholar has checked this. Compare it with the dictionaries and commentaries before you rely on it.' }, 'AI-written'), ' ', ai) : sorted ? h('p', h('span.badge.plain', { title: 'An AI chose what belongs here. It wrote none of the text.' }, 'AI-sorted'), ' ', sorted) : null, text ? h('p', icon('book'), h('span', text)) : null, cite ? h('p', app.citeButton(cite)) : null); };
  /** A label that says where a work's writer stands. A press opens the line about it. Returns [label, line], or nothing for a work the reader added. */
  app.stand = m => {
    const [name, about] = !m.user && STANDS[m.id] || []; if (!name) return [];
    if (app.noai()) return [h('span.stand', name)];
    const line = h('div.standing', { hidden: true }, h('p', about), app.source({ ai: 'Claude wrote this line from reference works. It says where a writer stands and does not judge the view.' }));
    return [h('button.stand', { title: 'Where the writer stands', 'aria-expanded': 'false', onclick: e => { e.preventDefault(); e.stopPropagation(); line.hidden = !line.hidden; const shut = line.closest('details:not([open])'); if (shut && !line.hidden) shut.open = true; e.currentTarget.setAttribute('aria-expanded', String(!line.hidden)); } }, name), line];
  };
}
