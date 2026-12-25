// Codio's engine as the screens see it: a state per model (getState / stateNow) and actions (dispatch).
// The models and shapes follow the account data Codio shares with Stremio's servers.

import Engine, { core, fetchJson, type Json } from './engine';
import { decodeStream, encodeStream, playerLink, previewOf, toMetaItem, videoLink, videoMarks, withLinks, isLive } from './content';
import PlayerModel from './player';
import { check, plan } from './health';

const PAGE = 100;
const META_KEPT = 10 * 60000;
const TYPE_ORDER = ['movie', 'series', 'channel', 'tv'];
const SORTS = ['lastwatched', 'name', 'namereverse', 'timeswatched', 'watched', 'notwatched'];

const NO_SERVER = { type: 'Err', content: { message: 'Codio plays sources directly' } };
const STREAMING_SERVER = {
    selected: null, baseUrl: null, remoteUrl: null, settings: NO_SERVER, torrent: null, statistics: NO_SERVER, playbackDevices: null,
    networkInfo: null, deviceInfo: null, casting: null,
};

type Loading = { addon: Json, url: string, content: Json };
type Details = { selected: Json, metas: Loading[], streams: Loading[], streamsFor: string | null };

const failed = (e: any) => ({ type: 'Err', content: { type: 'Other', content: String(e?.message ?? e), message: String(e?.message ?? e) } });

const createNativeTransport = (): CoreTransport => {
    const send = (message: Json) => window.onCoreEvent?.(message);
    const changed = (...models: string[]) => send({ name: 'NewState', args: models });
    const engine = new Engine({
        changed: (what) => what === 'ctx' ?
            changed('ctx', 'meta_details', 'remote_addons', 'addon_details')
            :
            changed('ctx', 'continue_watching_preview', 'library', 'meta_details', 'player'),
        event: (event, args) => send({ name: 'CoreEvent', args: { event, args } }),
    });

    // ---- Titles: an answer is kept for a while, so the player doesn't ask again for what the title's page just showed.
    const metas = new Map<string, { at: number, meta: Promise<Json> }>();
    const metaAt = (url: string): Promise<Json> => {
        const kept = metas.get(url);
        if (kept && Date.now() - kept.at < META_KEPT) return kept.meta;
        const meta = fetchJson(url).then(toMetaItem);
        metas.set(url, { at: Date.now(), meta });
        meta.catch(() => metas.delete(url));
        if (metas.size > 40) metas.delete(metas.keys().next().value as string);
        return meta;
    };
    const metaUrl = (base: string, type: string, id: string) =>
        `${base.replace(/\/manifest\.json$/, '')}/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;

    const player = new PlayerModel(engine, (base, type, id) => metaAt(metaUrl(base, type, id)), () => changed('player'));

    // ---- The title page
    let details: Details | null = null;
    const ask = (resource: string, type: string, id: string): Loading[] =>
        core('addonRequests', { addons: engine.addons(), resource, type, id }).map((r: Json) => ({
            addon: engine.addons().find((a) => a.transportUrl === r.transportUrl), url: r.url, content: { type: 'Loading' },
        }));
    const OUT = { type: 'Err', content: { type: 'Other', content: 'Not answering lately', message: 'Not answering lately' } };
    /**
     * Asks each addon for its part. One that doesn't answer lately (./health) isn't waited for: it counts as failed from
     * the start, and what it sends after all is still added.
     */
    const askAll = (d: Details, list: Loading[], answer: (from: Loading, late: boolean) => Promise<Json>) => {
        plan(list.map((from) => from.url), true).forEach((p, i) => {
            if (p !== 'ask') list[i].content = OUT;
            if (p !== 'skip') settle(d, list[i], answer(list[i], p === 'check'));
        });
    };
    const settle = (d: Details, from: Loading, answer: Promise<Json>) => {
        const done = (content: Json) => {
            from.content = content;
            if (details === d && (d.metas.includes(from) || d.streams.includes(from))) changed('meta_details');
        };
        answer.then((content) => done({ type: 'Ready', content }), (e) => {
            console.warn(`Codio engine: ${from.addon.manifest?.name} didn't answer`, e);
            done(failed(e));
        });
    };
    const askStreams = (d: Details, path: Json) => {
        d.streamsFor = path.id;
        d.streams = ask('stream', path.type, path.id);
        askAll(d, d.streams, (from, late) => fetchJson(from.url, late ? { cache: 'no-cache' } : {})
            .then((answer) => core('addonStreams', { answer, addon: from.addon.manifest?.name ?? 'Addon' })));
    };
    const loadDetails = ({ metaPath, streamPath, guessStream }: Json) => {
        const same = details?.selected.metaPath.id === metaPath.id && details?.selected.metaPath.type === metaPath.type;
        const d: Details = same && details ? details : { selected: null, metas: [], streams: [], streamsFor: null };
        d.selected = { metaPath, streamPath, guessStream };
        details = d;
        if (!same || d.metas.every((m) => m.content.type === 'Err')) {
            d.metas = ask('meta', metaPath.type, metaPath.id);
            askAll(d, d.metas, (from) => metaAt(from.url).then((meta) => {
                // A channel or a single video has one thing to play: its sources load with the page.
                if (details === d && guessStream && !d.selected.streamPath) {
                    const id = isLive(meta) ? meta.id : meta.behaviorHints.defaultVideoId;
                    if (id) {
                        d.selected = { ...d.selected, streamPath: { resource: 'stream', type: metaPath.type, id, extra: [] } };
                        askStreams(d, d.selected.streamPath);
                    }
                }
                return meta;
            }));
        }
        if (!streamPath) {
            d.streams = [];
            d.streamsFor = null;
        } else if (d.streamsFor !== streamPath.id || d.streams.every((s) => s.content.type === 'Err')) {
            askStreams(d, streamPath);
        }
        changed('meta_details');
    };
    // A popular film has thousands of sources, and this state is read again each time an addon answers: an answer's
    // links are made once, and the same list is handed out until something in its address changes.
    const linked = new WeakMap<object, { at: string, list: Json[] }>();
    const withPlayerLinks = (answer: Json[], at: { streamBase: string, metaBase: string, type: string, id: string, videoId: string }): Json[] => {
        const key = JSON.stringify(at);
        const kept = linked.get(answer);
        if (kept && kept.at === key) return kept.list;
        const list = answer.map((stream: Json) => withLinks(stream, playerLink(stream, at)));
        linked.set(answer, { at: key, list });
        return list;
    };
    /** Without the addons that don't answer lately (those due for another try get it in the background). */
    const waitedFor = (list: Loading[]): Loading[] => {
        const plans = plan(list.map((from) => from.url), false);
        return list.filter((from, i) => {
            if (plans[i] === 'check') check(from.url);
            return plans[i] === 'ask';
        });
    };
    /** The sources of what plays: what its page found (slow addons answer after Play), or what the addons say now. */
    const playerSources = async (again: boolean): Promise<Json[]> => {
        const { streamRequest, metaRequest } = player.selected() ?? {};
        if (!streamRequest || !metaRequest) return [];
        const { type, id: videoId } = streamRequest.path;
        const known = !again && details !== null && details.streamsFor === videoId ? details.streams : null;
        const answers: { base: string, streams: Json[] }[] = known ?
            known.filter((s) => s.content.type === 'Ready').map((s) => ({ base: s.addon.transportUrl, streams: s.content.content }))
            :
            await Promise.all(waitedFor(ask('stream', type, videoId)).map(async (from) => ({
                base: from.addon.transportUrl,
                streams: await fetchJson(from.url, { cache: 'no-cache' })
                    .then((answer) => core('addonStreams', { answer, addon: from.addon.manifest?.name ?? 'Addon' }), () => []),
            })));
        return answers.flatMap(({ base, streams }) => streams.map((stream) =>
            withLinks(stream, playerLink(stream, { streamBase: base, metaBase: metaRequest.base, type, id: metaRequest.path.id, videoId }))));
    };
    const detailsState = (): Json => {
        if (!details) return { selected: null, metaItem: null, libraryItem: null, streams: [], title: null, ratingInfo: null };
        const { selected, metas: found, streams } = details;
        const from = found.find((m) => m.content.type === 'Ready') ?? found.find((m) => m.content.type === 'Loading') ?? found[0] ?? null;
        const { type, id } = selected.metaPath;
        const item = engine.item(id);
        const meta = from?.content.type === 'Ready' ? from.content.content : null;
        let content = from?.content ?? null;
        if (meta) {
            const watched = new Set<string>(item ? core('libraryWatchedIds', { item, videos: videoMarks(meta.videos) }) : []);
            const scheduled = !!meta.behaviorHints.hasScheduledVideos;
            content = {
                type: 'Ready',
                content: {
                    ...meta,
                    inLibrary: !!item && !item.removed,
                    watched: (item?.state?.timesWatched ?? 0) > 0,
                    deepLinks: { metaDetailsVideos: `#/detail/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, metaDetailsStreams: null, player: null },
                    videos: meta.videos.map((v: Json) => ({
                        ...v, scheduled, watched: watched.has(v.id),
                        upcoming: scheduled && !!v.released && Date.parse(v.released) > Date.now(),
                        progress: item?.state?.video_id === v.id ? progressOf(item) : null,
                        deepLinks: { metaDetailsStreams: videoLink(type, id, v.id), player: null, externalPlayer: null },
                    })),
                },
            };
        }
        // An addon can put the sources in the title itself (a debrid service's own files).
        const own = meta && details.streamsFor ? meta.videos.find((v: Json) => v.id === details?.streamsFor)?.streams ?? [] : [];
        const lists = own.length > 0 && from ? [{ addon: from.addon, content: { type: 'Ready', content: core('addonStreams', { answer: { streams: own }, addon: from.addon.manifest?.name ?? 'Addon' }) } }] : streams;
        return {
            selected,
            title: meta?.name ?? null,
            ratingInfo: null,
            libraryItem: item,
            // No addon for this kind of title: say so instead of loading for good.
            metaItem: from ? { addon: from.addon, content } : { addon: null, content: failed('None of your addons knows this title') },
            streams: lists.map((s) => ({
                addon: s.addon,
                content: s.content.type !== 'Ready' ? s.content : {
                    type: 'Ready',
                    content: withPlayerLinks(s.content.content, {
                        streamBase: s.addon.transportUrl, metaBase: from?.addon.transportUrl ?? s.addon.transportUrl, type, id, videoId: details?.streamsFor ?? id,
                    }),
                },
            })),
        };
    };

    // ---- Library and Continue Watching
    const progressOf = (item: Json) => item.state?.timeOffset > 0 && item.state?.duration > 0 ? item.state.timeOffset / item.state.duration * 100 : 0;
    const shown = (item: Json): Json => ({
        _id: item._id, name: item.name, type: item.type, poster: item.poster || null, posterShape: item.posterShape ?? 'poster',
        progress: progressOf(item), watched: (item.state?.timesWatched ?? 0) > 0, state: { video_id: item.state?.video_id ?? null },
        notifications: engine.alerts.find((a) => a.showId === item._id)?.count ?? 0,
    });
    const watching = (): Json => {
        const list: Json[] = core('libraryContinueWatching', Array.from(engine.items.values())).filter((i: Json) => !isLive(i));
        // Shows with a new episode out come first.
        const fresh = engine.alerts.map((a) => engine.item(a.showId)).filter(Boolean);
        const first = new Set(fresh.map((i) => i._id));
        return { items: [...fresh, ...list.filter((i) => !first.has(i._id))].slice(0, PAGE).map(shown), deepLinks: { library: '#/continuewatching' } };
    };
    let library: { type: string | null, sort: string, page: number } | null = null;
    const libraryState = (): Json => {
        const kept = Array.from(engine.items.values()).filter((i) => !i.removed && !String(i._id).startsWith('codio:'));
        const place = (t: string) => t === 'other' ? 99 : TYPE_ORDER.includes(t) ? TYPE_ORDER.indexOf(t) : 50;
        const types = Array.from(new Set(kept.map((i) => String(i.type)))).sort((a, b) => place(a) - place(b) || a.localeCompare(b));
        const { type, sort, page } = library ?? { type: null, sort: SORTS[0], page: 1 };
        const last = (i: Json) => i.state?.lastWatched ? Date.parse(i.state.lastWatched) || 0 : 0;
        const seen = (i: Json) => i.state?.timesWatched ?? 0;
        const done = (i: Json) => seen(i) > 0 ? 1 : 0;
        const made = (i: Json) => Date.parse(i._ctime) || 0;
        const name = (i: Json) => String(i.name ?? '').toLowerCase();
        const byName = (a: Json, b: Json) => name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0;
        const orders: Record<string, (a: Json, b: Json) => number> = {
            lastwatched: (a, b) => last(b) - last(a),
            name: byName,
            namereverse: (a, b) => byName(b, a),
            timeswatched: (a, b) => seen(b) - seen(a),
            watched: (a, b) => done(b) - done(a) || last(b) - last(a) || made(b) - made(a),
            notwatched: (a, b) => done(a) - done(b) || last(a) - last(b) || made(a) - made(b),
        };
        const all = kept.filter((i) => type === null || i.type === type).sort(orders[sort] ?? orders.lastwatched);
        return {
            selected: library ? { request: { type, sort, page } } : null,
            selectable: {
                types: [null, ...types].map((t) => ({ type: t, selected: library !== null && t === type })),
                sorts: SORTS.map((s) => ({ sort: s, selected: library !== null && s === sort })),
                nextPage: library !== null && all.length > page * PAGE,
            },
            catalog: library ? all.slice(0, page * PAGE).map(shown) : [],
        };
    };

    // ---- Addons to add
    let remote: { request: Json, content: Json } | null = null;
    const loadRemote = (request: Json) => {
        const r = remote = { request, content: { type: 'Loading' } as Json };
        const base = String(request.base).replace(/\/manifest\.json$/, '');
        fetchJson(`${base}/addon_catalog/${encodeURIComponent(request.path.type)}/${encodeURIComponent(request.path.id)}.json`).then((answer) => {
            r.content = { type: 'Ready', content: (Array.isArray(answer?.addons) ? answer.addons : []).filter((a: Json) => a?.transportUrl && a.manifest) };
        }, (e) => { r.content = failed(e); }).then(() => { if (remote === r) changed('remote_addons'); });
        changed('remote_addons');
    };
    let opened: { transportUrl: string, content: Json } | null = null;
    const openAddon = (transportUrl: string) => {
        const o = opened = { transportUrl, content: { type: 'Loading' } as Json };
        fetchJson(transportUrl).then((manifest) => {
            if (!manifest || typeof manifest.id !== 'string' || !Array.isArray(manifest.resources)) throw new Error('This link isn\'t an addon');
            o.content = { type: 'Ready', content: { transportUrl, manifest, flags: { official: false, protected: false } } };
        }).catch((e) => { o.content = failed(e); }).then(() => { if (opened === o) changed('addon_details'); });
        changed('addon_details');
    };

    // ---- What the screens read
    const state = (model: string): Json => {
        switch (model) {
            case 'ctx': return {
                profile: { ...engine.profile, addons: engine.addons(), settings: engine.settings(), hasPremium: false, features: {} },
                notifications: {
                    items: Object.fromEntries(engine.alerts.map((a) => [a.showId, Array.from({ length: a.count }, () => ({ metaId: a.showId, videoId: a.videoId, videoReleased: new Date(a.released).toISOString() }))])),
                    lastUpdated: null, created: null,
                },
                contentSettings: [], streamPresets: [], searchHistory: [], events: { modal: null, notification: null },
                streamingServerUrls: [], userProfiles: [], remoteConfig: {},
            };
            case 'continue_watching_preview': return watching();
            case 'library': return libraryState();
            case 'meta_details': return detailsState();
            case 'player': return player.state();
            case 'streaming_server': return STREAMING_SERVER;
            case 'local_search': return { items: [] };
            case 'remote_addons': {
                const installed = new Set(engine.addons().map((a) => a.transportUrl));
                const content = remote?.content.type === 'Ready' ?
                    { type: 'Ready', content: remote.content.content.map((a: Json) => ({ ...a, installed: installed.has(a.transportUrl) })) } : remote?.content;
                return { selected: remote ? { request: remote.request } : null, selectable: { catalogs: [], types: [] }, catalog: remote ? { content } : null };
            }
            case 'addon_details': return {
                selected: opened ? { transportUrl: opened.transportUrl } : null,
                localAddon: engine.addons().find((a) => a.transportUrl === opened?.transportUrl) ?? null,
                remoteAddon: opened ? { transportUrl: opened.transportUrl, content: opened.content } : null,
            };
            default: return {};
        }
    };

    // ---- What the screens ask for
    const account = async (action: string, args: Json) => {
        switch (action) {
            case 'Authenticate': return engine.authenticate(args);
            case 'Logout': return engine.logout();
            case 'InstallAddon': return engine.addon('accountInstall', args);
            case 'UninstallAddon': return engine.addon('accountUninstall', args);
            case 'UpdateSettings': return engine.updateSettings(args);
            case 'AddToLibrary': return engine.add(previewOf(args));
            case 'RemoveFromLibrary': return engine.remove(String(args));
            case 'RewindLibraryItem': return engine.rewind(String(args));
            case 'DismissNotificationItem': return engine.dismissEpisodes(String(args));
            case 'PullUserFromAPI': return engine.pullUser();
            case 'PullAddonsFromAPI': return engine.refreshAddons();
            case 'SyncLibraryWithAPI': return engine.syncLibrary();
            case 'PullNotifications': return engine.checkEpisodes();
        }
    };
    // Which event a failed action is an error of, for the screens that wait for it.
    const EVENT_OF: Record<string, string> = { Authenticate: 'UserAuthenticated', InstallAddon: 'AddonInstalled', UninstallAddon: 'AddonUninstalled' };

    const play = (action: string, args: Json) => {
        switch (action) {
            case 'TimeChanged': return player.timeChanged(args.time, args.duration);
            case 'Seek': return player.seek(args.time, args.duration);
            case 'PausedChanged': return player.pausedChanged(args.paused);
            case 'VideoParamsChanged': return args.videoParams ? player.loadSubtitles(args.videoParams) : undefined;
            case 'StreamStateChanged': return player.tracksChanged(args.state);
            case 'Ended': return player.leave();
            case 'NextVideo': return player.skipToNext();
            case 'MarkVideoAsWatched': return player.markWatched([args[0].id], args[1]);
            case 'MarkSeasonAsWatched': return player.markSeason(args[0], args[1]);
        }
    };

    const load = (model: string, args: Json) => {
        switch (model) {
            case 'MetaDetails': return loadDetails(args);
            case 'Player': return player.load(args);
            case 'CatalogWithFilters': return loadRemote(args.request);
            case 'AddonDetails': return openAddon(args.transportUrl);
            case 'LibraryWithFilters':
                library = { type: args.request.type ?? null, sort: args.request.sort ?? SORTS[0], page: 1 };
                return changed('library');
        }
    };

    const unload = (model?: string) => {
        if (model === 'meta_details') details = null;
        else if (model === 'player') player.unload();
        else if (model === 'library') library = null;
        else if (model === 'remote_addons') remote = null;
        else if (model === 'addon_details') opened = null;
        else return;
        changed(model);
    };

    const dispatch = async (message: Json, model?: string) => {
        const { action, args } = message;
        try {
            if (action === 'Load') load(args.model, args.args);
            else if (action === 'Unload') unload(model);
            else if (action === 'Player') play(args.action, args.args);
            else if (action === 'LibraryWithFilters' && library) {
                library = { ...library, page: library.page + 1 };
                changed('library');
            } else if (action === 'Ctx') {
                const { action: name, args: given } = args;
                account(name, given).catch((e) => {
                    console.error(`Codio engine: ${name} failed`, e);
                    if (EVENT_OF[name]) tellError(EVENT_OF[name], given, e);
                });
            }
        } catch (e) {
            console.error(`Codio engine: ${action} failed`, e);
        }
    };
    const tellError = (event: string, given: Json, e: any) =>
        send({ name: 'CoreEvent', args: { event: 'Error', args: { source: { event, args: { transport_url: given?.transportUrl ?? '' } }, error: { code: 1, type: 'Other', message: String(e?.message ?? e) } } } });

    return {
        init: async () => engine.start(),
        getState: async (model) => state(model),
        stateNow: (model) => state(model),
        dispatch,
        encodeStream: async (stream) => encodeStream(stream),
        decodeStream: async (stream) => await decodeStream(stream) as Stream,
        playerSources,
        analytics: async () => { /* Codio sends none */ },
    };
};

export default createNativeTransport;
