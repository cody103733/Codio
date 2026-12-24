// How long requests and Play may take and how many rows a list draws at a time: the shared core's numbers
// (core/src/sources.rs), the same on every Codio app. Change them there, not here.

export type Limits = { addonMs: number, accountMs: number, playWaitMaxMs: number, listPage: number };

let known: Limits | null = null;

/** Read once. The app starts after the core has loaded; before that this throws. */
export const limits = (): Limits => {
    if (!known) known = (window as any).CodioCore.call('netLimits', {}) as Limits;
    return known;
};
