// While a video plays: a source that dies, internet that is too slow for it, and a closer match for the preferred
// quality. The rules are in the shared core (core/src/watch.rs), as in Playback.java and Playback.swift. The next
// source goes on from the same spot (the engine keeps it), and is only moved to once it has really answered.
// A source picked by hand (it isn't in auto-play's queue) is never swapped.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useEngine } from 'codio/engine';
import { core } from 'codio/engine/engine';
import { useToast } from 'codio/app/toast';
import {
    badLinks, findCandidateIndex, getCap, getQueue, markBad, setCap, startQueue, toPath, useAutoPlaySettings, wantFromVideoId, withCap, type Candidate,
} from 'codio/autoplay';
import type { VideoState } from './video';

const EVERY = 2000;
const ROUNDS = 5;

/** Does this address give a video right now? Yes when it can't be checked (outside Codio.exe). */
const answers = async (url: string | null | undefined): Promise<boolean> => {
    if (!url) return false;
    try {
        const response = await fetch('/api/probe', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Codio': '1' }, body: JSON.stringify({ url }) });
        if (!response.ok) return true;
        return !!core('sourceProbe', await response.json());
    } catch (_e) {
        return true;
    }
};

type Args = {
    streamParam: string | undefined,
    videoId: string | undefined,
    /** The source that plays, as its addon gave it. */
    stream: any,
    state: VideoState,
    name: string | null,
    runtime: string | null,
    audioLanguage: string | null,
    /** Opens the same source again, at the spot. */
    reload: () => void,
};

const useSourceWatch = (args: Args) => {
    const engine = useEngine();
    const navigate = useNavigate();
    const toast = useToast();
    const [settings] = useAutoPlaySettings();
    const [recovering, setRecovering] = useState(false);
    // Goes up with every source start: what an earlier one was still waiting for is dropped.
    const attempt = useRef(0);
    const looking = useRef(false);
    const now = useRef({ ...args, settings });
    now.current = { ...args, settings };
    const startedAt = useRef(0);
    const restart = useRef<() => void>(() => { /* set below */ });

    const place = () => {
        const queue = getQueue();
        const index = queue && now.current.settings.enabled ? findCandidateIndex(queue, now.current.streamParam) : -1;
        return index >= 0 && queue ? { queue, index } : null;
    };
    const urlOf = async (c: Candidate): Promise<string | null> => {
        const segment = /^#?\/player\/([^/?]+)/.exec(c.link)?.[1];
        const stream: any = segment ? await engine.transport.decodeStream(decodeURIComponent(segment)) : null;
        return typeof stream?.url === 'string' ? stream.url : null;
    };
    const moveTo = (key: string, list: Candidate[], message: string) => {
        startQueue(key, list);
        toast.show({ type: 'info', title: 'Auto-play', message, timeout: 4000 });
        navigate(toPath(list[0].link), { replace: true });
    };

    /** The source stopped (`ended`), or its picture stands still. True when another one is being looked for. */
    const lost = useCallback((reason: string, ended: boolean): boolean => {
        const { settings: s, streamParam } = now.current;
        const at = place();
        if (!s.skipOnError || (looking.current && !ended)) return false;
        // The same address first: its link may only have dropped.
        const again = ended && startedAt.current > 0 && Date.now() - startedAt.current > 60000;
        const next = at ? at.queue.candidates.slice(at.index + 1) : [];
        if (!again && next.length === 0) return false;
        const id = ++attempt.current;
        const stoodAt = now.current.state.time;
        looking.current = true;
        if (ended) setRecovering(true);
        console.warn(`Codio player: ${reason} ${next.length} more to try`);
        void (async () => {
            let found: number | null = null; // -1: the same one
            for (let round = 0; found === null && round < (ended ? ROUNDS : 1); round++) {
                if (round > 0) await new Promise((r) => setTimeout(r, 4000));
                if (attempt.current !== id) return;
                if (again && await answers(now.current.stream?.url)) found = -1;
                for (let i = 0; found === null && i < next.length; i++) {
                    if (attempt.current !== id) return;
                    if (await answers(await urlOf(next[i]))) found = i;
                }
            }
            if (attempt.current !== id || now.current.streamParam !== streamParam) return;
            looking.current = false;
            setRecovering(false);
            if (found === null) {
                if (ended) failed.current('This source stopped, and no other one answers. Check your internet connection.');
                else restart.current();
                return;
            }
            if (found === -1) {
                now.current.reload();
                return;
            }
            // It came back by itself, or was paused.
            if (!ended && (now.current.state.paused || now.current.state.time !== stoodAt)) {
                restart.current();
                return;
            }
            if (!at) return;
            markBad(at.queue.candidates[at.index].link);
            moveTo(at.queue.key, next.slice(found), `${reason} Moving to another one.`);
        })();
        return true;
    }, []);
    const failed = useRef<(message: string) => void>(() => { /* set by the player */ });

    /** A closer match ("better") or a lighter file, among the sources known or asked for again. */
    const look = async (mode: 'better' | 'lighter', again: boolean, message: string | null, done: (ideal: boolean) => void) => {
        const at = place();
        const id = attempt.current;
        if (!at) return;
        looking.current = true;
        try {
            const { stream, state, runtime, audioLanguage, name, videoId, settings: s } = now.current;
            const ask = (streams: any[]) => core('sourceSwitch', {
                mode, streams, playing: stream ?? null, width: state.width ?? 0, height: state.height ?? 0, failed: badLinks(), capMbps: getCap(), settings: withCap(s),
                options: { runtime, audioLanguage, want: wantFromVideoId(videoId, name), httpOnly: true },
            });
            // Already what was asked for: no need to go through the sources.
            let answer = mode === 'better' ? ask([]) : null;
            if (!answer?.ideal) {
                const streams = await engine.transport.playerSources(again);
                if (attempt.current !== id) return;
                answer = ask(streams);
            }
            done(!!answer.ideal);
            if (mode === 'lighter' && typeof answer.capMbps === 'number') setCap(answer.capMbps);
            const pick: Candidate | null = answer.pick;
            if (!pick) return;
            const ok = await answers(await urlOf(pick));
            if (attempt.current !== id) return;
            if (!ok) {
                markBad(pick.link);
                return;
            }
            // Paused meanwhile: a video never starts by itself, the next look finds it again.
            if (now.current.state.paused) return;
            const q = pick.quality === '2160p' ? '4K' : pick.quality;
            // The one playing now stays next in line, in case the new one fails.
            moveTo(at.queue.key, [pick, at.queue.candidates[at.index], ...answer.rest], message ?? `Found a better source${q ? ` (${q})` : ''}. Switching.`);
        } catch (e) {
            console.warn('Codio player: looking for another source', e);
        } finally {
            if (attempt.current === id) looking.current = false;
        }
    };

    // Asks the core every 2 seconds how the source is doing, from its first picture on.
    const [round, setRound] = useState(0);
    restart.current = () => setRound((n) => n + 1);
    const { loaded } = args.state;
    useEffect(() => {
        attempt.current++;
        looking.current = false;
        setRecovering(false);
        startedAt.current = 0;
    }, [args.streamParam]);
    useEffect(() => {
        if (!loaded) return;
        startedAt.current = Date.now();
        let memory: any = null, ideal = false, last = Date.now();
        const timer = setInterval(() => {
            const { state, settings: s } = now.current;
            const at = Date.now();
            if (looking.current || state.time === null || !state.loaded) {
                last = at;
                return;
            }
            let r: any;
            try {
                r = core('sourceWatch', {
                    state: memory, dtMs: at - last, time: state.time / 1000, duration: (state.duration ?? 0) / 1000, paused: !!state.paused,
                    picked: place() === null, ideal, settings: s,
                });
            } catch (e) {
                console.error('core sourceWatch', e);
                clearInterval(timer);
                return;
            }
            last = at;
            memory = r.state;
            if (r.do === 'lost') lost(r.message, false);
            else if (r.do) void look(r.do === 'slow' ? 'lighter' : 'better', r.do === 'ask', r.message, (yes) => { ideal = yes; });
            else if (r.message) toast.show({ type: 'info', title: 'Player', message: r.message, timeout: 6000 });
        }, EVERY);
        return () => clearInterval(timer);
    }, [args.streamParam, loaded, round]);
    useEffect(() => () => {
        attempt.current++;
    }, []);

    return { lost, recovering, failed };
};

export default useSourceWatch;
