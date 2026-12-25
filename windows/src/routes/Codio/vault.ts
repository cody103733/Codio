// Sync passcode: your private settings (TMDB key, music addon links, ListenBrainz sign-in, MusicBrainz server) and
// your star ratings follow you to every device signed in to the same Stremio account, locked with a passcode only you know.
// They are encrypted (PBKDF2-SHA256 600,000 rounds -> AES-256-GCM) and kept in a hidden library entry,
// "codio:vault". Stremio stores the locked box but can't open it, and nothing in Codio's public code can either.
// The locking, unlocking, merge rules and the hidden entry are Codio's shared core (core/src/vault.rs), the same code
// on every app; this file keeps the requests, this PC's storage and the random bytes. See SYNC.md at the repo root.

import { useEffect, useSyncExternalStore } from 'react';
import { useProfile } from 'codio/engine';
import { codioCore } from 'codio/autoplay/core';
import { loadAddons, saveAddons } from './music/addons';
import { loadMusicSettings, saveMusicSettings } from './music/musicbrainz';
import { allRatings, keepRatings } from './ratings';
import { adoptAccount, signOut as lbSignOut, getAccount as lbAccount } from './music/listenbrainz';

const API = 'https://api.strem.io/api/';
const STATE_KEY = 'codio.sync';
const TMDB_STORAGE = 'codio.tmdbKey';
const ITERATIONS = 600000;
// Without a local change, the account's copy is read again at most this often.
const PULL_EVERY_MS = 10 * 60 * 1000;

type Item = { value: any, at: number };
type Items = Record<string, Item>;
type Box = { v: number, kdf: string, iter: number, salt: string, iv: string, data: string };

type State = {
    // The passcode's key (never the passcode itself), and the salt it was made with.
    key: string | null,
    salt: string | null,
    iter: number,
    // Per account: what each item looked like the last time this device and the account agreed.
    synced: Record<string, Record<string, string>>,
    lastSync: number | null,
    // 'locked': the account's box was locked with another passcode (changed on another device).
    problem: 'locked' | 'offline' | null,
};

export type SyncStatus = {
    on: boolean,
    busy: boolean,
    lastSync: number | null,
    problem: 'locked' | 'offline' | null,
};

// ---- Bytes and crypto (core/src/vault.rs)

const b64 = (bytes: Uint8Array) => {
    let s = '';
    bytes.forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s);
};
const random = (n: number) => b64(crypto.getRandomValues(new Uint8Array(n)));

const core = (fn: string, args: unknown): any => {
    const c = codioCore();
    if (!c) throw new Error('Codio\'s core didn\'t load. Restart Codio and try again.');
    return c.call(fn, args);
};

export const MIN_PASSCODE = 6;
// Trimmed, NFC: the access lock (AccessLock.tsx) reads passcodes the same way.
export const normalisePasscode = (text: string) => text.trim().normalize('NFC');

// The passcode's key (base64). Takes about a second (600,000 rounds), so the busy state is painted first.
const deriveKey = async (passcode: string, salt: string, iter: number): Promise<string> => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const r = core('vaultKey', { passcode, salt, iter });
    if (r?.problem) throw new Error(r.problem);
    return r.key;
};

// A passcode that's too short: the message to show, or null.
const passcodeProblem = (passcode: string): string | null => core('vaultKey', { passcode, salt: 'AA==', iter: 1 })?.problem ?? null;

const seal = (key: string, salt: string, iter: number, items: Items): Box => core('vaultSeal', { key, salt, iter, items, iv: random(12) });

// The items in the box, or null when this key doesn't open it (or it was locked under another salt).
const open = (key: string, box: Box, salt?: string): Items | null => core('vaultOpen', { key, box, salt });

// ---- The hidden entry

const call = async (method: string, body: unknown): Promise<any> => {
    const response = await fetch(`${API}${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Stremio answered ${response.status}`);
    const json = await response.json();
    if (json?.error) throw new Error(String(json.error?.message ?? json.error));
    return json;
};

// The box saved with the account: a Box, or null when there is none yet.
const readBox = async (authKey: string): Promise<Box | null> => core('vaultFromAnswer', { answer: await call('datastoreGet', core('vaultReadRequest', { authKey })) });

// Saves the box, and empties the old unlocked TMDB entry so the key isn't readable there any more.
const writeBox = async (authKey: string, box: Box) => {
    await call('datastorePut', core('vaultWriteRequest', { authKey, box, now: Date.now() }));
};

// ---- What is synced, as it is on this PC

// How each item is read and written here. What counts as empty, the fingerprints and joining are in the core.
type Kind = { read: () => any, write: (value: any) => void };

const tmdbRead = () => { try { return (localStorage.getItem(TMDB_STORAGE) ?? '').trim(); } catch (_e) { return ''; } };
const addonList = (value: any) => (Array.isArray(value) ? value : []).filter((a: any) => a && typeof a.url === 'string' && a.manifest && typeof a.manifest === 'object');

const KINDS: Record<string, Kind> = {
    tmdbKey: {
        read: tmdbRead,
        write: (v) => { try { if (typeof v === 'string' && v.trim()) localStorage.setItem(TMDB_STORAGE, v.trim()); else localStorage.removeItem(TMDB_STORAGE); } catch (_e) { /* storage off */ } },
    },
    musicAddons: {
        read: () => loadAddons().map((a) => ({ url: a.url, manifest: a.manifest })),
        write: (v) => { saveAddons(addonList(v)); },
    },
    listenBrainz: {
        read: () => { const a = lbAccount(); return a ? { token: a.token, user: a.user } : null; },
        write: (v) => { if (v && typeof v.token === 'string' && typeof v.user === 'string') adoptAccount(v.token, v.user); else lbSignOut(); },
    },
    musicBrainzServer: {
        read: () => loadMusicSettings().mbBase.trim(),
        write: (v) => { saveMusicSettings({ ...loadMusicSettings(), mbBase: typeof v === 'string' ? v.trim() : '' }); },
    },
    lastfmKey: {
        read: () => loadMusicSettings().lastfmKey,
        write: (v) => { saveMusicSettings({ lastfmKey: typeof v === 'string' ? v.trim() : '' }); },
    },
    ratings: {
        read: allRatings,
        write: (v) => { if (v && typeof v === 'object') keepRatings(v); },
    },
};

const localValues = () => Object.fromEntries(Object.entries(KINDS).map(([name, k]) => [name, k.read() ?? null]));

// ---- State

const readState = (): State => {
    try {
        const s = JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null');
        if (s && typeof s === 'object') {
            return { key: s.key ?? null, salt: s.salt ?? null, iter: Number(s.iter) || ITERATIONS, synced: s.synced && typeof s.synced === 'object' ? s.synced : {}, lastSync: s.lastSync ?? null, problem: s.problem ?? null };
        }
    } catch (_e) { /* fresh */ }
    return { key: null, salt: null, iter: ITERATIONS, synced: {}, lastSync: null, problem: null };
};

let state = readState();
let busy = false;
let status: SyncStatus = { on: !!state.key, busy, lastSync: state.lastSync, problem: state.problem };
const listeners = new Set<() => void>();
const setState = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (_e) { /* storage off */ }
    publish();
};
const publish = () => {
    status = { on: !!state.key, busy, lastSync: state.lastSync, problem: state.problem };
    listeners.forEach((l) => l());
};

export const useSyncStatus = (): SyncStatus => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => status);

// ---- Sync

let account: { authKey: string, id: string } | null = null;
let running: Promise<void> | null = null;

// Merges this PC's values with the account's box and saves both. `fresh` = start the box over from this PC.
const syncWith = async (key: string, salt: string, iter: number, fresh = false) => {
    if (!account) throw new Error('Sign in first');
    const { authKey, id } = account;
    const box = fresh ? null : await readBox(authKey);
    // Another profile was picked meanwhile: its ratings must not go into this account's box.
    if (account?.id !== id) return;
    let remote: Items | null = null;
    if (box) {
        remote = open(key, box, salt);
        if (!remote) {
            setState({ problem: 'locked' });
            return;
        }
    }
    const merged = core('vaultMerge', { local: localValues(), remote, before: fresh ? null : (state.synced[id] ?? null), now: Date.now() });
    Object.entries(merged.apply as Record<string, any>).forEach(([name, value]) => KINDS[name]?.write(value));
    if (merged.write) await writeBox(authKey, seal(key, salt, iter, merged.items));
    setState({ synced: { ...state.synced, [id]: merged.prints }, lastSync: Date.now(), problem: null });
};

const run = (job: () => Promise<void>): Promise<void> => {
    const next = (running ?? Promise.resolve()).catch(() => undefined).then(async () => {
        busy = true;
        publish();
        try {
            await job();
        } finally {
            busy = false;
            publish();
        }
    });
    running = next;
    return next;
};

const syncNow = (): Promise<void> => run(async () => {
    if (!state.key || !state.salt || !account) return;
    try {
        await syncWith(state.key, state.salt, state.iter);
    } catch (_e) {
        setState({ problem: state.problem === 'locked' ? 'locked' : 'offline' });
    }
});

// Cheap check, called often: syncs when something changed here, or now and then to pick up other devices' changes.
export const maybeSync = (force = false) => {
    if (!state.key || !account || busy) return;
    let changed = true;
    try {
        changed = core('vaultChanged', { local: localValues(), before: state.synced[account.id] ?? null });
    } catch (_e) { /* the sync below reports it */ }
    const stale = !state.lastSync || Date.now() - state.lastSync > PULL_EVERY_MS || state.problem === 'offline';
    if (force || changed || stale) void syncNow();
};

const checkPasscode = (passcode: string) => {
    const problem = passcodeProblem(passcode);
    if (problem) throw new Error(problem);
    if (!account) throw new Error('Sign in first');
};

/** Turns sync on with this passcode. With a box already saved, the passcode must open it. Throws a message to show. */
export const setPasscode = (passcode: string): Promise<void> => run(async () => {
    checkPasscode(passcode);
    let box: Box | null;
    try {
        box = await readBox(account!.authKey);
    } catch (_e) {
        throw new Error('Couldn\'t reach your Stremio account. Check the connection and try again.');
    }
    const salt = box ? box.salt : random(16);
    const iter = box ? box.iter || ITERATIONS : ITERATIONS;
    const key = await deriveKey(passcode, salt, iter);
    if (box && !open(key, box)) throw new Error('That\'s not the sync passcode. Try again, or start over with a new one.');
    setState({ key, salt, iter, problem: null });
    await syncWith(key, salt, iter);
});

/** Locks the box with a new passcode (the other devices then ask for it). Throws a message to show. */
export const changePasscode = (passcode: string): Promise<void> => run(async () => {
    checkPasscode(passcode);
    if (!state.key || !state.salt) throw new Error('Turn sync on first');
    await syncWith(state.key, state.salt, state.iter);
    if (state.problem) throw new Error('Enter the current sync passcode first');
    const salt = random(16);
    const key = await deriveKey(passcode, salt, ITERATIONS);
    // Everything is in step now, so the box is simply written again with the new key.
    setState({ key, salt, iter: ITERATIONS });
    await syncWith(key, salt, ITERATIONS, true);
});

/** Forgot the passcode: a new box with a new passcode, from what this PC has. */
export const startOver = (passcode: string): Promise<void> => run(async () => {
    checkPasscode(passcode);
    const salt = random(16);
    const key = await deriveKey(passcode, salt, ITERATIONS);
    setState({ key, salt, iter: ITERATIONS, synced: {}, problem: null });
    await syncWith(key, salt, ITERATIONS, true);
});

/** Stops syncing on this PC. What's here stays here. */
export const turnOff = () => setState({ key: null, salt: null, synced: {}, lastSync: null, problem: null });

/** Keeps sync running while Codio is open (call once, near the top). */
export const useVaultSync = () => {
    const profile = useProfile() as any;
    const authKey: string | null = profile?.auth?.key ?? null;
    const id: string | null = profile?.auth?.user?._id ?? profile?.auth?.user?.email ?? null;
    useEffect(() => {
        const next = authKey && id ? { authKey, id } : null;
        const changed = (next?.authKey ?? null) !== (account?.authKey ?? null);
        account = next;
        if (account && changed) maybeSync(true);
    }, [authKey, id]);
    useEffect(() => {
        const soon = () => setTimeout(() => maybeSync(), 1500);
        window.addEventListener('codio-music-addons', soon);
        window.addEventListener('codio-sync-check', soon);
        const timer = setInterval(() => maybeSync(), 30000);
        return () => {
            window.removeEventListener('codio-music-addons', soon);
            window.removeEventListener('codio-sync-check', soon);
            clearInterval(timer);
        };
    }, []);
};

export const signedInForSync = () => account !== null;
