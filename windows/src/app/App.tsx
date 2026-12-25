// Codio for Windows: the pages, and what runs whatever page is open (downloads, music, Send to TV, the ambient
// screen, the access password, account sync when the window comes back into focus).

import React, { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useEngine } from 'codio/engine';
import { DownloadWorker } from 'codio/routes/Codio/downloads';
import { MiniPlayer } from 'codio/routes/Codio/music';
import { AccessGate } from 'codio/routes/Codio/AccessLock';
import Ambient from 'codio/routes/Codio/Ambient';
import Rating from 'codio/routes/Codio/Rating';
import PageError from 'codio/routes/Codio/PageError';
import SendReceiver from 'codio/routes/Codio/sendReceiver';
import hideBootScreen from './bootScreen';
import Pages from './Pages';
import { onNotice } from 'codio/engine/health';
import { ToastProvider, useToast } from './toast';
import useGoBack from './useGoBack';
import { useFullscreen } from './fullscreen';
import './App.less';

const typing = (target: EventTarget | null) => {
    const element = target as HTMLElement | null;
    return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable);
};

/** Says so when an addon stops answering. */
const AddonNotices = () => {
    const toast = useToast();
    useEffect(() => onNotice((message) => toast.show({ type: 'info', title: 'Addons', message, timeout: 6000 })), [toast]);
    return null;
};

const App = () => {
    const engine = useEngine();
    const location = useLocation();
    const goBack = useGoBack();
    const [fullscreen, setFullscreen] = useFullscreen();

    useEffect(() => hideBootScreen(), []);

    // The account, its addons, library and new episodes, fetched again whenever the window comes back, and when the
    // connection does (progress saved while offline then goes to the account).
    useEffect(() => {
        const pull = () => {
            for (const action of ['PullAddonsFromAPI', 'PullUserFromAPI', 'SyncLibraryWithAPI', 'PullNotifications']) {
                void engine.transport.dispatch({ action: 'Ctx', args: { action, args: action === 'PullUserFromAPI' ? {} : undefined } });
            }
        };
        pull();
        window.addEventListener('focus', pull);
        window.addEventListener('online', pull);
        return () => {
            window.removeEventListener('focus', pull);
            window.removeEventListener('online', pull);
        };
    }, [engine]);

    // Backspace goes back (the player handles its own keys); F11 is full screen everywhere.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented || typing(event.target)) return;
            if (event.key === 'F11') {
                event.preventDefault();
                setFullscreen(!fullscreen);
            } else if (event.key === 'Backspace' && !location.pathname.startsWith('/player/')) {
                event.preventDefault();
                goBack();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [goBack, location.pathname, fullscreen, setFullscreen]);

    return (
        <AccessGate>
            <ToastProvider>
                <AddonNotices />
                <DownloadWorker />
                <PageError><SendReceiver /></PageError>
                <PageError><MiniPlayer /></PageError>
                <Ambient />
                <PageError><Pages /></PageError>
                <PageError><Rating /></PageError>
            </ToastProvider>
        </AccessGate>
    );
};

export default App;
