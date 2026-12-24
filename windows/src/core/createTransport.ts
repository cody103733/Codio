// Codio for Windows runs on Codio's own engine (./native, rules in the shared core). The engine Stremio Web came with
// is still here as a way back (Settings > Playback > More options > Engine) and only starts when it is chosen.
import Bridge from '@stremio/stremio-core-web/bridge';
import { engineChoice } from './native/choice';
import createNativeTransport from './native/transport';

const createWebTransport = (): CoreTransport => {
    const worker = new Worker(`${process.env.COMMIT_HASH}/scripts/worker.js`);
    const bridge = new Bridge(window, worker);
    return {
        init: (args: object): Promise<void> => bridge.call(['init'], [args]),
        getState: (model: string): Promise<object> => bridge.call(['getState'], [model]),
        dispatch: (action: DispatchAction, model?: string): Promise<void> => bridge.call(['dispatch'], [action, model, location.hash]),
        encodeStream: (stream: Stream): Promise<string> => bridge.call(['encodeStream'], [stream]),
        decodeStream: (stream: string): Promise<Stream> => bridge.call(['decodeStream'], [stream]),
        analytics: (event: object): Promise<void> => bridge.call(['analytics'], [event, location.hash]),
    };
};

const createTransport = (): CoreTransport => engineChoice() === 'web' ? createWebTransport() : createNativeTransport();

export default createTransport;
