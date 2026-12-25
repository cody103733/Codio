// The movie data, the small search model (titles/README.md) and the music data (tunes/): desktop/codio-titles.js keeps the files, the core
// opens them. Opened once the app runs, and again when a newer file has come.

import { codioCore } from 'codio/autoplay/core';

const KINDS = ['titles', 'model'] as const;
// Told when the music data has been opened: Music's suggestions are worked out again.
export const tunesOpened = new Set<() => void>();
const opened: Record<string, string> = {};
const headers = { 'X-Codio': '1' };

const step = async (): Promise<boolean> => {
    const core = codioCore();
    const have = await (await fetch('/api/titles', { headers })).json();
    if (!core || !have) return false;
    for (const kind of [...KINDS, 'tunes'] as const) {
        const name = have[kind];
        if (typeof name !== 'string' || opened[kind] === name) continue;
        const bytes = new Uint8Array(await (await fetch(`/api/titles/${name}`, { headers })).arrayBuffer());
        if (core.open(kind, bytes)) {
            opened[kind] = name;
            if (kind === 'tunes') tunesOpened.forEach((l) => l());
        }
        else console.error(`movie data: ${name} can't be read`);
    }
    return !have.busy && KINDS.every((k) => opened[k]);
};

export const startMovieData = () => {
    let tries = 0;
    const run = () => {
        step().catch((e) => { console.error('movie data', e); return false; }).then((done) => {
            tries++;
            // While it downloads for the first time: every 5 seconds, then now and then.
            setTimeout(run, done ? 6 * 3600 * 1000 : tries < 60 ? 5000 : 10 * 60000);
        });
    };
    setTimeout(run, 1500);
};
