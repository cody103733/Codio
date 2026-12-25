// The sound and subtitles a video starts with, and the choices in the player's menus.
//
// What was picked for a title is kept with it (the engine's track memory: the same file gets the same tracks, the
// next episode the same languages). Otherwise the sound is the main track in Settings' audio language, and subtitles
// are off unless Settings names a subtitle language: then the file's own track in it, or an addon's.
// Addon subtitles are only handed to the player when one is picked, since each one slows the start and every seek.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Track, Video } from './video';
import { isExtraTrack, languageName, languageOf, trackLanguage } from './languages';

export type AddonSubtitle = { id: string, url: string, lang: string, origin?: string };

export type SubtitleChoice = {
    key: string,
    label: string,
    detail: string | null,
    language: string | null,
    embedded: boolean,
    selected: boolean,
};

type Saved = {
    audioTrack?: { id: string, language: string | null },
    subtitleTrack?: { id: string, embedded: boolean, language: string | null },
    subtitlesEnabled?: boolean,
    subtitleDelay?: number,
    playbackSpeed?: number,
    videoScale?: string,
};

type Args = {
    video: Video,
    /** Changes for each new source. */
    source: string | null,
    saved: Saved | null,
    addonSubtitles: AddonSubtitle[],
    audioLanguage: string | null,
    subtitlesLanguage: string | null,
    save: (state: Saved) => void,
};

const best = (tracks: Track[], language: string | null) => {
    if (!language) return undefined;
    const matching = tracks.filter((t) => trackLanguage(t) === language);
    return matching.find((t) => !isExtraTrack(t)) ?? matching[0];
};

const useTracks = ({ video, source, saved, addonSubtitles, audioLanguage, subtitlesLanguage, save }: Args) => {
    const { state, backend } = video;
    // The addon subtitles handed to mpv so far: their url -> mpv's track id (found by title).
    const added = useRef(new Map<string, string>());
    const pickedAudio = useRef(false);
    const pickedSubtitle = useRef(false);
    const savedRef = useRef(saved);
    savedRef.current = saved;

    useEffect(() => {
        added.current = new Map();
        pickedAudio.current = false;
        pickedSubtitle.current = false;
    }, [source]);

    const embedded = state.subtitleTracks.filter((t) => !t.external);
    const titleOf = (s: AddonSubtitle) => `${languageName(s.lang) ?? s.lang} · ${s.origin ?? 'Addon'}`;
    const addonTrackId = (s: AddonSubtitle) => {
        const known = added.current.get(s.url);
        if (known) return known;
        const track = state.subtitleTracks.find((t) => t.external && t.label.startsWith(titleOf(s)));
        return track?.id ?? null;
    };

    const keep = useCallback((change: Saved) => save({ ...(savedRef.current ?? {}), ...change }), [save]);

    const playAddonSubtitle = (s: AddonSubtitle) => {
        const id = addonTrackId(s);
        if (id) backend.setSubtitle(id);
        else {
            added.current.set(s.url, '');
            backend.addSubtitle(s.url, titleOf(s), s.lang);
        }
    };

    // ---- the sound, once the file says what it has
    useEffect(() => {
        if (pickedAudio.current || !state.loaded || state.audioTracks.length === 0) return;
        pickedAudio.current = true;
        const tracks = state.audioTracks;
        const wanted = saved?.audioTrack;
        const same = wanted ? tracks.find((t) => t.id === wanted.id && (!wanted.language || trackLanguage(t) === languageOf(wanted.language))) : undefined;
        const track = same ?? best(tracks, languageOf(wanted?.language)) ?? best(tracks, languageOf(audioLanguage));
        if (track && track.id !== state.audioId) backend.setAudio(track.id);
    }, [state.loaded, state.audioTracks, source]);

    // ---- subtitles: the file's own tracks are known once it is open; addon ones can come later
    useEffect(() => {
        if (pickedSubtitle.current || !state.loaded) return;
        const wanted = saved?.subtitleTrack;
        if (saved?.subtitlesEnabled === false || (!wanted && !subtitlesLanguage)) {
            pickedSubtitle.current = true;
            backend.setSubtitle(null);
            return;
        }
        if (wanted?.embedded) {
            const same = embedded.find((t) => t.id === wanted.id && (!wanted.language || trackLanguage(t) === languageOf(wanted.language)));
            if (same) {
                pickedSubtitle.current = true;
                backend.setSubtitle(same.id);
                return;
            }
        } else if (wanted) {
            const same = addonSubtitles.find((s) => s.id === wanted.id);
            if (same) {
                pickedSubtitle.current = true;
                playAddonSubtitle(same);
                return;
            }
        }
        // A language picked for this title isn't replaced by the one in Settings: an addon may still have it.
        for (const language of [wanted?.language ? languageOf(wanted.language) : languageOf(subtitlesLanguage)]) {
            if (!language) continue;
            const own = best(embedded, language);
            if (own) {
                pickedSubtitle.current = true;
                backend.setSubtitle(own.id);
                return;
            }
            const fromAddon = addonSubtitles.find((s) => languageOf(s.lang) === language);
            if (fromAddon) {
                pickedSubtitle.current = true;
                playAddonSubtitle(fromAddon);
                return;
            }
        }
        // Nothing in the language yet: the addons may still answer (this runs again when they do).
    }, [state.loaded, state.subtitleTracks, addonSubtitles, source]);

    // A subtitle handed to mpv gets its id once mpv lists it.
    useEffect(() => {
        for (const [url, id] of added.current) {
            if (id) continue;
            const s = addonSubtitles.find((x) => x.url === url);
            const track = s && state.subtitleTracks.find((t) => t.external && t.label.startsWith(titleOf(s)));
            if (track) added.current.set(url, track.id);
        }
    }, [state.subtitleTracks]);

    // ---- the menus
    const subtitleChoices = useMemo<SubtitleChoice[]>(() => {
        const own: SubtitleChoice[] = embedded.map((t) => ({
            key: `e:${t.id}`, label: languageName(trackLanguage(t)) ?? t.label, detail: t.label, language: trackLanguage(t), embedded: true,
            selected: state.subtitleId === t.id,
        }));
        const fromAddons: SubtitleChoice[] = addonSubtitles.map((s) => {
            const id = added.current.get(s.url) || null;
            return {
                key: `a:${s.id}`, label: languageName(s.lang) ?? s.lang, detail: s.origin ?? 'Addon', language: languageOf(s.lang), embedded: false,
                selected: id !== null && state.subtitleId === id,
            };
        });
        return [...own, ...fromAddons];
    }, [state.subtitleTracks, state.subtitleId, addonSubtitles]);

    const chooseSubtitle = (key: string | null) => {
        pickedSubtitle.current = true;
        if (key === null) {
            backend.setSubtitle(null);
            keep({ subtitlesEnabled: false });
            return;
        }
        if (key.startsWith('e:')) {
            const track = embedded.find((t) => t.id === key.slice(2));
            if (!track) return;
            backend.setSubtitle(track.id);
            keep({ subtitlesEnabled: true, subtitleTrack: { id: track.id, embedded: true, language: track.lang ?? trackLanguage(track) } });
        } else {
            const s = addonSubtitles.find((x) => x.id === key.slice(2));
            if (!s) return;
            playAddonSubtitle(s);
            keep({ subtitlesEnabled: true, subtitleTrack: { id: s.id, embedded: false, language: s.lang } });
        }
    };

    const chooseAudio = (id: string) => {
        pickedAudio.current = true;
        const track = state.audioTracks.find((t) => t.id === id);
        if (!track) return;
        backend.setAudio(id);
        keep({ audioTrack: { id, language: track.lang ?? trackLanguage(track) } });
    };

    const setSubtitleDelay = (ms: number) => {
        backend.setSubtitleDelay(ms);
        keep({ subtitleDelay: ms });
    };

    // A delay kept for this file comes back with it.
    useEffect(() => {
        if (state.loaded && typeof saved?.subtitleDelay === 'number' && saved.subtitleDelay !== 0) backend.setSubtitleDelay(saved.subtitleDelay);
    }, [state.loaded, source]);

    return { subtitleChoices, chooseSubtitle, chooseAudio, setSubtitleDelay, keep };
};

export default useTracks;
