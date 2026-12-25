// Where Codio's engine saves the signed-in profile. Versions before 1.30 could also run the engine Stremio Web came
// with; what that engine saved ('profile', 'library', ...) is only read once, when Codio's engine first starts.

const read = (key: string): string | null => {
    try { return window.localStorage.getItem(key); } catch (_e) { return null; }
};

export const PROFILE_KEY = 'codio.engine.profile';

/** The saved profile (shape: {auth: {key, user}, addons, settings}), or null. */
export const savedProfile = (): any => {
    try {
        return JSON.parse(read(PROFILE_KEY) ?? read('profile') ?? 'null');
    } catch (_e) {
        return null;
    }
};

export const LIBRARY_KEY = 'codio.engine.library';

// The whole library as the engine last saved it (a second after a change), removed and temp titles too, as Stremio's
// own library items.
export const savedLibrary = (): any[] => {
    try {
        const items = JSON.parse(window.localStorage.getItem(LIBRARY_KEY) ?? '{}')?.items ?? {};
        return Object.keys(items).filter((k) => items[k] && typeof items[k] === 'object').map((k) => ({ ...items[k], _id: String(items[k]._id ?? k) }));
    } catch (_e) {
        return [];
    }
};
