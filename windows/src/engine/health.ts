// Addons that don't answer aren't waited for twice. The rules are the shared core's (core/src/health.rs), the same on
// every Codio app; this keeps its state, sends the background checks and passes on the notice.

import { limits } from './limits';

type Json = any;

const KEY = 'codio.addonHealth';
const ADDON_REQUEST = /\/(stream|meta|catalog|subtitles)\//;

export type Plan = 'ask' | 'check' | 'skip';
export type Installed = { transportUrl: string, manifest?: Json };

let state: Json = (() => {
    try {
        return JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    } catch (_e) {
        return null;
    }
})();
let addons: () => Installed[] = () => [];
/** The engine's addon list (their names, and which are still installed). */
export const setAddons = (read: () => Installed[]) => { addons = read; };

const noticed = new Set<(text: string) => void>();
const changed = new Set<() => void>();
const listen = <T>(set: Set<T>, l: T) => {
    set.add(l);
    return () => { set.delete(l); };
};
/** An addon just went out: words to show. */
export const onNotice = (l: (text: string) => void) => listen(noticed, l);
/** Something went out or came back. */
export const onHealth = (l: () => void) => listen(changed, l);

const call = (fn: string, args: Json): Json => {
    try {
        const r = (window as any).CodioCore.call(fn, { ...args, state, now: Date.now() });
        state = r.state;
        if (r.save) {
            window.localStorage.setItem(KEY, JSON.stringify(state));
            changed.forEach((l) => l());
        }
        return r;
    } catch (e) {
        console.error(`Codio: ${fn} failed`, e);
        return null;
    }
};

/**
 * For each address: "ask" (and wait for it), "check" (ask without waiting: its next try after it was out) or "skip".
 * must: the viewer is after exactly this, so when all of them are out they are asked after all.
 */
export const plan = (urls: string[], must: boolean, peers?: string[]): Plan[] => {
    const p = call('addonPlan', { urls, must, peers })?.plan;
    return urls.map((_, i) => p?.[i] ?? 'ask');
};

/** How a request ended. ok: the server answered, also when it has nothing. */
export const heard = (url: string, ok: boolean, ms: number) => {
    if (!ADDON_REQUEST.test(url)) return;
    // Another addon's address can be the start of this one's (the same server with and without settings in it).
    const baseOf = (a: Installed) => a.transportUrl.replace(/\/manifest\.json$/, '');
    const [of] = addons().filter((a) => url.startsWith(`${baseOf(a)}/`)).sort((a, b) => baseOf(b).length - baseOf(a).length);
    const text = call('addonHeard', { url, name: of?.manifest?.name ?? '', ok, ms })?.notice;
    if (text) {
        console.warn(`Codio: ${text}`);
        noticed.forEach((l) => l(text));
    }
};

/** fetch() for an addon: gives up after the core's time limit (or when `signal` says so) and notes how it went. */
export const askAddon = async (url: string, init: RequestInit = {}, ms = limits().addonMs): Promise<Json> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const began = performance.now();
    let ok = false;
    try {
        const response = await fetch(url, { ...init, signal: controller.signal });
        ok = response.status === 404 || response.status === 410;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const answer = await response.json();
        ok = true;
        return answer;
    } catch (e: any) {
        throw e?.name === 'AbortError' ? new Error(`no answer in ${ms / 1000} seconds`) : e;
    } finally {
        clearTimeout(timer);
        heard(url, ok, performance.now() - began);
    }
};

/** Asks an addon that is out again; nobody waits for it. */
export const check = (url: string) => { askAddon(url, { cache: 'no-cache' }).catch(() => { /* still out */ }); };

/** Is this address worth waiting for? When it is time for its next try, that goes out in the background. */
export const worthWaiting = (url: string, must: boolean, peers?: string[]): boolean => {
    const [p] = plan([url], must, peers);
    if (p === 'check') check(url);
    return p === 'ask';
};

/** The same for a list on Home or in Search: asked anyway when every addon that has lists is out. */
export const worthWaitingList = (url: string, must: boolean): boolean =>
    worthWaiting(url, must, addons().filter((a) => a.manifest?.catalogs?.length > 0).map((a) => a.transportUrl));

/** Asks addons that are out again: those whose next try is due, or all (the Addons page). */
export const checkAll = (all: boolean) => {
    const installed = addons().map((a) => a.transportUrl);
    if (installed.length === 0) return;
    (call('addonChecks', { addons: installed, all })?.urls ?? []).forEach(check);
};

/** Per addon that is out (by address, without /manifest.json) the line for the Addons page. */
export const downTexts = (): Record<string, string> => {
    try {
        return (window as any).CodioCore.call('addonsDown', { state, now: Date.now() }) ?? {};
    } catch (_e) {
        return {};
    }
};
