// Smart auto-play settings.
// Stored in localStorage (the core's settings struct is fixed, so we keep these client-side).

import { useCallback, useEffect, useState } from 'react';
import { core } from 'codio/engine/engine';

export type Quality = '2160p' | '1440p' | '1080p' | '720p' | '480p';

// How to treat sources that are not exactly the preferred quality.
//  - 'closest': preferred first, then the next lower qualities, then higher ones, then sources that don't say
//  - 'lower':   preferred first, then only lower qualities, then sources that don't say (never a known bigger file)
//  - 'exact':   only the preferred quality
export type FallbackMode = 'closest' | 'lower' | 'exact';

export type AutoPlaySettings = {
    enabled: boolean,
    // Hide the source list: movies get a Play button, episodes start right away.
    hideSources: boolean,
    preferredQuality: Quality,
    fallbackMode: FallbackMode,
    // Seconds to wait before starting so the user can cancel.
    countdownSeconds: number,
    // Max seconds to wait for slow addons before picking from what has loaded.
    addonWaitSeconds: number,
    // Skip to the next source when the player reports an error.
    skipOnError: boolean,
    // Skip if the source hasn't started playing within this many seconds (0 = off).
    startupTimeoutSeconds: number,
    // Skip if the player reports a resolution clearly below what was promised.
    verifyResolution: boolean,
    // Prefer debrid-cached / instant sources inside the same quality, and try sources the debrid service still has
    // to download only after every source that can start now.
    preferCached: boolean,
    // Comma separated words; sources containing any of them are never auto-picked.
    excludeKeywords: string,
    // Max number of sources to try before giving up.
    maxAttempts: number,
    // Sources whose estimated bitrate (size / runtime) is above this many Mbit/s are tried last (0 = no limit).
    // Huge 4K remuxes can need more than the internet connection delivers, which shows up as stalls.
    maxBitrateMbps: number,
    // Netflix-style Skip Intro / Skip Recap / Skip Credits buttons in the player (times from IntroDB).
    skipButtons: boolean,
    // Skip by itself: 0 = off, 1 = intros and recaps, 2 = credits too (straight to the next episode).
    autoSkip: number,
    // "Are you still watching?": after this many episodes in a row start by themselves with nobody there, ask
    // before the next one (0 = off, the default).
    stillWatching: number,
    // New episode alerts: mark shows with a new episode out and put them first in Continue Watching.
    newEpisodeAlerts: boolean,
    // Ambient screen: a slideshow of pictures when Codio sits untouched, after this many minutes.
    ambient: boolean,
    ambientDelayMinutes: number,
};

export const QUALITIES: Quality[] = ['2160p', '1440p', '1080p', '720p', '480p'];

export const QUALITY_HEIGHT: Record<Quality, number> = {
    '2160p': 2160,
    '1440p': 1440,
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
};

// What only Windows has a default for here. Every other default is the shared core's (autoplaySettings in
// core/src/autoplay.rs), the same on every Codio app.
const WINDOWS_DEFAULTS = {
    maxBitrateMbps: 70,
    skipButtons: true,
    autoSkip: 0,
    stillWatching: 0,
    newEpisodeAlerts: true,
    ambient: true,
    ambientDelayMinutes: 5,
};

const STORAGE_KEY = 'autoPlaySettings';
const CHANGE_EVENT = 'autoplay-settings-changed';

/** What you saved, with the defaults filled in (nothing is written back). */
export const loadAutoPlaySettings = (): AutoPlaySettings => {
    let saved: Partial<AutoPlaySettings> = {};
    try {
        const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    } catch (_e) {
        // Unreadable or no storage: the defaults.
    }
    return core('autoplaySettings', { saved: { ...WINDOWS_DEFAULTS, ...saved }, tv: false, tv4k: false }) as AutoPlaySettings;
};

export const saveAutoPlaySettings = (settings: AutoPlaySettings) => {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (_e) {
        // storage unavailable, keep in-memory only
    }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
};

const useAutoPlaySettings = (): [AutoPlaySettings, (update: Partial<AutoPlaySettings>) => void] => {
    const [settings, setSettings] = useState<AutoPlaySettings>(loadAutoPlaySettings);

    useEffect(() => {
        const onChange = () => setSettings(loadAutoPlaySettings());
        const onStorage = (event: StorageEvent) => {
            if (event.key === STORAGE_KEY) onChange();
        };
        window.addEventListener(CHANGE_EVENT, onChange);
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener(CHANGE_EVENT, onChange);
            window.removeEventListener('storage', onStorage);
        };
    }, []);

    const update = useCallback((partial: Partial<AutoPlaySettings>) => {
        saveAutoPlaySettings({ ...loadAutoPlaySettings(), ...partial });
    }, []);

    return [settings, update];
};

export default useAutoPlaySettings;
