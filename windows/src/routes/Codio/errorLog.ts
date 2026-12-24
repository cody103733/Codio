// Codio's error log on Windows, the one a person can share (Settings > About > Error log). Every line is cleaned of
// links, keys and e-mail addresses before it is kept (LOGGING.md, the same rules on every Codio app), so it never
// holds a debrid key or an account. Kept in localStorage, about 200 KB of the newest lines.
//
// Lines come from page errors, toasts (auto-play moving on, player errors) and the player window (mpv) messages.

declare const process: { env: Record<string, string | undefined> };

const KEY = 'codio.errorLog';
const MAX = 200 * 1024;

type Level = 'E' | 'W' | 'I';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;

const version = (() => {
    try {
        return process.env.CODIO_VERSION || '?';
    } catch (_e) {
        return '?';
    }
})();
const app = `Codio ${version} for Windows (${navigator.userAgent.match(/Windows NT [\d.]+/)?.[0] ?? 'Windows'})`;

// ---- cleaning (LOGGING.md): Codio's shared core (core/src/logclean.rs), the same code on every app

type Core = { ready: boolean, loaded?: Promise<void>, call: (fn: string, args: unknown) => any };
const theCore = (): Core | null => (typeof window !== 'undefined' ? (window as any).CodioCore ?? null : null);

// Takes out anything private: link paths and queries, e-mail addresses, keys, codes of 16+ letters and digits, and
// internet addresses. null while the core is still loading.
export const scrub = (input: string): string | null => {
    const core = theCore();
    if (!core || !core.ready) return null;
    try {
        return core.call('logClean', { text: String(input) });
    } catch (_e) {
        return '(line hidden: it could not be cleaned)';
    }
};

// Lines logged before the core has loaded wait for it (nothing is kept uncleaned).
let waiting: { at: Date, level: Level, area: string, text: string }[] = [];
const flushWaiting = () => {
    const lines = waiting;
    waiting = [];
    append(lines.map((l) => line(l.level, l.area, l.text, l.at)).join(''));
};
const whenCoreLoads = (() => {
    let asked = false;
    return () => {
        if (asked) return;
        asked = true;
        const loaded = theCore()?.loaded;
        const done = () => { if (waiting.length > 0) flushWaiting(); };
        if (loaded) loaded.then(done, done);
        else setTimeout(done, 5000);
    };
})();

// ---- keeping lines

let lastKey: string | null = null;
let repeats = 0;
const listeners = new Set<() => void>();

const read = (): string => {
    try {
        return localStorage.getItem(KEY) || '';
    } catch (_e) {
        return '';
    }
};

const append = (text: string) => {
    let all = read() + text;
    if (all.length > MAX) {
        all = all.slice(all.length - MAX);
        all = all.slice(all.indexOf('\n') + 1);
    }
    try {
        localStorage.setItem(KEY, all);
    } catch (_e) {
        // storage full: keep the newest quarter
        try {
            localStorage.setItem(KEY, all.slice(Math.floor(all.length * 3 / 4)));
        } catch (_e2) { /* nothing to do */ }
    }
    listeners.forEach((l) => l());
};

const line = (level: Level, area: string, message: string, at = new Date()) => {
    const clean = scrub(message) ?? '(line hidden: Codio\'s core did not load, so it could not be cleaned)';
    return `${stamp(at)} ${level} ${area}: ${clean.replace(/\n/g, '\n    ')}\n`;
};

export const logLine = (level: Level, area: string, message: unknown) => {
    const text = typeof message === 'string' ? message : describe(message);
    const key = level + area + text;
    if (key === lastKey) {
        repeats++;
        return;
    }
    const more = repeats > 0 ? `the line above came ${repeats} more time${repeats === 1 ? '' : 's'}` : null;
    repeats = 0;
    lastKey = key;
    if (scrub('') === null) {
        if (more) waiting.push({ at: new Date(), level: 'I', area: 'log', text: more });
        waiting.push({ at: new Date(), level, area, text: text.slice(0, 2000) });
        if (waiting.length > 200) waiting = waiting.slice(-200);
        whenCoreLoads();
        return;
    }
    if (waiting.length > 0) flushWaiting();
    append((more ? line('I', 'log', more) : '') + line(level, area, text.slice(0, 2000)));
};

const describe = (a: unknown): string => {
    if (a instanceof Error) return (a.stack || `${a.name}: ${a.message}`).split('\n').slice(0, 5).join('\n');
    if (a && typeof a === 'object') {
        try {
            return JSON.stringify(a);
        } catch (_e) {
            return String(a);
        }
    }
    return String(a);
};

// ---- reading and sharing

export const logText = (): string => {
    const body = read() || '(nothing logged yet)\n';
    return `Codio error log, ${app}, shared ${stamp(new Date()).slice(0, 16)}\n${body}`;
};

export const logCount = (level: Level = 'E'): number => (read().match(new RegExp(`^\\S+ \\S+ ${level} `, 'gm')) || []).length;

export const clearLog = () => {
    try {
        localStorage.removeItem(KEY);
    } catch (_e) { /* nothing to do */ }
    lastKey = null;
    repeats = 0;
    logLine('I', 'app', `log cleared: ${app}`);
};

export const onLogChange = (l: () => void) => {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
};

// ---- catching

let installed = false;

export const install = () => {
    if (installed) return;
    installed = true;
    logLine('I', 'app', `started: ${app}`);
    window.addEventListener('error', (e) => {
        logLine('E', 'web', `${e.message || 'error'}${e.filename ? ` (${String(e.filename).replace(/.*\//, '')}:${e.lineno})` : ''}`);
    });
    window.addEventListener('unhandledrejection', (e) => logLine('E', 'web', `unhandled: ${describe(e.reason)}`));
    const consoleError = console.error;
    console.error = (...args: unknown[]) => {
        try {
            logLine('E', 'web', args.map(describe).join(' '));
        } catch (_e) { /* keep going */ }
        consoleError.apply(console, args);
    };

    // Toasts (auto-play moving to another source, player errors).
    const seen = new WeakSet<Element>();
    setInterval(() => {
        document.querySelectorAll('[class*="toast-item-container"]').forEach((t) => {
            if (seen.has(t)) return;
            seen.add(t);
            const title = t.querySelector('[class*="title-container"]')?.textContent;
            const msg = t.querySelector('[class*="message-container"]')?.textContent;
            logLine(/error/.test(t.className) ? 'W' : 'I', 'toast', `${title ? `${title}: ` : ''}${msg ?? ''}`);
        });
    }, 1000);

    // The player window: what the page asks mpv to open, and how each video ends.
    const ipc = (window as any).chrome?.webview;
    if (!ipc) return;
    ipc.addEventListener('message', (e: { data: unknown }) => {
        try {
            const m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
            if (!m || m.type !== 1 || !Array.isArray(m.args)) return;
            const [signal, data] = m.args;
            if (signal === 'mpv-event-ended') {
                const err = data?.error;
                if (err) logLine(err.critical ? 'E' : 'W', 'player', `ended with an error: ${err.message ?? describe(err)}`);
                else logLine('I', 'player', `ended: ${data?.reason ?? 'done'}`);
            }
        } catch (_e) { /* not one of ours */ }
    });
    const post = ipc.postMessage?.bind(ipc);
    if (post) try {
        ipc.postMessage = (message: unknown) => {
            try {
                const m = typeof message === 'string' ? JSON.parse(message) : message;
                const args = m?.args;
                if (Array.isArray(args) && args[0] === 'mpv-command' && Array.isArray(args[1]) && args[1][0] === 'loadfile') {
                    logLine('I', 'player', `loadfile ${args[1][1] ?? ''}`);
                }
            } catch (_e) { /* not one of ours */ }
            return post(message);
        };
    } catch (_e) { /* the host object is read-only: no loadfile lines then */ }
};
