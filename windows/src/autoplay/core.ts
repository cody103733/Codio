// Codio's shared core (core/ in the repository: Rust, compiled to WebAssembly). The same code ranks and checks
// sources on Windows, Android TV, Android phone and iPhone, so a fix there reaches every app.
// The file (android/assets/codio-core.js, made by core/build.sh) is loaded by index.js before the app starts.

export type CodioCore = {
    ready: boolean,
    error: string | null,
    version: string | null,
    loaded: Promise<void>,
    call: (fn: string, args: unknown) => any,
    open: (kind: 'titles' | 'model' | 'tunes', bytes: Uint8Array) => boolean,
    rank: (streams: unknown[], settings: unknown, options: unknown) => any,
    rankLists: (lists: unknown[][], settings: unknown, options: unknown) => { ranked: any[], keep: number[][] },
    sourceRows: (streams: unknown[], ranked: unknown[]) => { href: string, rank: number, quality: string | null, cached: boolean, mbps: number | null }[],
    sourceFit: (text: string, want: unknown) => number,
    languageRank: (text: string, language?: string | null) => number,
    wantFromVideoId: (videoId: string, name?: string | null) => any,
    describe: (text: string) => { quality: string | null, sizeGB: number | null, cached: boolean, uncached: boolean },
    downloadOptions: (streams: unknown[], want?: string | null) => any,
};

// The core, once it has loaded (null before that, or if it could not load).
export const codioCore = (): CodioCore | null => {
    const core = (window as any).CodioCore as CodioCore | undefined;
    return core && core.ready ? core : null;
};
