// Music addons: plain HTTP servers that follow Eclipse Music's addon protocol (https://eclipsemusic.app/docs). What to
// ask an addon and what its answers mean is in Codio's shared core (core/src/musicweb.rs), the same on every Codio app.
// The list lives on this device (locked copies go to your other devices with the sync passcode, vault.ts). Addon links (which can hold a personal token) go to nobody but the addon itself.

import type { MusicAddon, MusicAlbum, MusicArtist, MusicTrack, SearchResults } from './types';
import { ask, musicCore, type Answer } from './lookup';

const KEY = 'codioMusicAddons';

export const loadAddons = (): MusicAddon[] => {
    try {
        const list = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
        return Array.isArray(list) ? list.filter((a) => a && typeof a.url === 'string' && a.manifest) : [];
    } catch (_e) {
        return [];
    }
};

export const saveAddons = (list: MusicAddon[]) => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch (_e) { /* storage full or off */ }
    window.dispatchEvent(new Event('codio-music-addons'));
    return list;
};

export const has = (addon: MusicAddon, resource: string) => Array.isArray(addon.manifest?.resources) && addon.manifest.resources.includes(resource);

// What was typed or pasted, as the addon's base link (no manifest.json).
export const baseLink = (text: string): string => musicCore('musicAddonLink', { text });

// One call to an addon (through Codio's server, so no browser rules stand in the way): the answer as it came and what it
// means. Notices the addon sends along are shown.
const call = async (args: Record<string, unknown>, addon?: MusicAddon): Promise<{ answer: Answer, value: any }> => {
    const request = musicCore('musicRequest', args);
    const answer = await ask(request);
    if (addon) noticeOf(addon, answer.json);
    return { answer, value: musicCore('musicParse', { ...args, status: answer.status, json: answer.json, retryAfter: answer.retryAfter }) };
};

export const fetchManifest = async (text: string): Promise<MusicAddon> => {
    const request = musicCore('musicRequest', { what: 'addonManifest', link: text });
    const answer = await ask(request);
    if (answer.status === 0) throw new Error('Couldn\'t reach that link');
    // The core says what is wrong with it ("That link isn't a music addon ...").
    return musicCore('musicParse', { what: 'addonManifest', link: text, status: answer.status, json: answer.json });
};

// Notices an addon sends along (shown as a short message); listeners are the Music screens.
type NoticeListener = (message: string, level: string) => void;
const listeners = new Set<NoticeListener>();
export const onNotice = (l: NoticeListener) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};
const noticeOf = (addon: MusicAddon, json: any) => {
    let n: { text: string, level: string } | null = null;
    try {
        n = musicCore('musicAddonNotice', { addon, json });
    } catch (_e) { /* not shown */ }
    if (n && n.text) listeners.forEach((l) => l(n!.text, n!.level));
};

export const searchAddon = async (addon: MusicAddon, q: string): Promise<SearchResults> =>
    (await call({ what: 'addonSearch', addon, q }, addon)).value;

export type Stream = { url: string, quality: string | null, format: string | null };

// How a caller follows a "still preparing" wait (e.g. TorBox is caching the song): the text to show (null = done waiting),
// and whether the caller has moved on (a skipped song stops waiting).
export type Waiting = { onPreparing?: (text: string | null) => void, cancelled?: () => boolean };

// How long Codio keeps asking an addon that says a song is being prepared, before it counts as no source (the core's
// PREPARE_LIMIT_MS decides).
export const PREPARE_LIMIT_MS = 3 * 60 * 1000;

// The audio link for an addon's own track id. While the addon says it is still preparing the song (TorBox downloading it),
// wait as long as it asks (2 to 30 s) and ask again, for up to 3 minutes; an addon that can't be reached gets two more
// tries. A real "no source" answer returns null at once. The core reads each answer.
export const streamFor = async (addon: MusicAddon, id: string, waiting: Waiting = {}): Promise<Stream | null> => {
    const isCancelled = () => !!waiting.cancelled?.();
    const preparing = (text: string | null) => { if (!isCancelled()) waiting.onPreparing?.(text); };
    const started = Date.now();
    let waited = false, misses = 0;
    try {
        for (;;) {
            const args = { what: 'addonStream', addon, id };
            const answer = await ask(musicCore('musicRequest', args));
            noticeOf(addon, answer.json);
            if (isCancelled()) return null;
            const out = musicCore('musicParse', { ...args, status: answer.status, json: answer.json, retryAfter: answer.retryAfter, elapsedMs: Date.now() - started, misses });
            if (!out) return null;
            if (typeof out.url === 'string') return { url: out.url, quality: out.quality ?? null, format: out.format ?? null };
            if (out.lost) misses++;
            waited = true;
            preparing(String(out.text ?? ''));
            await new Promise((r) => setTimeout(r, Number(out.wait) || 5000));
            if (isCancelled()) return null;
        }
    } finally {
        if (waited) preparing(null);
    }
};

export const resolveIsrc = async (addon: MusicAddon, isrc: string): Promise<string | null> =>
    (await call({ what: 'addonResolveIsrc', addon, isrc }, addon)).value;

export const resolveTrack = async (addon: MusicAddon, track: MusicTrack): Promise<MusicTrack | null> =>
    (await call({ what: 'addonResolve', addon, track }, addon)).value;

export type CatalogRow = { addon: MusicAddon, id: string, name: string, type: string, items: (MusicTrack | MusicAlbum | MusicArtist)[] };

// The rows an addon offers for Home (its catalogs).
export const loadCatalogs = async (addons: MusicAddon[]): Promise<CatalogRow[]> => {
    const rows: CatalogRow[] = [];
    await Promise.all(addons.filter((a) => has(a, 'catalog')).map((addon) => Promise.all((Array.isArray(addon.manifest.catalogs) ? addon.manifest.catalogs : []).map(async (c: any) => {
        if (!c || typeof c.id !== 'string') return;
        try {
            const type = String(c.type ?? 'track');
            const items = (await call({ what: 'addonCatalog', addon, catalog: c.id, type, skip: 0 }, addon)).value;
            if (Array.isArray(items) && items.length > 0) rows.push({ addon, id: c.id, name: String(c.name ?? c.id), type, items });
        } catch (_e) { /* a row that fails is left out */ }
    }))));
    return rows;
};

export type AlbumDetail = { title: string, artist: string, artworkURL: string | null, year: string | null, tracks: MusicTrack[] };

export const albumDetail = async (addon: MusicAddon, id: string): Promise<AlbumDetail | null> => {
    const d = (await call({ what: 'addonAlbum', addon, id }, addon)).value;
    return d ? { title: d.title ?? '', artist: d.artist ?? '', artworkURL: d.artworkURL ?? null, year: d.year ?? null, tracks: d.tracks ?? [] } : null;
};

export type ArtistDetail = { name: string, artworkURL: string | null, bio: string | null, topTracks: MusicTrack[], albums: MusicAlbum[] };

export const artistDetail = async (addon: MusicAddon, id: string): Promise<ArtistDetail | null> => {
    const d = (await call({ what: 'addonArtist', addon, id }, addon)).value;
    return d ? { name: d.name ?? '', artworkURL: d.artworkURL ?? null, bio: d.bio ?? null, topTracks: d.topTracks ?? [], albums: d.albums ?? [] } : null;
};
