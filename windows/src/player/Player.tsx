// Codio's player for Windows: the video (mpv, drawn by Codio.exe under the page) with Codio's own controls on top,
// laid out like the other apps' players, adapted to a mouse and keyboard.
//
// Around the video: Skip Intro / Recap / Credits and Skip automatically, the Up Next card, "Are you still watching?",
// the sleep timer, auto-play's next source when one fails, the title's progress kept in the library, Send to TV's
// remote, and Your stats.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classnames from 'classnames';
import { useNavigate, useParams } from 'react-router';
import { useEngine, useModel, useProfile } from 'codio/engine';
import { useRouteActive } from 'codio/app/routeActive';
import { askAfter } from 'codio/routes/Codio/ratings';
import { useToast } from 'codio/app/toast';
import { useFullscreen } from 'codio/app/fullscreen';
import useGoBack from 'codio/app/useGoBack';
import { useAutoPlaySettings, toPath } from 'codio/autoplay';
import { codioCore } from 'codio/autoplay/core';
import { watchTick, watchStopped } from 'codio/routes/Codio/stats';
import * as sleepTimer from 'codio/routes/Codio/sleepTimer';
import { useVideo, type VideoError, type VideoScale } from './video';
import useTracks from './useTracks';
import { languageOf } from './languages';
import useAutoPlayFallback from './useAutoPlayFallback';
import useSourceWatch from './useSourceWatch';
import SkipButton, { useSkipSegments, imdbIdOf, episodeOf, insideSegment } from './SkipButton';
import UpNext, { upNextAt } from './UpNext';
import StillWatching, { mayContinue } from './StillWatching';
import SleepMenu from './SleepMenu';
import CastMenuView from './CastMenu';
import Buffering from './Buffering';
import AutoPlayIndicator from './AutoPlayIndicator';
import Controls, { type Panel } from './Controls';
import { AudioPanel, EpisodesPanel, SpeedPanel, SubtitlesPanel } from './panels';
import styles from './Player.less';

const CastMenu = CastMenuView as any;

const HIDE_AFTER = 3000;
const SCALES: VideoScale[] = ['fit', 'fill', 'stretch'];

const fileName = (stream: any): string | null => {
    const hinted = stream?.behaviorHints?.filename;
    if (typeof hinted === 'string' && hinted) return hinted;
    try {
        const last = new URL(stream?.url).pathname.split('/').filter(Boolean).pop();
        return last ? decodeURIComponent(last) : null;
    } catch (_e) {
        return null;
    }
};

const Player = () => {
    const { stream: streamParam, streamTransportUrl, metaTransportUrl, type, id, videoId } = useParams();
    const navigate = useNavigate();
    const goBack = useGoBack();
    const engine = useEngine();
    const toast = useToast();
    const active = useRouteActive();
    const profile = useProfile() as any;
    const settings = profile.settings ?? {};
    const [autoPlay] = useAutoPlaySettings();
    const [fullscreen, setFullscreen] = useFullscreen();

    // ---- what plays: the source in the address, and the player model the engine keeps for it
    const [stream, setStream] = useState<any>(undefined);
    useEffect(() => {
        let current = true;
        setStream(undefined);
        if (typeof streamParam !== 'string') return;
        engine.transport.decodeStream(streamParam).then((s) => current && setStream(s ?? null), () => current && setStream(null));
        return () => {
            current = false;
        };
    }, [streamParam]);
    const action = useMemo<DispatchAction | null>(() => {
        if (stream === undefined) return null;
        if (stream === null) return { action: 'Unload' };
        return {
            action: 'Load',
            args: {
                model: 'Player',
                args: {
                    stream,
                    streamRequest: streamTransportUrl && type && videoId ? { base: streamTransportUrl, path: { resource: 'stream', type, id: videoId, extra: [] } } : null,
                    metaRequest: metaTransportUrl && type && id ? { base: metaTransportUrl, path: { resource: 'meta', type, id, extra: [] } } : null,
                    subtitlesPath: type && videoId ? { resource: 'subtitles', type, id: videoId, extra: [] } : null,
                },
            },
        };
    }, [stream, streamTransportUrl, metaTransportUrl, type, id, videoId]);
    const player = useModel({ model: 'player', action }) as any;
    const tell = useCallback((name: string, args?: object) => {
        void engine.transport.dispatch({ action: 'Player', args: { action: name, args } });
    }, [engine]);

    const meta = player.metaItem?.type === 'Ready' ? player.metaItem.content : null;
    const isMovie = meta?.type === 'movie';
    const isLive = !!player.live;
    const nextVideo = isLive ? null : player.nextVideo;
    const link = player.stream?.type === 'Ready' ? player.stream.content : null;
    const source = link && typeof link.url === 'string' ? `${videoId ?? ''}|${link.url}` : null;

    // ---- the video
    const container = useRef<HTMLDivElement>(null);
    const video = useVideo(container);
    const { state, backend } = video;
    const [error, setError] = useState<VideoError | null>(null);
    // Goes up to open the same source again, after it dropped.
    const [opened, setOpened] = useState(0);

    useEffect(() => {
        setError(null);
        video.reset();
        if (!source || !link) {
            backend.stop();
            return;
        }
        const resume = !isLive && player.libraryItem && player.selected?.streamRequest?.path &&
            player.libraryItem.state.video_id === player.selected.streamRequest.path.id ? player.libraryItem.state.timeOffset : 0;
        backend.load({
            url: link.url,
            start: resume > 0 ? resume : 0,
            hardwareDecoding: settings.hardwareDecoding !== false,
            surroundSound: !!settings.surroundSound,
            subtitleSize: typeof settings.subtitlesSize === 'number' ? settings.subtitlesSize : 100,
            subtitleColor: settings.subtitlesTextColor ?? '#FFFFFFFF',
            subtitleBackground: settings.subtitlesBackgroundColor ?? '#00000000',
        });
    }, [source, opened]);
    useEffect(() => () => backend.stop(), []);

    // How far this video got: closing the player near the end of a movie or a show's last episode asks for stars.
    const watched = useRef({ videoId, part: 0, meta, hasNext: !!nextVideo });
    if (watched.current.videoId !== videoId) watched.current = { videoId, part: 0, meta: null, hasNext: true };
    if (meta) Object.assign(watched.current, { meta, hasNext: !!nextVideo });
    if (state.time !== null && (state.duration ?? 0) > 0) watched.current.part = Math.max(watched.current.part, state.time / state.duration!);
    useEffect(() => () => {
        const { meta: m, part, hasNext } = watched.current;
        if (m) askAfter({ id: m.id, type: m.type, name: m.name }, part, hasNext);
    }, []);

    // Subtitle look changed in Settings while a video plays.
    useEffect(() => {
        backend.setSubtitleStyle(typeof settings.subtitlesSize === 'number' ? settings.subtitlesSize : 100, settings.subtitlesTextColor ?? '#FFFFFFFF', settings.subtitlesBackgroundColor ?? '#00000000');
    }, [settings.subtitlesSize, settings.subtitlesTextColor, settings.subtitlesBackgroundColor]);

    // ---- what the engine hears: the clock (it keeps the spot), pauses, seeks and the end
    const seekingTo = useRef<{ source: string | null, time: number } | null>(null);
    useEffect(() => {
        if (state.time === null || !state.loaded) return;
        tell('TimeChanged', { time: state.time, duration: state.duration ?? 0, device: 'windows' });
    }, [state.time]);
    useEffect(() => {
        if (state.paused !== null && state.loaded) tell('PausedChanged', { paused: state.paused });
    }, [state.paused]);
    useEffect(() => {
        // The file's name helps the subtitle addons find subtitles that fit it.
        if (state.loaded && link) tell('VideoParamsChanged', { videoParams: { hash: null, size: null, filename: fileName(link) } });
    }, [state.loaded, source]);
    const canSeek = state.loaded && !isLive && (state.duration ?? 0) > 0;
    const seek = useCallback((ms: number) => {
        if (!canSeek) return;
        const target = Math.max(0, Math.min(state.duration ?? 0, ms));
        seekingTo.current = { source, time: target };
        backend.seek(target);
        tell('Seek', { time: target, duration: state.duration ?? 0, device: 'windows' });
    }, [canSeek, state.duration, source]);

    // ---- tracks
    const saveTracks = useCallback((s: object) => tell('StreamStateChanged', { state: s }), [tell]);
    const tracks = useTracks({
        video, source, saved: player.streamState, addonSubtitles: player.subtitles ?? [],
        audioLanguage: settings.audioLanguage ?? null, subtitlesLanguage: settings.subtitlesLanguage ?? null, save: saveTracks,
    });
    const [scale, setScale] = useState<VideoScale>('fit');
    useEffect(() => {
        const saved = player.streamState?.videoScale;
        const next: VideoScale = saved === 'cover' || saved === 'fill' ? 'fill' : saved === 'stretch' ? 'stretch' : 'fit';
        setScale(next);
        backend.setScale(next);
        if (typeof player.streamState?.playbackSpeed === 'number') backend.setSpeed(player.streamState.playbackSpeed);
    }, [source]);
    const cycleScale = () => {
        const next = SCALES[(SCALES.indexOf(scale) + 1) % SCALES.length];
        setScale(next);
        backend.setScale(next);
        tracks.keep({ videoScale: next });
        toast.show({ title: next === 'fit' ? 'Fit to screen' : next === 'fill' ? 'Fill the screen' : 'Stretch', timeout: 1500 });
    };
    const setSpeed = (speed: number) => {
        backend.setSpeed(speed);
        tracks.keep({ playbackSpeed: speed });
    };

    // ---- auto-play: the next source when this one fails, doesn't start, or is smaller than it said
    const autoPlayFallback = useAutoPlayFallback({
        streamParam,
        videoState: state,
        videoSize: state.width && state.height ? { width: state.width, height: state.height } : null,
    });
    // ---- and in the middle of the video: another source goes on from the same spot when this one dies, when the
    // internet is too slow for it, or when a closer match turns up
    const sourceWatch = useSourceWatch({
        streamParam, videoId, stream, state, name: meta?.name ?? null, audioLanguage: settings.audioLanguage ?? null,
        runtime: meta?.videos?.find((v: any) => v.id === videoId)?.runtime ?? meta?.runtime ?? null,
        reload: useCallback(() => setOpened((n) => n + 1), []),
    });
    sourceWatch.failed.current = (message) => setError({ critical: true, message });
    const played = state.loaded && (state.time ?? 0) > 0;
    const onError = useCallback((e: VideoError) => {
        console.error('Codio player', e);
        if (e.critical) {
            if (played && !isLive && sourceWatch.lost('This source stopped.', true)) return;
            if (autoPlayFallback.handleError(e)) return;
            setError(e);
        } else {
            toast.show({ type: 'error', title: 'Player', message: e.message, timeout: 3000 });
        }
    }, [autoPlayFallback.handleError, played, isLive]);

    // ---- the next episode
    const [stillAsk, setStillAsk] = useState<any>(null);
    const nextPath = useCallback((deepLinks: any): string | null => {
        if (autoPlay.enabled && typeof deepLinks?.metaDetailsStreams === 'string') {
            const path = toPath(deepLinks.metaDetailsStreams);
            return path + (path.includes('?') ? '&' : '?') + 'autoplay=1&next=1';
        }
        if (deepLinks?.player) return toPath(deepLinks.player);
        if (deepLinks?.metaDetailsStreams) return toPath(deepLinks.metaDetailsStreams);
        return null;
    }, [autoPlay.enabled]);
    const playNext = useCallback(() => {
        if (!nextVideo) return;
        tell('NextVideo');
        const path = nextPath(nextVideo.deepLinks);
        if (path) navigate(path, { replace: true });
    }, [nextVideo, nextPath, tell]);
    // The next episode starting by itself (Up Next's countdown, skipped credits, the end): unless it's time to ask.
    const playNextByItself = useCallback(() => {
        if (!nextVideo) return;
        if (sleepTimer.stopsAtEndOf('video')) {
            goBack();
            return;
        }
        if (!mayContinue(autoPlay.stillWatching || 0)) {
            pausedNow.current = true;
            backend.setPaused(true);
            setStillAsk({ video: nextVideo });
            return;
        }
        playNext();
    }, [nextVideo, autoPlay.stillWatching, playNext, goBack]);

    const endedAt = useRef(0);
    const onEnded = useCallback(() => {
        endedAt.current = Date.now();
        tell('Ended');
        if (isLive) return;
        if (nextVideo && settings.bingeWatching !== false) playNextByItself();
        else goBack();
    }, [isLive, nextVideo, settings.bingeWatching, playNextByItself, goBack]);

    // The file ended. Near the end (or right after a seek there) that is the end of the video; anywhere else the
    // source stopped early, which counts as a failed source (auto-play tries the next one from the same spot).
    const ending = useRef({ onEnded, onError, time: state.time, duration: state.duration, source });
    ending.current = { onEnded, onError, time: state.time, duration: state.duration, source };
    useEffect(() => {
        const offEnded = video.on('ended', () => {
            const { time, duration, source: now } = ending.current;
            if (Date.now() - endedAt.current < 3000) return;
            const seekedToEnd = seekingTo.current?.source === now && duration !== null && seekingTo.current.time >= duration - 60000;
            if (time === null || duration === null || duration <= 0 || seekedToEnd || time >= duration - Math.max(60000, duration * 0.08)) {
                ending.current.onEnded();
            } else {
                ending.current.onError({ critical: true, code: 83, message: 'The video stopped before its end.' });
            }
        });
        const offError = video.on('error', (e) => ending.current.onError(e));
        return () => {
            offEnded();
            offError();
        };
    }, []);

    // ---- Skip Intro / Recap / Credits and the Up Next card (times from IntroDB, rules in core/src/player.rs)
    const episode = useMemo(() => episodeOf(videoId, meta), [videoId, meta]);
    const skipTimes = useSkipSegments(autoPlay.skipButtons !== false && !isLive, imdbIdOf(id, videoId, meta), episode?.season ?? null, episode?.episode ?? null);
    const seconds = state.time !== null ? state.time / 1000 : null;
    const length = state.duration !== null ? state.duration / 1000 : 0;
    const skipAction = useMemo(() => {
        if (skipTimes === null || seconds === null) return null;
        if (insideSegment(skipTimes.intro, seconds, 0.5)) return { label: 'Skip Intro', to: skipTimes.intro.end };
        if (insideSegment(skipTimes.recap, seconds, 0.5)) return { label: 'Skip Recap', to: skipTimes.recap.end };
        if (skipTimes.outro !== null && seconds >= skipTimes.outro.start && (length <= 0 || seconds < length - 1)) {
            if (nextVideo) return null; // the Up Next card takes over
            if (insideSegment(skipTimes.outro, seconds, 0.5) && length > 0 && skipTimes.outro.end < length - 5) return { label: 'Skip Credits', to: skipTimes.outro.end };
        }
        return null;
    }, [skipTimes, seconds, length, nextVideo]);

    const sleepVersion = sleepTimer.useSleepTimer();
    const [upNextDismissed, setUpNextDismissed] = useState<string | null>(null);
    const upNext = useMemo(() => {
        if (!nextVideo || seconds === null || upNextDismissed === videoId) return null;
        return upNextAt(skipTimes?.outro ?? null, seconds, length, settings.nextVideoNotificationDuration ?? 35000,
            // The sleep timer waits for the end of this episode: the card shows, but doesn't count down.
            settings.bingeWatching !== false && !sleepTimer.waitsForEndOf('video'));
    }, [nextVideo, seconds, length, upNextDismissed, videoId, skipTimes, settings.nextVideoNotificationDuration, settings.bingeWatching, sleepVersion]);
    const upNextFired = useRef<string | null>(null);
    useEffect(() => {
        if (!upNext?.fire || state.paused || upNextFired.current === videoId) return;
        upNextFired.current = videoId ?? null;
        playNextByItself();
    }, [upNext, state.paused, videoId, playNextByItself]);

    // Skip automatically (Settings > Playback): 1 = intros and recaps, 2 = credits too. Each once per episode; the
    // part a resume landed in is left alone, and nothing is skipped in the first 3 s.
    const autoSkipped = useRef<{ videoId: string | null, done: Record<string, boolean>, since: number, at: number }>({ videoId: null, done: {}, since: 0, at: -1 });
    useEffect(() => {
        const mode = autoPlay.autoSkip || 0;
        if (mode === 0 || seconds === null || state.paused) return;
        if (autoSkipped.current.videoId !== (videoId ?? null)) autoSkipped.current = { videoId: videoId ?? null, done: {}, since: Date.now(), at: -1 };
        if (autoSkipped.current.at < 0) {
            if (Date.now() - autoSkipped.current.since < 3000) return;
            autoSkipped.current.at = seconds;
        }
        const core = codioCore();
        if (skipTimes === null || !core) return;
        let m: any;
        try {
            m = core.call('playerMoment', {
                skip: skipTimes, t: seconds, hasNext: !!nextVideo, autoSkip: mode, done: Object.keys(autoSkipped.current.done), startedAt: autoSkipped.current.at,
            });
        } catch (e) {
            console.error('core playerMoment', e);
            return;
        }
        if (!m.auto) return;
        autoSkipped.current.done[m.auto] = true;
        if (m.toast) toast.show({ type: 'success', title: m.toast, timeout: 3000 });
        if (m.auto === 'credits') playNextByItself();
        else seek(m.autoTo * 1000);
    }, [autoPlay.autoSkip, skipTimes, seconds, state.paused, videoId, nextVideo, seek, playNextByItself]);

    // ---- Your stats, and the sleep timer
    useEffect(() => {
        if (isLive || seconds === null || !meta || state.paused) return;
        watchTick({ id: String(meta.id), type: String(meta.type), name: String(meta.name ?? ''), poster: typeof meta.poster === 'string' ? meta.poster : null }, seconds);
    }, [seconds]);
    useEffect(() => () => watchStopped(), []);
    const goBackRef = useRef(goBack);
    goBackRef.current = goBack;
    useEffect(() => {
        const off = sleepTimer.onSleep(() => goBackRef.current());
        return () => {
            off();
            // "End of this episode" ends with the player, unless the player only moved on to another episode.
            setTimeout(() => {
                if (!window.location.hash.startsWith('#/player')) sleepTimer.videoClosed();
            }, 1500);
        };
    }, []);

    // ---- playing and pausing
    // What was last asked for counts until the video reports it, so a quick second press undoes the first.
    const pausedNow = useRef<boolean | null>(null);
    useEffect(() => {
        pausedNow.current = state.paused;
    }, [state.paused]);
    const setPaused = useCallback((paused: boolean) => {
        pausedNow.current = paused;
        backend.setPaused(paused);
    }, []);
    const play = useCallback(() => setPaused(false), []);
    const pause = useCallback(() => setPaused(true), []);
    const togglePause = useCallback(() => {
        const now = pausedNow.current ?? state.paused;
        if (now === null) return;
        setPaused(!now);
    }, [state.paused]);
    const setVolume = useCallback((volume: number) => {
        backend.setVolume(volume);
        if (state.muted && volume > 0) backend.setMuted(false);
    }, [state.muted]);

    // Pause when minimized (Settings > Picture & sound).
    useEffect(() => {
        const onHidden = () => {
            if (document.hidden && settings.pauseOnMinimize) pause();
        };
        document.addEventListener('visibilitychange', onHidden);
        return () => document.removeEventListener('visibilitychange', onHidden);
    }, [settings.pauseOnMinimize]);

    // ---- Send to TV: a phone's remote reads this player and works it (routes/Codio/sendReceiver.tsx)
    useEffect(() => {
        (window as any).__codioRemoteState = {
            state: seconds !== null && seconds > 0 && length > 0 ? 'playing' : 'loading',
            title: meta?.name || player.title || '',
            episode: episode ? `S${episode.season} E${episode.episode}` : '',
            type: type || '', id: id || '', videoId: videoId || id || '',
            time: seconds ?? 0, duration: length, paused: !!state.paused, hasNext: !!nextVideo, at: Date.now(),
        };
    });
    useEffect(() => () => {
        (window as any).__codioRemoteState = null;
    }, []);
    useEffect(() => {
        const onRemote = (event: Event) => {
            const { action: what, value } = (event as CustomEvent).detail || {};
            if (what === 'pause') pause();
            else if (what === 'play') play();
            else if (what === 'toggle') togglePause();
            else if (what === 'seek') seek(Math.max(0, Number(value) || 0) * 1000);
            else if (what === 'skip' && state.time !== null) seek(state.time + (Number(value) || 0) * 1000);
            else if (what === 'next') playNext();
            else if (what === 'stop') goBack();
        };
        window.addEventListener('codio-remote', onRemote);
        return () => window.removeEventListener('codio-remote', onRemote);
    }, [state.time, togglePause, seek, playNext, goBack]);

    // ---- the controls: shown while the mouse moves, a menu is open or the video is paused
    const [panel, setPanel] = useState<Panel | null>(null);
    const [awake, setAwake] = useState(true);
    const sleepTimerRef = useRef(0);
    const wake = useCallback(() => {
        setAwake(true);
        window.clearTimeout(sleepTimerRef.current);
        sleepTimerRef.current = window.setTimeout(() => setAwake(false), HIDE_AFTER);
    }, []);
    useEffect(() => {
        wake();
        return () => window.clearTimeout(sleepTimerRef.current);
    }, []);
    const shown = awake || panel !== null || state.paused === true || !state.loaded || error !== null;

    const toggleSubtitles = () => {
        const on = tracks.subtitleChoices.find((c) => c.selected);
        if (on) tracks.chooseSubtitle(null);
        else {
            const wanted = languageOf(settings.subtitlesLanguage) ?? languageOf(settings.audioLanguage);
            const first = tracks.subtitleChoices.find((c) => c.language !== null && c.language === wanted) ?? tracks.subtitleChoices[0];
            if (first) tracks.chooseSubtitle(first.key);
        }
    };

    // ---- keys and the mouse wheel
    const keys = useRef<(e: KeyboardEvent) => void>(() => { /* set below */ });
    keys.current = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        const jump = e.shiftKey ? 5000 : (settings.seekTimeDuration ?? 10000);
        let handled = true;
        switch (e.key) {
            case ' ': case 'k': case 'K': togglePause(); break;
            case 'ArrowRight': if (state.time !== null) seek(state.time + jump); break;
            case 'ArrowLeft': if (state.time !== null) seek(state.time - jump); break;
            case 'ArrowUp': setVolume((state.volume ?? 100) + 5); break;
            case 'ArrowDown': setVolume((state.volume ?? 100) - 5); break;
            case 'm': case 'M': backend.setMuted(!state.muted); break;
            case 'f': case 'F': setFullscreen(!fullscreen); break;
            case 'c': case 'C': toggleSubtitles(); break;
            case 'v': case 'V': cycleScale(); break;
            case 'N': if (e.shiftKey) playNext(); else handled = false; break;
            case '[': setSpeed(Math.max(0.25, (state.speed ?? 1) - 0.25)); break;
            case ']': setSpeed(Math.min(2, (state.speed ?? 1) + 0.25)); break;
            case 'Escape':
                if (panel !== null) setPanel(null);
                else if (fullscreen) setFullscreen(false);
                else goBack();
                break;
            case 'Backspace': goBack(); break;
            default: handled = false;
        }
        if (handled) {
            e.preventDefault();
            e.stopPropagation();
            wake();
        }
    };
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => keys.current(e);
        const onWheel = (e: WheelEvent) => {
            if (panel !== null) return;
            setVolume((state.volume ?? 100) + (e.deltaY > 0 ? -5 : 5));
            wake();
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('wheel', onWheel);
        return () => {
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('wheel', onWheel);
        };
    }, [active, panel, state.volume]);

    // A click on the picture pauses or plays; a double click is full screen.
    const clickTimer = useRef(0);
    const onSurfaceClick = () => {
        if (panel !== null) {
            setPanel(null);
            return;
        }
        window.clearTimeout(clickTimer.current);
        clickTimer.current = window.setTimeout(togglePause, 220);
    };
    const onSurfaceDoubleClick = () => {
        window.clearTimeout(clickTimer.current);
        setFullscreen(!fullscreen);
    };

    const sourcesPage = type && id ? `/metadetails/${encodeURIComponent(type)}/${encodeURIComponent(id)}${videoId && videoId !== id ? `/${encodeURIComponent(videoId)}` : ''}?sources=1` : null;
    const title = meta?.name ?? player.title ?? '';
    const current = meta && videoId ? meta.videos?.find((v: any) => v.id === videoId) : null;
    const subtitle = current && typeof current.season === 'number' ? `S${current.season} E${current.episode}${current.title ? ` · ${current.title}` : ''}` : null;
    const picture = meta ? meta.background || meta.poster : null;

    return (
        <div className={classnames(styles['player'], { [styles['idle']]: !shown })} onMouseMove={wake} onMouseDown={wake}>
            <div ref={container} className={styles['surface']} onClick={onSurfaceClick} onDoubleClick={onSurfaceDoubleClick} />
            {!state.loaded && picture && error === null ? <img className={styles['backdrop']} src={picture} alt={''} /> : null}
            {(state.buffering || !state.loaded || sourceWatch.recovering) && error === null ?
                <Buffering className={styles['buffering']} logo={meta?.logo ?? ''} progress={state.loaded ? 100 : 0} />
                : null}
            {error !== null ?
                <div className={styles['error']}>
                    <div className={styles['error-title']}>This source didn't play</div>
                    <div className={styles['error-text']}>{error.message}</div>
                    <div className={styles['error-buttons']}>
                        {autoPlayFallback.hasNext ? <button className={styles['primary']} onClick={autoPlayFallback.next}>Try another source</button> : null}
                        {sourcesPage ? <button onClick={() => navigate(sourcesPage, { replace: true })}>Choose a source</button> : null}
                        <button onClick={goBack}>Back</button>
                    </div>
                </div>
                : null}
            {autoPlayFallback.status !== null && shown && panel === null && error === null ?
                <AutoPlayIndicator className={styles['auto-play']} status={autoPlayFallback.status} hasNext={autoPlayFallback.hasNext}
                    compact={autoPlayFallback.compact} onNext={autoPlayFallback.next} />
                : null}
            {skipAction !== null && panel === null ?
                <SkipButton label={skipAction.label} raised={shown} onSkip={() => seek(skipAction.to * 1000)} />
                : null}
            {upNext !== null && panel === null && stillAsk === null ?
                <UpNext state={upNext} video={nextVideo} fallbackPicture={picture} raised={shown} onPlay={playNext} onDismiss={() => setUpNextDismissed(videoId ?? null)} />
                : null}
            {stillAsk !== null ?
                <StillWatching name={meta?.name ?? ''} video={stillAsk.video} fallbackPicture={picture}
                    onContinue={() => {
                        setStillAsk(null);
                        playNext();
                    }}
                    onDone={goBack} />
                : null}
            <Controls
                shown={shown}
                title={title}
                subtitle={subtitle}
                hdr={state.hdr}
                state={state}
                canSeek={canSeek}
                hasNext={!!nextVideo}
                hasEpisodes={!!meta && Array.isArray(meta.videos) && meta.videos.some((v: any) => typeof v.season === 'number')}
                hasSubtitles={tracks.subtitleChoices.length > 0}
                hasAudio={state.audioTracks.length > 1}
                subtitlesOn={tracks.subtitleChoices.some((c) => c.selected)}
                sleepOn={sleepVersion >= 0 && sleepTimer.isOn()}
                fullscreen={fullscreen}
                panel={panel}
                onPanel={(p) => setPanel(panel === p ? null : p)}
                onBack={goBack}
                onTogglePause={togglePause}
                onSeek={seek}
                onVolume={setVolume}
                onMute={() => backend.setMuted(!state.muted)}
                onNext={playNext}
                onFullscreen={() => setFullscreen(!fullscreen)}
            />
            {panel === 'subtitles' ?
                <SubtitlesPanel className={styles['panel']} choices={tracks.subtitleChoices} delay={state.subtitleDelay}
                    onChoose={tracks.chooseSubtitle} onDelay={tracks.setSubtitleDelay} />
                : panel === 'audio' ?
                    <AudioPanel className={styles['panel']} tracks={state.audioTracks} selected={state.audioId} onChoose={tracks.chooseAudio} />
                    : panel === 'speed' ?
                        <SpeedPanel className={styles['panel']} speed={state.speed ?? 1} scale={scale} onSpeed={setSpeed} onScale={cycleScale} />
                        : panel === 'episodes' && meta ?
                            <EpisodesPanel className={styles['panel-tall']} meta={meta} current={videoId ?? null}
                                onPick={(v) => {
                                    setPanel(null);
                                    const path = nextPath(v.deepLinks);
                                    if (path) navigate(path, { replace: true });
                                }} />
                            : panel === 'cast' ?
                                <div className={styles['panel-tall']} onMouseDown={(e) => e.stopPropagation()}>
                                    <CastMenu metaItem={meta} videoId={player.selected?.streamRequest?.path?.id ?? null} />
                                </div>
                                : panel === 'sleep' ?
                                    <div className={styles['panel']} onMouseDown={(e) => e.stopPropagation()}>
                                        <SleepMenu endWord={isMovie ? 'movie' : 'episode'} onPicked={() => setPanel(null)} />
                                    </div>
                                    : null}
        </div>
    );
};

export default Player;
