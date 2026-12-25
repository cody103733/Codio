// The player's side of Codio's engine: what plays, its title and subtitles, what comes next, and the spot kept in the
// library while it plays (rules in core/src/library.rs, as in Playback.java and Playback.swift).

import { core, fetchJson, type default as Engine, type Json } from './engine';
import { isLive, nextVideo, playerLink, previewOf, videoLink, videoMarks, withLinks } from './content';

const KEEP_EVERY = 5000; // the spot goes into the library here this often while a video plays
const SEND_EVERY = 90000; // and to the account this often

const EMPTY = {
    selected: null, stream: null, metaItem: null, subtitles: [], nextVideo: null, live: null, seriesInfo: null, libraryItem: null,
    streamState: null, supporterSubtitles: { ready: false, autoSync: null }, title: null, addon: null,
};

type Session = {
    selected: Json,
    link: Json, // the stream as the player gets it
    meta: Json | null, // {type: 'Loading' | 'Ready' | 'Err', content}
    metaId: string | null,
    videoId: string | null,
    subtitles: Map<string, Json[]>,
    subtitlesFor: string | null,
    next: Json | null, // the next episode's source from the same release, when auto-play doesn't pick one
    streamState: Json | null,
    startedAt: number,
    startedFrom: number,
    time: number,
    duration: number,
    moved: boolean, // the clock went on since the spot was last kept
    keptAt: number,
    sentAt: number,
    progressed: boolean,
    paused: boolean,
    finished: boolean, // its last spot is saved
};

export default class PlayerModel {
    private engine: Engine;
    private changed: () => void;
    private loadMeta: (base: string, type: string, id: string) => Promise<Json>;
    private now: Session | null = null;

    constructor(engine: Engine, loadMeta: (base: string, type: string, id: string) => Promise<Json>, changed: () => void) {
        this.engine = engine;
        this.loadMeta = loadMeta;
        this.changed = changed;
        window.addEventListener('pagehide', () => this.leave(true));
    }

    private meta(s: Session | null = this.now): Json | null {
        return s?.meta?.type === 'Ready' ? s.meta.content : null;
    }

    private spot(s: Session): number {
        const state = s.metaId ? this.engine.item(s.metaId)?.state : null;
        return state && state.video_id === s.videoId ? state.timeOffset ?? 0 : 0;
    }

    // ---------------------------------------------------------------- what plays

    load(args: Json) {
        const metaPath = args.metaRequest?.path ?? null;
        const metaId: string | null = metaPath?.id ?? null, videoId: string | null = args.streamRequest?.path?.id ?? null;
        const before = this.now;
        const same = before !== null && before.metaId === metaId && before.videoId === videoId;
        // Another source for the same video only keeps the spot; another video closes this one.
        if (same) this.keep(true);
        else this.leave();
        const s: Session = {
            selected: args, link: withLinks(args.stream), meta: metaPath ? { type: 'Loading' } : null, metaId, videoId,
            subtitles: new Map(), subtitlesFor: null, next: null, streamState: same && before.streamState ? this.sameLanguages(before.streamState) : this.savedTracks(metaId, args.stream),
            startedAt: Date.now(), startedFrom: 0, time: 0, duration: 0, moved: false, keptAt: Date.now(), sentAt: Date.now(),
            progressed: false, paused: false, finished: false,
        };
        this.now = s;
        s.startedFrom = this.spot(s);
        if (same && before.meta?.type === 'Ready') {
            s.meta = before.meta;
            void this.findNext(s);
        } else if (metaPath) {
            this.loadMeta(args.metaRequest.base, metaPath.type, metaPath.id).then((meta) => {
                s.meta = { type: 'Ready', content: meta };
            }, (e) => {
                console.warn('Codio engine: the title\'s details didn\'t load', e);
                s.meta = { type: 'Err', content: { message: String(e?.message ?? e) } };
            }).then(() => {
                if (this.now !== s) return;
                this.changed();
                void this.findNext(s);
            });
        }
        this.loadSubtitles(null);
        this.changed();
    }

    unload() {
        if (!this.now) return;
        this.leave();
        this.now = null;
        this.changed();
    }

    /** Without auto-play the next episode uses the same release group as this one, when the addon has it. */
    private async findNext(s: Session) {
        const meta = this.meta(s), video = meta && s.videoId ? nextVideo(meta, s.videoId) : null;
        const group = s.selected.stream?.behaviorHints?.bingeGroup;
        const base = s.selected.streamRequest?.base;
        if (!video || !group || !base) return;
        const addon = this.engine.addons().find((a) => a.transportUrl === base);
        const [request] = addon ? core('addonRequests', { addons: [addon], resource: 'stream', type: meta.type, id: video.id }) : [];
        if (!request) return;
        try {
            const streams: Json[] = core('addonStreams', { answer: await fetchJson(request.url), addon: request.addon });
            s.next = streams.find((x) => x.behaviorHints?.bingeGroup === group) ?? null;
            if (this.now === s && s.next) this.changed();
        } catch (_e) { /* the next episode opens its page instead */ }
    }

    // ---------------------------------------------------------------- subtitles

    /** Asks the subtitle addons once something is known about the file (its name, size or hash helps them match). */
    loadSubtitles(params: Json | null) {
        const s = this.now, path = s?.selected.subtitlesPath;
        if (!s || !path) return;
        const hints = s.selected.stream?.behaviorHints ?? {};
        const extra = ([
            ['videoHash', hints.videoHash ?? params?.hash],
            ['videoSize', hints.videoSize ?? params?.size],
            ['filename', hints.filename ?? params?.filename],
        ] as [string, unknown][]).filter(([, v]) => v !== null && v !== undefined);
        if (extra.length === 0 && !params) return;
        const query = extra.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
        if (s.subtitlesFor === query) return;
        s.subtitlesFor = query;
        const requests: Json[] = core('addonRequests', { addons: this.engine.addons(), resource: 'subtitles', type: path.type, id: path.id });
        requests.forEach((r) => {
            fetchJson(query ? r.url.replace(/\.json$/, `/${query}.json`) : r.url).then((answer) => {
                if (this.now !== s || s.subtitlesFor !== query) return;
                s.subtitles.set(r.transportUrl, (Array.isArray(answer?.subtitles) ? answer.subtitles : [])
                    .filter((t: Json) => t && typeof t.url === 'string' && typeof t.lang === 'string')
                    .map((t: Json) => ({ ...t, id: `${r.transportUrl}_${t.id}`, addonSubtitleId: t.id, addonTransportUrl: r.transportUrl, origin: r.addon })));
                this.changed();
            }, (e) => console.warn(`Codio engine: no subtitles from ${r.addon}`, e));
        });
    }

    // ---------------------------------------------------------------- sound, subtitle and speed choices

    /** The choices made for this title: all of them for the same file, the ones that carry over for any other. */
    private savedTracks(metaId: string | null, stream: Json): Json | null {
        const saved = metaId ? this.engine.tracks(metaId) : null;
        if (!saved?.state) return null;
        const state = saved.state;
        if (saved.url === stream?.url) return state;
        const group = stream?.behaviorHints?.bingeGroup;
        if (group && saved.group === group) return this.sameLanguages(state);
        // Another release: its tracks are numbered differently and its picture can have another shape, so only languages count.
        const { videoScale: _v, subtitleTrack, ...rest } = this.sameLanguages(state);
        return { ...rest, ...(subtitleTrack?.language ? { subtitleTrack } : {}) };
    }

    /** What was picked in one file, for another file of the same video: the languages, not the delays. */
    private sameLanguages(state: Json): Json {
        const { subtitleTrack, audioTrack, subtitleDelay: _s, audioDelay: _a, ...rest } = state;
        return {
            ...rest,
            ...(subtitleTrack && (subtitleTrack.embedded || subtitleTrack.language) ? { subtitleTrack } : {}),
            ...(audioTrack?.language ? { audioTrack } : {}),
        };
    }

    /** What plays: the title and episode its sources are asked for. */
    selected(): Json | null {
        return this.now?.selected ?? null;
    }

    tracksChanged(state: Json) {
        const s = this.now;
        if (!s) return;
        s.streamState = state;
        if (s.metaId) this.engine.saveTracks(s.metaId, { url: s.selected.stream?.url, group: s.selected.stream?.behaviorHints?.bingeGroup, state });
        this.changed();
    }

    // ---------------------------------------------------------------- the spot

    timeChanged(time: number, duration: number) {
        const s = this.now;
        if (!s || s.finished) return;
        // Right after a start the clock can still be the previous video's.
        if (!s.progressed && time > s.startedFrom + 30000 && Date.now() - s.startedAt < 3000) return;
        if (time <= 0 || (duration <= 0 && !this.engine.item(s.metaId ?? '') && !this.meta(s))) return;
        if (time !== s.time) s.moved = true;
        s.time = time;
        s.duration = duration;
        if (!s.paused) s.progressed = true;
        if (Date.now() - s.keptAt >= KEEP_EVERY) this.keep(Date.now() - s.sentAt >= SEND_EVERY);
    }

    seek(time: number, duration: number) {
        const s = this.now;
        if (!s) return;
        s.finished = false;
        // What was watched up to here counts, the jump doesn't.
        this.keep(false);
        s.time = time;
        s.duration = duration;
        const item = s.metaId ? this.engine.item(s.metaId) : null;
        if (item && item.state?.video_id === s.videoId) this.engine.put(core('librarySeek', { item, time, duration, now: Date.now() }), false);
    }

    pausedChanged(paused: boolean) {
        const s = this.now;
        if (!s) return;
        s.paused = paused;
        if (paused) this.keep(true);
    }

    /** The library item with the time so far; null when there is nothing to keep. */
    private progress(s: Session): Json | null {
        const meta = this.meta(s), item = s.metaId ? this.engine.item(s.metaId) : null;
        if (!s.videoId || !(meta || item)) return null;
        return core('libraryProgress', {
            item, meta: meta ? previewOf(meta) : {}, videos: meta ? videoMarks(meta.videos) : [],
            videoId: s.videoId, time: s.time, duration: s.duration, now: Date.now(),
        }).item;
    }

    private keep(send: boolean, closing = false) {
        const s = this.now;
        if (!s || s.finished || !s.moved) return;
        const item = this.progress(s);
        if (!item) return;
        s.moved = false;
        s.keptAt = Date.now();
        if (send) s.sentAt = Date.now();
        this.engine.put(item, send, closing);
    }

    /** The video ended or is left: past the credits, the title goes on to the next episode (or back to its start). */
    leave(closing = false) {
        const s = this.now;
        if (!s || s.finished) return;
        this.keep(false);
        const item = s.metaId ? this.engine.item(s.metaId) : null;
        if (!item || item.state?.video_id !== s.videoId || !s.progressed) return;
        s.finished = !closing;
        const meta = this.meta(s);
        this.engine.put(core('libraryStopped', {
            item, nextVideoId: (meta && s.videoId && nextVideo(meta, s.videoId)?.id) || null, progressed: true, failed: false,
        }), true, closing);
    }

    /** "Next episode" pressed: this one starts over when it's opened again. */
    skipToNext() {
        const s = this.now;
        if (!s || s.finished) return;
        this.leave();
        const item = s.metaId ? this.engine.item(s.metaId) : null;
        if (item && item.state?.video_id === s.videoId) {
            this.engine.put(core('librarySeek', { item, time: 1, duration: item.state.duration ?? 0, now: Date.now() }));
        }
        s.finished = true;
    }

    markWatched(ids: string[], watched: boolean) {
        const s = this.now, meta = this.meta(s);
        if (!s || !meta || !s.metaId || ids.length === 0) return;
        this.keep(false);
        this.engine.put(core('libraryMarkVideos', {
            item: this.engine.item(s.metaId), meta: previewOf(meta), videos: videoMarks(meta.videos), ids, watched, now: Date.now(),
        }));
        this.changed();
    }

    markSeason(season: number, watched: boolean) {
        this.markWatched((this.meta()?.videos ?? []).filter((v: Json) => v.season === season).map((v: Json) => v.id), watched);
    }

    // ---------------------------------------------------------------- what the player reads

    state(): Json {
        const s = this.now;
        if (!s) return EMPTY;
        const { selected, link, videoId } = s;
        const meta = this.meta(s), item = s.metaId ? this.engine.item(s.metaId) : null;
        const watched = new Set<string>(meta && item ? core('libraryWatchedIds', { item, videos: videoMarks(meta.videos) }) : []);
        const scheduled = !!meta?.behaviorHints?.hasScheduledVideos;
        const video = (v: Json): Json => ({
            ...v, scheduled, watched: watched.has(v.id),
            upcoming: scheduled && !!v.released && Date.parse(v.released) > Date.now(),
            progress: v.id === videoId && item?.state?.duration > 0 ? item.state.timeOffset / item.state.duration * 100 : null,
            deepLinks: { metaDetailsStreams: videoLink(meta.type, meta.id, v.id), player: null, externalPlayer: null },
        });
        const current = meta?.videos.find((v: Json) => v.id === videoId) ?? null;
        const numbered = typeof current?.season === 'number';
        const upNext = meta && videoId ? nextVideo(meta, videoId) : null;
        const next = upNext ? video(upNext) : null;
        if (next && s.next) {
            next.deepLinks.player = playerLink(s.next, {
                streamBase: selected.streamRequest.base, metaBase: selected.metaRequest.base, type: meta.type, id: meta.id, videoId: next.id,
            });
        }
        const addon = this.engine.addons().find((a) => a.transportUrl === selected.streamRequest?.base);
        return {
            ...EMPTY,
            selected: { ...selected, stream: link },
            stream: typeof link.url === 'string' ? { type: 'Ready', content: link } : { type: 'Err', content: { message: 'Codio can\'t play this kind of source' } },
            metaItem: meta ? { type: 'Ready', content: { ...meta, videos: meta.videos.map(video) } } : s.meta,
            subtitles: Array.from(s.subtitles.values()).flat(),
            nextVideo: next,
            seriesInfo: numbered ? { season: current.season, episode: current.episode } : null,
            libraryItem: item ? { _id: item._id, state: { timeOffset: item.state?.timeOffset ?? 0, video_id: item.state?.video_id ?? null } } : null,
            streamState: s.streamState,
            title: !meta ? link.name ?? null :
                !current || isLive(meta) || meta.behaviorHints?.defaultVideoId ? meta.name :
                    `${meta.name} - ${current.title}${numbered ? ` (${current.season}x${current.episode})` : ''}`,
            addon: addon ? { transportUrl: addon.transportUrl, manifest: addon.manifest } : null,
        };
    }
}
