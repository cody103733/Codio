// What is in Codio's menus (Settings rows, the top bar, the Library and Search chips, the title page buttons and the
// Music parts) comes from the shared core (core/menus/*.json), so all four apps list the same things in the same
// order. This app only draws them and keeps what each one does.

import { codioCore } from 'codio/autoplay/core';

export type MenuItem = { id: string, label: string, icon?: boolean, labelOn?: string };

export type ChoiceRow = {
    kind: 'choice',
    id: string,
    label: string,
    help: string,
    store: 'autoplay' | 'profile' | 'device' | 'deviceProfile',
    key: string,
    default: unknown,
    values: unknown[],
    labels: string[],
    extra: boolean, // rarely changed: under "More options" at the end of its section
    under: string | null, // id of the on/off row it belongs to: hidden while that one is off
    slider: boolean,
};
export type ActionRow = { kind: 'action', id: string, label: string, help: string, extra: boolean };
export type SettingsRow = ChoiceRow | ActionRow;

export type Menus = {
    settings: {
        sections: { id: string, title: string, rows: SettingsRow[] }[],
        more: string,
        fewer: string,
        moreHelp: string,
        fewerHelp: string,
        loading: string,
        version: string,
        platformName: string,
    },
    tabs: MenuItem[],
    homePills: MenuItem[],
    searchKinds: MenuItem[],
    searchHint: MenuItem[],
    libraryFilters: MenuItem[],
    titleButtons: MenuItem[],
    musicSections: MenuItem[],
    error?: string,
};

// Only if the core could not load (it loads before the app starts, so this should not happen): the places to go and
// the Settings rows that open other pages, so the app can still be used and the error can be read and sent.
const item = (id: string, label: string, icon = false): MenuItem => ({ id, label, icon });
const action = (id: string, label: string): ActionRow => ({ kind: 'action', id, label, help: '', extra: false });
const FALLBACK = (error: string): Menus => ({
    settings: {
        sections: [
            { id: 'you', title: 'You', rows: [action('addons', 'Addons')] },
            { id: 'account', title: 'Account', rows: [action('account', 'Account')] },
            { id: 'about', title: 'About', rows: [action('updates', 'Updates'), action('errorLog', 'Error log'), action('legal', 'Legal')] },
        ],
        more: 'More options', fewer: 'Fewer options', moreHelp: 'Also here: {names}.', fewerHelp: '', loading: '',
        version: 'Codio {version} for Windows', platformName: 'Windows',
    },
    tabs: [item('home', 'Home'), item('movies', 'Movies'), item('shows', 'Shows'), item('music', 'Music'), item('library', 'Library'), item('search', 'Search', true), item('settings', 'Settings', true)],
    homePills: [],
    searchKinds: [item('both', 'Both'), item('movie', 'Movies'), item('series', 'Shows')],
    searchHint: [item('field', 'Movies, shows or a topic'), item('topicKey', 'Add your TMDB key in Settings to find titles by topic.'), item('recent', 'Recent searches'), item('clearRecent', 'Clear recent searches')],
    libraryFilters: [item('all', 'All'), item('movie', 'Movies'), item('series', 'Shows'), item('downloads', 'Downloads'), item('calendar', 'Calendar')],
    titleButtons: [item('play', 'Play'), { ...item('library', '+ Library'), labelOn: '✓ Library' }, item('trailer', 'Trailer'), item('sources', 'Sources')],
    musicSections: [item('forYou', 'For you'), item('browse', 'Browse'), item('yours', 'Your music'), item('podcasts', 'Podcasts')],
    error,
});

// Asked once: the menus don't change while the app runs.
let cached: Menus | null = null;

export const menus = (): Menus => {
    if (cached) return cached;
    const core = codioCore();
    try {
        cached = core ? core.call('menus', { platform: 'windows' }) as Menus : FALLBACK('Codio\'s core didn\'t load, so only some settings are shown. Restart Codio to try again.');
    } catch (e) {
        cached = FALLBACK(`Couldn't read the settings list: ${(e as Error)?.message ?? e}`);
    }
    return cached;
};

// The label for an id in one of the page lists, or null when the core leaves it out on Windows.
export const labelOf = (list: MenuItem[], id: string): string | null => list.find((i) => i.id === id)?.label ?? null;
