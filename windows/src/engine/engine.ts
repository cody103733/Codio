// Codio's own engine on Windows: the Stremio account, the addon list, settings and the library, kept by the app
// itself. The rules are in the shared core (core/src/account.rs, library.rs, newep.rs), the same ones the TV, phone
// and iPhone apps use (ui/Engine.java, Store/NativeEngine.swift); this file sends the requests and keeps the data.
// The saved shapes are Stremio's own. The first start copies what the web engine had saved and leaves that untouched,
// so it stays there as a backup.

import { LIBRARY_KEY, PROFILE_KEY } from './saved';
import { limits } from './limits';

const EPISODES_KEY = 'codio.engine.episodes';
const TRACKS_KEY = 'codio.engine.tracks';
const CINEMETA = 'https://v3-cinemeta.strem.io/manifest.json';
const SYNC_EVERY = 60000; // coming back to the window asks the account again, but not more often than this
const EPISODES_EVERY = 6 * 3600000;

export type Json = any;

const SUBTITLES_OFF_KEY = 'codio.engine.subtitlesOff';

// Stremio's defaults (but no subtitles), for a first start and for settings an older profile doesn't have yet.
const DEFAULT_SETTINGS = {
    playerType: null, bingeWatching: true, playInBackground: true, hardwareDecoding: true, gpuVideoProcessing: false,
    videoMode: null, hideSpoilers: false, gamepadSupport: false, frameRateMatchingStrategy: 'Disabled',
    nextVideoNotificationDuration: 35000, audioPassthrough: false, streamingServerUrl: 'http://127.0.0.1:11470/',
    interfaceLanguage: 'eng', interfaceScale: 100, audioLanguage: 'eng', secondaryAudioLanguage: null,
    subtitlesLanguage: null, secondarySubtitlesLanguage: null, subtitlesAutoSelect: true, subtitlesSize: 100,
    subtitlesFont: 'Roboto', subtitlesBold: false, subtitlesOffset: 5, subtitlesTextColor: '#FFFFFFFF',
    subtitlesBackgroundColor: '#00000000', subtitlesOutlineColor: '#000000', subtitlesOpacity: 100,
    assSubtitlesStyling: false, escExitFullscreen: true, seekTimeDuration: 10000, seekShortTimeDuration: 3000,
    pauseOnMinimize: false, quitOnClose: true, surroundSound: false, streamingServerWarningDismissed: null,
    serverInForeground: false, sendCrashReports: true, discordRpcEnabled: false,
};

/** One call into the shared core. */
export const core = (fn: string, args: unknown): Json => (window as any).CodioCore.call(fn, args);

const read = (key: string): Json => {
    try {
        return JSON.parse(window.localStorage.getItem(key) ?? 'null');
    } catch (_e) {
        console.error(`Codio engine: ${key} is unreadable`);
        return null;
    }
};

const write = (key: string, value: Json) => {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        console.error(`Codio engine: can't save ${key}`, e);
    }
};

/** A request that gives up after a while: a server that accepts it and never answers would hold it for good. */
export const fetchJson = async (url: string, init: RequestInit = {}, ms = limits().addonMs): Promise<Json> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        const response = await fetch(url, { ...init, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } catch (e: any) {
        throw e?.name === 'AbortError' ? new Error(`no answer in ${ms / 1000} seconds`) : e;
    } finally {
        clearTimeout(timer);
    }
};

export type Listener = {
    /** The profile ("ctx") or the library changed. */
    changed: (what: 'ctx' | 'library') => void,
    event: (name: string, args: Json) => void,
};

export default class Engine {
    profile: Json = {};
    items = new Map<string, Json>();
    /** Shows with a new episode out: {showId, videoId, count, released}, newest first. */
    alerts: Json[] = [];
    /** Goes up with every change to the library. */
    version = 0;
    private listener: Listener;
    private saving: ReturnType<typeof setTimeout> | null = null;
    private syncedAt: Record<string, number> = {};
    private unsent = false;
    private queue: Promise<unknown> = Promise.resolve();
    private checkingEpisodes = false;

    constructor(listener: Listener) {
        this.listener = listener;
    }

    start() {
        const saved = read(PROFILE_KEY);
        if (saved && typeof saved === 'object') {
            this.profile = saved;
            this.readItems(read(LIBRARY_KEY));
        } else {
            this.adoptWeb();
        }
        this.subtitlesOffOnce();
        this.countAlerts();
        void this.fillCinemeta();
        // Closing the window: the library as it is now.
        window.addEventListener('pagehide', () => this.saveLibraryNow());
    }

    // ---------------------------------------------------------------- what is saved

    private adoptWeb() {
        const web = read('profile');
        this.profile = web && typeof web === 'object' ? web : core('accountSignedOut', { settings: DEFAULT_SETTINGS });
        this.readItems(read('library'));
        const recent = read('library_recent')?.items;
        if (recent && typeof recent === 'object') this.merge(Object.values(recent));
        console.info(`Codio engine: took over the web engine's profile and ${this.items.size} library items`);
        this.saveProfile();
        this.saveLibraryNow();
    }

    /** Subtitles were on in English unless turned off, before 1.33: once, that becomes off. What was picked for a show stays. */
    private subtitlesOffOnce() {
        if (read(SUBTITLES_OFF_KEY)) return;
        write(SUBTITLES_OFF_KEY, true);
        if (this.settings().subtitlesLanguage) this.updateSettings({ ...this.settings(), subtitlesLanguage: null });
    }

    private readItems(bucket: Json) {
        this.items.clear();
        const all = bucket?.items;
        if (!all || typeof all !== 'object') return;
        Object.keys(all).forEach((id) => { if (all[id] && typeof all[id] === 'object') this.items.set(id, all[id]); });
    }

    private saveProfile() {
        write(PROFILE_KEY, this.profile);
    }

    private saveLibraryNow() {
        if (this.saving !== null) clearTimeout(this.saving);
        this.saving = null;
        write(LIBRARY_KEY, { uid: this.uid(), items: Object.fromEntries(this.items) });
    }

    private libraryChanged() {
        this.version++;
        if (this.saving === null) this.saving = setTimeout(() => this.saveLibraryNow(), 1000);
        this.countAlerts();
        this.listener.changed('library');
    }

    authKey(): string | null {
        return this.profile?.auth?.key ?? null;
    }

    uid(): string | null {
        return this.profile?.auth?.user?._id ?? null;
    }

    settings(): Json {
        return { ...DEFAULT_SETTINGS, ...this.profile?.settings };
    }

    addons(): Json[] {
        return Array.isArray(this.profile?.addons) ? this.profile.addons : [];
    }

    item(id: string): Json | null {
        return this.items.get(id) ?? null;
    }

    // ---------------------------------------------------------------- the account

    private async api(method: string, args: Json = {}, init: RequestInit = {}): Promise<Json> {
        const request = core('accountRequest', { authKey: this.authKey(), ...args, method });
        const answer = await fetchJson(request.url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body), ...init,
        }, limits().accountMs);
        return core('accountResult', answer);
    }

    /** An action of the signed-in account; its answer is dropped when another account was signed in meanwhile. */
    private async mine(method: string, args: Json, use: (answer: Json) => void) {
        const key = this.authKey();
        const answer = await this.api(method, args);
        if (key === this.authKey()) use(answer);
    }

    async authenticate(args: Json) {
        const auth = args?.type === 'LoginWithToken' ?
            await this.api('loginWithToken', { token: args.token })
            :
            await this.api('login', { email: args?.email, password: args?.password });
        // Progress the old account doesn't have yet goes there first.
        if (this.unsent && this.authKey()) await this.sync().catch((e) => console.warn('Codio engine: last changes not sent', e));
        this.unsent = false;
        // A new account: its addons and library replace the ones here.
        this.profile = core('accountSignedIn', { profile: this.profile, auth });
        this.items.clear();
        this.syncedAt = {};
        this.saveProfile();
        this.libraryChanged();
        this.listener.changed('ctx');
        this.listener.event('UserAuthenticated', {});
        await Promise.all([this.pullAddons(), this.pullLibrary()]);
        const now = Date.now();
        this.syncedAt = { user: now, addons: now, library: now };
        this.checkEpisodes();
    }

    async logout() {
        if (this.authKey()) {
            await this.api('logout').catch((e) => console.warn('Codio engine: sign-out not confirmed by the account', e));
        }
        this.profile = core('accountSignedOut', { settings: this.settings() });
        this.items.clear();
        this.saveProfile();
        this.libraryChanged();
        this.listener.changed('ctx');
        this.listener.event('UserLoggedOut', {});
        void this.fillCinemeta();
    }

    /** The core's signed-out profile knows only Cinemeta's name; its catalogs come from its manifest. */
    private async fillCinemeta() {
        const bare = (a: Json) => a.transportUrl === CINEMETA && !(a.manifest?.catalogs?.length > 0);
        if (!this.addons().some(bare)) return;
        try {
            const manifest = await fetchJson(CINEMETA);
            this.profile = { ...this.profile, addons: this.addons().map((a) => bare(a) ? { ...a, manifest } : a) };
            this.saveProfile();
            this.listener.changed('ctx');
        } catch (e) {
            console.warn('Codio engine: Cinemeta not reached', e);
        }
    }

    async addon(fn: 'accountInstall' | 'accountUninstall', addon: Json) {
        const { installed: _installed, ...descriptor } = addon;
        const result = core(fn, { profile: this.profile, addon: descriptor });
        if (result.error) throw new Error(result.error);
        this.profile = result.profile;
        this.saveProfile();
        this.listener.changed('ctx');
        this.listener.event(fn === 'accountInstall' ? 'AddonInstalled' : 'AddonUninstalled', { transport_url: addon.transportUrl });
        if (result.push) await this.api('addonCollectionSet', { addons: this.profile.addons });
    }

    updateSettings(settings: Json) {
        const result = core('accountSettings', { profile: this.profile, settings });
        if (!result.changed) return;
        this.profile = result.profile;
        this.saveProfile();
        this.listener.changed('ctx');
    }

    // ---------------------------------------------------------------- keeping up with the account

    /** One pull at a time, and not again right after the last one. */
    private pull(what: string, run: () => Promise<void>, force = false): Promise<void> {
        const next = this.queue.then(async () => {
            if (!this.authKey() || (!force && Date.now() - (this.syncedAt[what] ?? 0) < SYNC_EVERY)) return;
            try {
                await run();
                this.syncedAt[what] = Date.now();
            } catch (e) {
                console.warn(`Codio engine: ${what} not refreshed`, e);
            }
        });
        this.queue = next;
        return next;
    }

    pullUser() {
        return this.pull('user', () => this.mine('getUser', {}, (user) => {
            this.profile = core('accountWithUser', { profile: this.profile, authKey: this.authKey(), user });
            this.saveProfile();
            this.listener.changed('ctx');
        }));
    }

    refreshAddons() {
        return this.pull('addons', () => this.pullAddons());
    }

    private pullAddons() {
        return this.mine('addonCollectionGet', {}, (answer) => {
            const result = core('accountWithAddons', { profile: this.profile, answer });
            this.profile = result.profile;
            this.saveProfile();
            this.listener.changed('ctx');
        });
    }

    private pullLibrary() {
        return this.mine('datastoreGet', { all: true }, (list) => this.takeIn(list));
    }

    private takeIn(list: Json) {
        if (!Array.isArray(list) || list.length === 0) return;
        this.merge(list.filter((i) => i && typeof i === 'object'));
        this.libraryChanged();
    }

    syncLibrary() {
        return this.pull('library', () => this.sync(), this.unsent);
    }

    private async sync() {
        const key = this.authKey();
        const remote = await this.api('datastoreMeta');
        if (key !== this.authKey()) return;
        const plan = core('librarySyncPlan', { local: Array.from(this.items.values()), remote, now: Date.now() });
        if (plan.pull.length > 0) await this.mine('datastoreGet', { ids: plan.pull, all: false }, (list) => this.takeIn(list));
        if (key !== this.authKey()) return;
        const changes = plan.push.map((id: string) => this.items.get(id)).filter(Boolean);
        if (changes.length > 0) await this.api('datastorePut', { changes });
        this.unsent = false;
        console.info(`Codio engine: library synced, ${plan.pull.length} in, ${changes.length} out`);
    }

    private merge(incoming: Json[]) {
        const merged: Json[] = core('libraryMerge', { mine: Array.from(this.items.values()), incoming });
        this.items = new Map(merged.map((i) => [String(i._id), i]));
    }

    // ---------------------------------------------------------------- the library

    /** Saves an item (its time moves on only when something changed); `send`: to the account too. */
    put(item: Json | null, send = true, closing = false) {
        if (!item) return;
        const id = String(item._id);
        const before = this.items.get(id) ?? null;
        const result = core('libraryTouch', { item, before, now: Date.now() });
        if (result.changed) {
            this.items.set(id, result.item);
            this.unsent = true;
            this.libraryChanged();
        }
        if (!send || !this.unsent || !this.authKey()) return;
        // Anything that doesn't arrive goes with the next sync (newer here than there).
        this.api('datastorePut', { changes: [this.items.get(id)] }, closing ? { keepalive: true } : {})
            .catch((e) => console.warn('Codio engine: library item not sent yet', e));
    }

    add(meta: Json) {
        this.put(core('libraryAdd', { item: this.item(meta.id), meta, now: Date.now() }));
    }

    remove(id: string) {
        const item = this.item(id);
        if (item) this.put(core('libraryRemove', item));
    }

    rewind(id: string) {
        const item = this.item(id);
        if (item) this.put(core('libraryRewind', item));
    }

    // ---------------------------------------------------------------- new episode alerts

    private episodes(): Json {
        const all = read(EPISODES_KEY);
        const mine = all?.uid === this.uid() ? all : null;
        return mine ?? { uid: this.uid(), checked: 0, sig: '', found: {}, seen: {} };
    }

    private follow(): Json {
        const library = Array.from(this.items.values()).filter((i) => i.type === 'series').map((i) => ({
            id: i._id, type: i.type, name: i.name ?? '', poster: i.poster || null, lastWatched: i.state?.lastWatched ?? null,
            mtime: typeof i._mtime === 'string' ? i._mtime : null, removed: !!i.removed, temp: !!i.temp,
        }));
        const addons = this.addons().map((a) => ({ base: String(a.transportUrl).replace(/\/manifest\.json$/, ''), manifest: a.manifest }));
        return core('newEpisodesFollow', { library, addons, now: Date.now() });
    }

    private countAlerts() {
        try {
            const { found, seen } = this.episodes();
            this.alerts = Object.keys(found).length === 0 ? [] :
                core('newEpisodesAlerts', { watch: this.follow().watch, found, seen, now: Date.now() });
        } catch (e) {
            console.warn('Codio engine: new episodes not counted', e);
            this.alerts = [];
        }
    }

    /** Asks the addons for the followed shows' newest episodes, a few times a day or when the shows changed. */
    async checkEpisodes() {
        if (this.checkingEpisodes) return;
        this.checkingEpisodes = true;
        const uid = this.uid();
        try {
            const { watch, sources, sig } = this.follow();
            const state = this.episodes();
            if (watch.length === 0 || sources.length === 0 || (sig === state.sig && Date.now() - state.checked < EPISODES_EVERY)) return;
            const found: Json = {};
            let answered = false;
            for (const source of sources) {
                for (const url of core('newEpisodesRequests', { watch, source, found: Object.keys(found) })) {
                    try {
                        const answer = await fetchJson(url);
                        answered = true;
                        Object.assign(found, core('newEpisodesKeep', { answer, now: Date.now() }));
                    } catch (e) {
                        console.warn('Codio engine: an addon gave no new episodes', e);
                    }
                }
            }
            if (!answered || uid !== this.uid()) return;
            write(EPISODES_KEY, { ...this.episodes(), sig, found, checked: Date.now() });
            this.countAlerts();
            this.listener.changed('library');
        } catch (e) {
            console.warn('Codio engine: new episodes not checked', e);
        } finally {
            this.checkingEpisodes = false;
        }
    }

    /** The show's page was opened: its "New episode" mark has done its job. */
    dismissEpisodes(id: string) {
        const state = this.episodes();
        write(EPISODES_KEY, { ...state, seen: { ...state.seen, [id]: Date.now() } });
        this.countAlerts();
        this.listener.changed('library');
    }

    // ---------------------------------------------------------------- the player's choices per video (sound, subtitles, speed)

    tracks(key: string): Json | null {
        return read(TRACKS_KEY)?.[key] ?? null;
    }

    saveTracks(key: string, value: Json) {
        const { [key]: _old, ...rest } = read(TRACKS_KEY) ?? {};
        const kept = Object.entries(rest).slice(-199);
        write(TRACKS_KEY, { ...Object.fromEntries(kept), [key]: value });
    }
}
