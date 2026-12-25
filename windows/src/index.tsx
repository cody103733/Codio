// Codio for Windows: the interface Codio.exe shows (served by desktop/codio-web.js on 127.0.0.1:11471).

// The shareable error log (Settings > About > Error log) starts before anything else can fail.
import './app/startErrorLog';
// Every request the page makes gives up after a while (an addon that never answers would hold up the ones after it).
import './engine/fetchTimeout';
// Codio's shared core (core/ in the repository, Rust as WebAssembly), the same file the Android and iPhone apps load.
import 'codio-core';

import React from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { EngineProvider } from './engine';
import App from './app/App';
import { startMovieData } from './engine/movieData';

// The core loads in a few milliseconds; the app starts once it has, since the engine ranks and checks with it.
const core = (window as any).CodioCore;
const ready: Promise<void> = core?.loaded ?? Promise.resolve();
const root = createRoot(document.getElementById('app')!);
ready.catch(() => { /* the app starts anyway; the error log has it */ }).then(() => root.render(
    <React.StrictMode>
        <HashRouter>
            <EngineProvider>
                <App />
            </EngineProvider>
        </HashRouter>
    </React.StrictMode>
)).then(startMovieData);
