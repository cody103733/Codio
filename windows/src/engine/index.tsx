// Codio's engine (./engine.ts, rules in the shared core) as React sees it: the provider that starts it, and hooks that
// follow one of its models (ctx, library, meta_details, player, ...) while the page is on top.

import React, { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useRouteActive } from 'codio/app/routeActive';
import createTransport from './transport';

type StateListener = (models: string[]) => void;
type EventListener = (event: string, args: any) => void;
type ErrorListener = (source: any, error: any) => void;

export type EngineApi = {
    transport: CoreTransport,
    on: (kind: 'state' | 'event' | 'error', listener: any) => void,
    off: (kind: 'state' | 'event' | 'error', listener: any) => void,
};

const transport = createTransport();
const states = new Set<StateListener>();
const events = new Set<EventListener>();
const errors = new Set<ErrorListener>();

const api: EngineApi = {
    transport,
    on: (kind, listener) => (kind === 'state' ? states : kind === 'event' ? events : errors).add(listener),
    off: (kind, listener) => (kind === 'state' ? states : kind === 'event' ? events : errors).delete(listener),
};

window.onCoreEvent = (message: any) => {
    if (message?.name === 'NewState') {
        states.forEach((l) => l(message.args));
    } else if (message?.name === 'CoreEvent') {
        const { event, args } = message.args;
        if (event === 'Error') errors.forEach((l) => l(args.source, args.error));
        else events.forEach((l) => l(event, args));
    }
};

const EngineContext = createContext<EngineApi>(api);

/** Starts the engine (the saved account, library and addons) and shows the app once it has. */
export const EngineProvider = ({ children }: { children: React.ReactNode }) => {
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    useEffect(() => {
        transport.init().then(() => {
            window.core = transport;
            setReady(true);
        }, (e) => {
            console.error('Codio engine: could not start', e);
            setFailed(String(e?.message ?? e));
        });
    }, []);
    return (
        <EngineContext.Provider value={api}>
            {failed !== null ?
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', font: '18px system-ui, Segoe UI, sans-serif', textAlign: 'center', padding: 40 }}>
                    Codio couldn't start: {failed}
                </div>
                : ready ? children : null}
        </EngineContext.Provider>
    );
};

export const useEngine = () => useContext(EngineContext);

// The same data? Parts that are the same object are not looked into, so a long list that didn't change costs nothing.
const sameJson = (a: any, b: any): boolean => {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a !== a && b !== b;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
    if (a instanceof Date || b instanceof Date) return JSON.stringify(a) === JSON.stringify(b);
    const keys = Object.keys(a);
    for (const key of keys) if (!sameJson(a[key], b[key])) return false;
    return Object.keys(b).every((key) => key in a || b[key] === undefined);
};

type ModelOptions<T> = {
    model: string,
    /** Dispatched (to this model) whenever it changes; Unload is dispatched when the page closes. */
    action?: DispatchAction | null,
    map?: (state: any) => T,
    /** Other models whose changes mean this one should be read again. */
    deps?: string[],
};

/** Follows one of the engine's models. */
export function useModel<T = any>({ model, action, map, deps }: ModelOptions<T>): T {
    const active = useRouteActive();
    const shape = useRef(map);
    shape.current = map;
    const read = () => {
        const state = transport.stateNow(model);
        return shape.current ? shape.current(state) : state;
    };
    const [state, setState] = useReducer((before: T, next: T) => sameJson(before, next) ? before : next, undefined, read);

    useEffect(() => {
        if (action) void transport.dispatch(action, model);
    }, [action]);
    useEffect(() => () => {
        void transport.dispatch({ action: 'Unload' }, model);
    }, []);
    useEffect(() => {
        if (!active) return;
        let pending = 0;
        const onState = (models: string[]) => {
            if (!models.includes(model) && !(deps ?? []).some((d) => models.includes(d))) return;
            // Several changes in one go are read once.
            if (pending) return;
            pending = window.requestAnimationFrame(() => {
                pending = 0;
                setState(read());
            });
        };
        states.add(onState);
        setState(read());
        return () => {
            states.delete(onState);
            if (pending) window.cancelAnimationFrame(pending);
        };
    }, [active]);
    return state;
}

const profileOf = (ctx: any) => ctx.profile;
const notificationsOf = (ctx: any) => ctx.notifications;

/** The signed-in account (auth), its addons and settings. */
export const useProfile = () => useModel({ model: 'ctx', map: profileOf });

/** New episodes of shows in the library. */
export const useNotifications = () => useModel({ model: 'ctx', map: notificationsOf });

/** A title's page: its details from the addons and, for the chosen video, its sources. */
export const useMetaDetails = (params: { type?: string, id?: string, videoId?: string }) => {
    const action = useMemo<DispatchAction>(() => {
        if (typeof params.type !== 'string' || typeof params.id !== 'string') return { action: 'Unload' };
        return {
            action: 'Load',
            args: {
                model: 'MetaDetails',
                args: {
                    metaPath: { resource: 'meta', type: params.type, id: params.id, extra: [] },
                    streamPath: typeof params.videoId === 'string' && params.videoId !== '' ?
                        { resource: 'stream', type: params.type, id: params.videoId, extra: [] }
                        : null,
                    guessStream: true,
                },
            },
        };
    }, [params.type, params.id, params.videoId]);
    return useModel({ model: 'meta_details', action });
};
