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

// ---- cleaning (LOGGING.md)

const URL_RE = /\b([a-zA-Z][a-zA-Z0-9+.-]{1,15}):(\/\/)?([^\s"'<>()[\]{},]+)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_RE = /\b(api[_-]?key|apikey|auth[_-]?key|authkey|token|access[_-]?token|password|passcode|secret|key)("?\s*[=:]\s*"?)[^\s&",;}]+/gi;
const LONG_RE = /(?<![A-Za-z0-9_\-+=%])(?=[A-Za-z0-9_\-+=%]*\d)(?=[A-Za-z0-9_\-+=%]*[A-Za-z])[A-Za-z0-9_\-+=%]{16,}/g;
const IP_RE = /\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g;

// Takes out anything private: link paths and queries, e-mail addresses, keys, codes of 16+ letters and digits, and
// internet addresses.
export const scrub = (input: string): string => String(input)
    .replace(URL_RE, (all, scheme: string, slashes: string | undefined, rest: string) => {
        const s = scheme.toLowerCase();
        if (!slashes) return ['magnet', 'mailto', 'data'].includes(s) ? `${s}:…` : all;
        const cut = rest.search(/[/?#]/);
        const at = rest.lastIndexOf('@', cut >= 0 ? cut : rest.length);
        if (at >= 0) rest = rest.slice(at + 1);
        const end = rest.search(/[/?#]/);
        return end >= 0 ? `${s}://${rest.slice(0, end)}/…` : `${s}://${rest}`;
    })
    .replace(EMAIL_RE, '…@…')
    .replace(SECRET_RE, '$1$2…')
    .replace(LONG_RE, '…')
    .replace(IP_RE, (all, a: string, b: string) => {
        const x = Number(a), y = Number(b);
        return x === 10 || x === 127 || x === 0 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) ? all : 'x.x.x.x';
    });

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

const line = (level: Level, area: string, message: string) => `${stamp(new Date())} ${level} ${area}: ${scrub(message).replace(/\n/g, '\n    ')}\n`;

export const logLine = (level: Level, area: string, message: unknown) => {
    const text = typeof message === 'string' ? message : describe(message);
    const key = level + area + text;
    if (key === lastKey) {
        repeats++;
        return;
    }
    let out = repeats > 0 ? line('I', 'log', `the line above came ${repeats} more time${repeats === 1 ? '' : 's'}`) : '';
    repeats = 0;
    lastKey = key;
    out += line(level, area, text.slice(0, 2000));
    append(out);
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
