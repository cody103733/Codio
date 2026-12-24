// Which engine Codio runs on, and where the signed-in profile is saved.

const CHOICE = 'codio.engine';
export const PROFILE_KEY = 'codio.engine.profile';

export type EngineChoice = 'native' | 'web';

const read = (key: string): string | null => {
    try { return window.localStorage.getItem(key); } catch (_e) { return null; }
};

export const engineChoice = (): EngineChoice => read(CHOICE) === 'web' ? 'web' : 'native';

/** Changes the engine and starts Codio again on it. */
export const switchEngine = (engine: EngineChoice) => {
    try { window.localStorage.setItem(CHOICE, engine); } catch (_e) { return; }
    window.location.reload();
};

/** The profile as saved by the engine in use (Stremio's shape: {auth: {key, user}, addons, settings}), or null. */
export const savedProfile = (): any => {
    try {
        return JSON.parse((engineChoice() === 'web' ? null : read(PROFILE_KEY)) ?? read('profile') ?? 'null');
    } catch (_e) {
        return null;
    }
};
