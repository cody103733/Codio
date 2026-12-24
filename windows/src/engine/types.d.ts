// Shapes shared by the engine and the screens. The account data follows the shapes Stremio's servers use, so most of
// it is left loose (any) here and checked where it is read.

type Stream = any;
type DispatchAction = { action: string, args?: any };

interface CoreTransport {
    init: (args?: object) => Promise<void>,
    /** The model's state, now (the engine runs in the page). */
    stateNow: (model: string) => any,
    getState: (model: string) => Promise<any>,
    dispatch: (action: DispatchAction, model?: string) => Promise<void>,
    encodeStream: (stream: Stream) => Promise<string>,
    decodeStream: (stream: string) => Promise<Stream | null>,
    analytics: (event: object) => Promise<void>,
    /** The sources of what plays, with links like the title page's; `again` asks the addons anew. */
    playerSources: (again: boolean) => Promise<any[]>,
}

interface Window {
    core?: CoreTransport,
    onCoreEvent?: (message: any) => void,
    CodioCore?: any,
}

declare module '*.less' {
    const classes: Record<string, string>;
    export = classes;
}

declare module '*.png' {
    const url: string;
    export = url;
}

declare module '*.svg' {
    const url: string;
    export = url;
}

declare module 'codio-core';

declare const process: { env: Record<string, any> };
