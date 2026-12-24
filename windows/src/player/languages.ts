// Which language a track is in. Files and addons say it in many ways ("en", "eng", "en-US", "English",
// "English - DTS-HD MA 5.1"); settings keep a three-letter code ("eng"). Everything is compared by its English name.

const names = new Intl.DisplayNames(['en'], { type: 'language' });

// Three-letter codes that differ from the ones Intl knows (ISO 639-2/B against 639-2/T).
const OLDER: Record<string, string> = {
    ger: 'deu', fre: 'fra', dut: 'nld', chi: 'zho', cze: 'ces', gre: 'ell', per: 'fas', rum: 'ron', slo: 'slk', alb: 'sqi',
    arm: 'hye', baq: 'eus', bur: 'mya', geo: 'kat', ice: 'isl', mac: 'mkd', mao: 'mri', may: 'msa', tib: 'bod', wel: 'cym',
    scc: 'srp', scr: 'hrv', pob: 'por', spn: 'spa', jap: 'jpn',
};
// Tags that say nothing about the language.
const UNKNOWN = new Set(['und', 'unk', 'unknown', 'mul', 'zxx', 'mis', 'qaa', 'none', '']);

const nameOf = (code: string): string | null => {
    try {
        const name = names.of(OLDER[code] ?? code);
        return name && name.toLowerCase() !== code ? name.toLowerCase() : null;
    } catch (_e) {
        return null;
    }
};

// Every language with a two-letter code, by name, for reading track titles.
const KNOWN = (() => {
    const set = new Set<string>();
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    for (const a of letters) for (const b of letters) {
        const name = nameOf(a + b);
        if (name && !name.includes(' ')) set.add(name);
    }
    return set;
})();

/** The language's English name in lower case ("english"), or null when the tag doesn't say. */
export const languageOf = (tag: string | null | undefined): string | null => {
    if (!tag) return null;
    const value = tag.trim().toLowerCase();
    if (UNKNOWN.has(value)) return null;
    if (/^[a-z]{2,3}([-_][a-z0-9]+)*$/.test(value)) return nameOf(value.split(/[-_]/)[0]);
    return KNOWN.has(value) ? value : null;
};

/** The language a track title mentions ("English - DTS 5.1", "ENG"). */
export const languageInLabel = (label: string | null | undefined): string | null => {
    if (!label) return null;
    const words = label.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3);
    for (const word of words) {
        if (KNOWN.has(word)) return word;
        if (words.length === 1) return languageOf(word);
    }
    return null;
};

export const trackLanguage = (track: { lang: string | null, label: string }) => languageOf(track.lang) ?? languageInLabel(track.label);

/** Commentary and audio description are only picked when nothing else is in the language. */
export const isExtraTrack = (track: { label: string }) => /comment|descriptive|audio description|visually impaired|sdh/i.test(track.label);

/** The language as a person reads it ("English"), for menus. */
export const languageName = (tag: string | null | undefined): string | null => {
    const name = languageOf(tag);
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : null;
};
