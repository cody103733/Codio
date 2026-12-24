// The desktop window (Codio.exe, desktop/shell) and the page talk with JSON messages over chrome.webview:
//   from the page: {"type": 3} once at start, then {"type": 6, "args": [method, arg]}
//   to the page:   {"type": 3, "data": {...}} (the reply to the first message) and {"type": 1, "args": [signal, data]}
// Methods: mpv-command, mpv-set-prop, mpv-observe-prop, win-set-visibility, win-focus, install-update, quit.
// Signals: mpv-prop-change, mpv-event-ended, win-visibility-changed, codio-update-failed.
// Outside Codio.exe (a browser, the page checks) there is no window: send does nothing and no signal comes.

type Listener = (data: any) => void;

const ipc: any = (globalThis as any).chrome?.webview ?? null;
const listeners = new Map<string, Set<Listener>>();

const send = (method: string, arg?: unknown) => {
    if (!ipc) return;
    try {
        ipc.postMessage(JSON.stringify({ id: 0, type: 6, args: arg === undefined ? [method] : [method, arg] }));
    } catch (e) {
        console.error('Codio window: could not send', method, e);
    }
};

const on = (signal: string, listener: Listener) => {
    if (!listeners.has(signal)) listeners.set(signal, new Set());
    listeners.get(signal)!.add(listener);
};

const off = (signal: string, listener: Listener) => {
    listeners.get(signal)?.delete(listener);
};

if (ipc) {
    ipc.addEventListener('message', (message: { data: string }) => {
        try {
            const event = JSON.parse(message.data);
            if (event?.type !== 1 || !Array.isArray(event.args)) return;
            const [signal, data] = event.args;
            listeners.get(signal)?.forEach((listener) => {
                try {
                    listener(data);
                } catch (e) {
                    console.error('Codio window: signal', signal, e);
                }
            });
        } catch (e) {
            console.error('Codio window: unreadable message', e);
        }
    });
    ipc.postMessage(JSON.stringify({ id: 0, type: 3 }));
}

const shell = {
    /** True inside Codio.exe. */
    active: ipc !== null,
    send,
    on,
    off,
};

export type Shell = typeof shell;

/** Opens a web link in the person's browser. */
export const openExternal = (url: string) => {
    try {
        const { protocol } = new URL(url);
        if (protocol === 'http:' || protocol === 'https:') window.open(url, '_blank');
    } catch (e) {
        console.error('Codio: not a link', url, e);
    }
};

export default shell;

/** The window and the browser-link opener, for screens that need either. */
export const usePlatform = () => ({ shell, openExternal });
