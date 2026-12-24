// What draws the video. Inside Codio.exe that is mpv, which the window runs under the page (the page is see-through
// on the player); in a browser (the page checks in test/windows) it is a <video> element. Both report the same state.

import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import shell from 'codio/app/shell';

export type Track = {
    id: string,
    label: string,
    lang: string | null,
    external: boolean,
    channels: number | null,
};

export type VideoState = {
    /** The file is open and its first picture is known. */
    loaded: boolean,
    buffering: boolean,
    paused: boolean | null,
    /** Milliseconds, like the engine's library. */
    time: number | null,
    duration: number | null,
    /** How far ahead the video is already downloaded, in ms of video. */
    buffered: number | null,
    volume: number | null,
    muted: boolean | null,
    speed: number | null,
    audioTracks: Track[],
    subtitleTracks: Track[],
    audioId: string | null,
    subtitleId: string | null,
    subtitleDelay: number,
    width: number | null,
    height: number | null,
    hdr: string | null,
};

export const EMPTY_STATE: VideoState = {
    loaded: false, buffering: true, paused: null, time: null, duration: null, buffered: null, volume: null, muted: null,
    speed: null, audioTracks: [], subtitleTracks: [], audioId: null, subtitleId: null, subtitleDelay: 0, width: null, height: null,
    hdr: null,
};

export type VideoScale = 'fit' | 'fill' | 'stretch';

export type LoadOptions = {
    url: string,
    /** Where to start, in ms. */
    start: number,
    hardwareDecoding: boolean,
    surroundSound: boolean,
    subtitleSize: number,
    subtitleColor: string,
    subtitleBackground: string,
};

export type VideoError = { critical: boolean, message: string, code?: number };

type Events = {
    state: (change: Partial<VideoState>) => void,
    ended: (reason: string) => void,
    error: (error: VideoError) => void,
};

interface Backend {
    load(options: LoadOptions): void,
    stop(): void,
    setPaused(paused: boolean): void,
    seek(ms: number): void,
    setVolume(volume: number): void,
    setMuted(muted: boolean): void,
    setSpeed(speed: number): void,
    setAudio(id: string): void,
    setSubtitle(id: string | null): void,
    addSubtitle(url: string, label: string, lang: string | null): void,
    setSubtitleDelay(ms: number): void,
    setSubtitleStyle(size: number, color: string, background: string): void,
    setScale(scale: VideoScale): void,
    destroy(): void,
}

/** "#RRGGBBAA" (how settings keep colours) as mpv's "#AARRGGBB". */
const mpvColor = (rgba: string) => /^#[0-9a-f]{8}$/i.test(rgba) ? `#${rgba.slice(7, 9)}${rgba.slice(1, 7)}` : rgba;

// ---------------------------------------------------------------- mpv (Codio.exe)

const OBSERVED = [
    'pause', 'paused-for-cache', 'seeking', 'time-pos', 'duration', 'demuxer-cache-time', 'volume', 'mute', 'speed',
    'track-list', 'aid', 'sid', 'sub-delay', 'video-params', 'idle-active',
];

const trackOf = (t: any): Track => {
    const parts = [t.title, t.lang && !String(t.title ?? '').toLowerCase().includes(String(t.lang).toLowerCase()) ? String(t.lang).toUpperCase() : null];
    if (t.type === 'audio' && typeof t['demux-channel-count'] === 'number' && t['demux-channel-count'] > 2) parts.push(`${t['demux-channel-count'] === 6 ? '5.1' : t['demux-channel-count'] === 8 ? '7.1' : `${t['demux-channel-count']} ch`}`);
    const label = parts.filter(Boolean).join(' · ') || `Track ${t.id}`;
    return {
        id: String(t.id),
        label,
        lang: typeof t.lang === 'string' ? t.lang : null,
        external: !!t.external,
        channels: typeof t['demux-channel-count'] === 'number' ? t['demux-channel-count'] : null,
    };
};

const selected = (value: unknown): string | null => typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? String(value) : null;

class MpvBackend implements Backend {
    private events: Events;
    private open = false;
    // mpv reports a property only when it changes, so a value that was already right when a video starts (playing,
    // not waiting for data) never reached the page. The last value of each is kept here and told at the first picture.
    private values: Record<string, any> = {};
    private started = false;
    private onProp = (args: { name: string, data: any }) => this.prop(args.name, args.data);
    private onEnd = (args: any) => {
        if (!this.open) return;
        // A new file replacing this one ends it with "stop": that is not the end of the video.
        if (args?.reason === 'stop' || args?.reason === 'redirect') return;
        if (args?.error) {
            this.events.error({ critical: true, message: args.error.message ?? 'The video couldn\'t be played', code: args.error.code });
            return;
        }
        this.open = false;
        this.events.ended(args?.reason ?? 'eof');
    };

    constructor(events: Events) {
        this.events = events;
        shell.on('mpv-prop-change', this.onProp);
        shell.on('mpv-event-ended', this.onEnd);
        OBSERVED.forEach((name) => shell.send('mpv-observe-prop', name));
    }

    private prop(name: string, data: any) {
        const tell = this.events.state;
        this.values[name] = data;
        if (!this.open && name !== 'volume' && name !== 'mute') return;
        const waiting = () => !!this.values['paused-for-cache'] || !!this.values.seeking;
        switch (name) {
            case 'pause': tell({ paused: !!data }); break;
            case 'paused-for-cache': tell({ buffering: waiting() }); break;
            case 'seeking': tell({ buffering: waiting() }); break;
            case 'time-pos':
                if (typeof data !== 'number') break;
                if (!this.started) {
                    // The first picture: values that did not change since the last video are told now.
                    this.started = true;
                    const speed = this.values.speed;
                    tell({
                        time: Math.round(data * 1000), loaded: true, paused: !!this.values.pause, buffering: waiting(),
                        audioId: selected(this.values.aid), subtitleId: selected(this.values.sid),
                        ...(typeof speed === 'number' ? { speed } : {}),
                    });
                } else tell({ time: Math.round(data * 1000), loaded: true });
                break;
            case 'duration': if (typeof data === 'number') tell({ duration: Math.round(data * 1000) }); break;
            case 'demuxer-cache-time': tell({ buffered: typeof data === 'number' ? Math.round(data * 1000) : null }); break;
            case 'volume': if (typeof data === 'number') tell({ volume: Math.round(data) }); break;
            case 'mute': tell({ muted: !!data }); break;
            case 'speed': if (typeof data === 'number') tell({ speed: data }); break;
            case 'aid': tell({ audioId: selected(data) }); break;
            case 'sid': tell({ subtitleId: selected(data) }); break;
            case 'sub-delay': if (typeof data === 'number') tell({ subtitleDelay: Math.round(data * 1000) }); break;
            case 'track-list':
                if (Array.isArray(data)) {
                    tell({
                        audioTracks: data.filter((t) => t?.type === 'audio').map(trackOf),
                        subtitleTracks: data.filter((t) => t?.type === 'sub').map(trackOf),
                    });
                }
                break;
            case 'video-params':
                if (data && typeof data === 'object') {
                    const gamma = String(data.gamma ?? '');
                    tell({
                        width: data.dw ?? data.w ?? null,
                        height: data.dh ?? data.h ?? null,
                        hdr: gamma === 'pq' ? (String(data.colormatrix ?? '').includes('dolbyvision') ? 'Dolby Vision' : 'HDR10') : gamma === 'hlg' ? 'HLG' : null,
                    });
                }
                break;
        }
    }

    load(o: LoadOptions) {
        this.open = true;
        this.started = false;
        shell.send('mpv-set-prop', ['hwdec', o.hardwareDecoding ? 'auto' : 'no']);
        shell.send('mpv-set-prop', ['audio-channels', o.surroundSound ? 'auto-safe' : 'stereo']);
        shell.send('mpv-set-prop', ['start', o.start > 0 ? String(o.start / 1000) : 'none']);
        shell.send('mpv-set-prop', ['pause', false]);
        shell.send('mpv-set-prop', ['speed', 1]);
        shell.send('mpv-set-prop', ['sub-delay', 0]);
        shell.send('mpv-set-prop', ['panscan', 0]);
        shell.send('mpv-set-prop', ['keepaspect', true]);
        // Subtitles from addons are added once the file is open; until then they go to the new file's start.
        shell.send('mpv-set-prop', ['sid', 'no']);
        this.setSubtitleStyle(o.subtitleSize, o.subtitleColor, o.subtitleBackground);
        shell.send('mpv-command', ['loadfile', o.url, 'replace']);
    }

    stop() {
        this.open = false;
        shell.send('mpv-command', ['stop']);
    }

    setPaused(paused: boolean) { shell.send('mpv-set-prop', ['pause', paused]); }
    seek(ms: number) { shell.send('mpv-command', ['seek', String(Math.max(0, ms) / 1000), 'absolute+exact']); }
    setVolume(volume: number) { shell.send('mpv-set-prop', ['volume', Math.max(0, Math.min(200, volume))]); }
    setMuted(muted: boolean) { shell.send('mpv-set-prop', ['mute', muted]); }
    setSpeed(speed: number) { shell.send('mpv-set-prop', ['speed', speed]); }
    setAudio(id: string) { shell.send('mpv-set-prop', ['aid', id]); }
    setSubtitle(id: string | null) { shell.send('mpv-set-prop', ['sid', id ?? 'no']); }
    addSubtitle(url: string, label: string, lang: string | null) {
        shell.send('mpv-command', ['sub-add', url, 'auto', label, ...(lang ? [lang] : [])]);
    }
    setSubtitleDelay(ms: number) { shell.send('mpv-set-prop', ['sub-delay', ms / 1000]); }
    setSubtitleStyle(size: number, color: string, background: string) {
        shell.send('mpv-set-prop', ['sub-scale', size / 100]);
        shell.send('mpv-set-prop', ['sub-color', mpvColor(color)]);
        shell.send('mpv-set-prop', ['sub-back-color', mpvColor(background)]);
    }
    setScale(scale: VideoScale) {
        shell.send('mpv-set-prop', ['panscan', scale === 'fill' ? 1 : 0]);
        shell.send('mpv-set-prop', ['keepaspect', scale !== 'stretch']);
    }

    destroy() {
        this.stop();
        shell.off('mpv-prop-change', this.onProp);
        shell.off('mpv-event-ended', this.onEnd);
    }
}

// ---------------------------------------------------------------- <video> (a browser)

class HtmlBackend implements Backend {
    private video: HTMLVideoElement;
    private events: Events;
    private start = 0;
    private listeners: [string, () => void][] = [];

    constructor(container: HTMLElement, events: Events) {
        this.events = events;
        this.video = document.createElement('video');
        Object.assign(this.video.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'contain', background: '#000' });
        this.video.crossOrigin = 'anonymous';
        container.appendChild(this.video);
        const v = this.video, tell = events.state;
        const on = (name: string, f: () => void) => {
            v.addEventListener(name, f);
            this.listeners.push([name, f]);
        };
        on('loadedmetadata', () => {
            if (this.start > 0) v.currentTime = this.start / 1000;
            tell({ duration: Math.round(v.duration * 1000), width: v.videoWidth, height: v.videoHeight });
        });
        on('playing', () => tell({ buffering: false, loaded: true, paused: false }));
        on('waiting', () => tell({ buffering: true }));
        on('pause', () => tell({ paused: true }));
        on('play', () => tell({ paused: false }));
        on('timeupdate', () => {
            const end = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : null;
            tell({ time: Math.round(v.currentTime * 1000), buffered: end === null ? null : Math.round(end * 1000), loaded: true });
        });
        on('volumechange', () => tell({ volume: Math.round(v.volume * 100), muted: v.muted }));
        on('ratechange', () => tell({ speed: v.playbackRate }));
        on('ended', () => events.ended('eof'));
        on('error', () => {
            if (v.getAttribute('src')) events.error({ critical: true, message: 'The video couldn\'t be played', code: v.error?.code });
        });
        tell({ volume: 100, muted: false });
    }

    load(o: LoadOptions) {
        this.start = o.start;
        this.video.src = o.url;
        void this.video.play().catch(() => { /* reported by the error event */ });
    }
    stop() {
        this.video.removeAttribute('src');
        this.video.load();
    }
    setPaused(paused: boolean) { if (paused) this.video.pause(); else void this.video.play().catch(() => { /* not allowed */ }); }
    seek(ms: number) { this.video.currentTime = Math.max(0, ms) / 1000; }
    setVolume(volume: number) { this.video.volume = Math.max(0, Math.min(100, volume)) / 100; }
    setMuted(muted: boolean) { this.video.muted = muted; }
    setSpeed(speed: number) { this.video.playbackRate = speed; }
    setAudio() { /* a browser plays the file's default sound */ }
    setSubtitle() { /* subtitles are drawn by mpv only */ }
    addSubtitle() { /* subtitles are drawn by mpv only */ }
    setSubtitleDelay() { /* subtitles are drawn by mpv only */ }
    setSubtitleStyle() { /* subtitles are drawn by mpv only */ }
    setScale(scale: VideoScale) { this.video.style.objectFit = scale === 'fill' ? 'cover' : scale === 'stretch' ? 'fill' : 'contain'; }
    destroy() {
        this.stop();
        this.listeners.forEach(([name, f]) => this.video.removeEventListener(name, f));
        this.video.remove();
    }
}

// ---------------------------------------------------------------- the hook

export type Video = {
    state: VideoState,
    backend: Backend,
    on: <K extends keyof Events>(name: K, listener: Events[K]) => () => void,
};

const reduce = (state: VideoState, change: Partial<VideoState> | 'reset') => {
    if (change === 'reset') return { ...EMPTY_STATE, volume: state.volume, muted: state.muted };
    let differs = false;
    for (const key in change) {
        if ((change as any)[key] !== (state as any)[key] && JSON.stringify((change as any)[key]) !== JSON.stringify((state as any)[key])) {
            differs = true;
            break;
        }
    }
    return differs ? { ...state, ...change } : state;
};

/** The video for one player screen. `container` holds the <video> element in a browser. */
export const useVideo = (container: React.RefObject<HTMLElement>): Video & { reset: () => void } => {
    const [state, dispatch] = useReducer(reduce, EMPTY_STATE);
    const listeners = useRef({ ended: new Set<Events['ended']>(), error: new Set<Events['error']>() });
    const backendRef = useRef<Backend | null>(null);
    // Made once the page is drawn (a browser's <video> goes into the container).
    useLayoutEffect(() => {
        const events: Events = {
            state: (change) => dispatch(change),
            ended: (reason) => listeners.current.ended.forEach((l) => l(reason)),
            error: (error) => listeners.current.error.forEach((l) => l(error)),
        };
        backendRef.current = shell.active ? new MpvBackend(events) : new HtmlBackend(container.current ?? document.body, events);
        return () => {
            backendRef.current?.destroy();
            backendRef.current = null;
        };
    }, []);
    // Calls before then (there are none in practice) do nothing.
    const backend = useMemo(() => new Proxy({} as Backend, {
        get: (_target, name) => (...args: unknown[]) => (backendRef.current as any)?.[name]?.(...args),
    }), []);
    const on = useCallback((name: 'ended' | 'error', listener: any) => {
        const set = listeners.current[name] as Set<any>;
        set.add(listener);
        return () => {
            set.delete(listener);
        };
    }, []);
    const reset = useCallback(() => dispatch('reset'), []);
    return useMemo(() => ({ state, backend, reset, on }), [state, backend, reset, on]) as any;
};
