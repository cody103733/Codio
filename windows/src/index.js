// Copyright (C) 2017-2023 Smart code 203358507

if (typeof process.env.SENTRY_DSN === 'string') {
    const Sentry = require('@sentry/browser');
    Sentry.init({ dsn: process.env.SENTRY_DSN });
}

// Codio: the shareable error log (Settings > About > Error log) starts before anything else can fail.
require('./routes/Codio/errorLog').install();
// Every request the page makes gives up after a while (an addon that never answers would hold up the ones after it).
require('./core/fetchTimeout');

const Bowser = require('bowser');
const browser = Bowser.parse(window.navigator?.userAgent || '');
if (browser?.platform?.type === 'desktop') {
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', '');
}

const React = require('react');
const ReactDOM = require('react-dom/client');
const { HashRouter } = require('react-router-dom');
const i18n = require('i18next');
const { initReactI18next } = require('react-i18next');
const english = require('stremio-translations/en-US.json');
const App = require('./App');
const { default: WebUpdateScreen } = require('./App/WebUpdateScreen');
const { CoreProvider } = require('./core');
const { FileDropProvider, PlatformProvider } = require('./common');

// Codio: the app's own name in every message.
const rename = (table) => Object.fromEntries(Object.entries(table).map(([key, text]) => [key, typeof text === 'string' ? text.replace(/Stremio/g, 'Codio') : text]));
// Only English is part of the start-up code; another language is loaded when the profile asks for it.
const otherLanguages = {
    type: 'backend',
    init: () => { /* nothing to set up */ },
    read: (language, _namespace, done) => {
        import(/* webpackChunkName: "languages/[request]" */ `stremio-translations/${language}.json`)
            .then((table) => done(null, rename(table.default ?? table)), (error) => done(error, null));
    }
};

i18n
    .use(otherLanguages)
    .use(initReactI18next)
    .init({
        resources: { 'en-US': { translation: rename(english) } },
        partialBundledLanguages: true,
        load: 'currentOnly',
        react: { useSuspense: false },
        lng: 'en-US',
        fallbackLng: 'en-US',
        interpolation: {
            escapeValue: false
        }
    });

const appInfo = {
    appVersion: process.env.VERSION,
    shellVersion: null
};

// Codio's shared core (core/ in the repository, Rust as WebAssembly; copied here by assemble.js): source ranking and
// checks, the same code as the Android and iPhone apps. It loads in a few milliseconds; the app starts once it has.
const CodioCore = require('./common/AutoPlay/codio-core');

const root = ReactDOM.createRoot(document.getElementById('app'));
CodioCore.loaded.then(() => root.render(
    <React.StrictMode>
        <PlatformProvider>
            <CoreProvider appInfo={appInfo}>
                <FileDropProvider>
                    <HashRouter>
                        <>
                            <WebUpdateScreen />
                            <App />
                        </>
                    </HashRouter>
                </FileDropProvider>
            </CoreProvider>
        </PlatformProvider>
    </React.StrictMode>
));
