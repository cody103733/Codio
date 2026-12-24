// Full screen: Codio.exe makes its own window full screen (the video is drawn by the window, not the page); in a
// browser the page asks for it itself.

import { useCallback, useEffect, useState } from 'react';
import shell from './shell';

let current = false;
const listeners = new Set<(on: boolean) => void>();
const tell = (on: boolean) => {
    current = on;
    listeners.forEach((l) => l(on));
};

if (shell.active) {
    shell.on('win-visibility-changed', (data: any) => {
        if (typeof data?.isFullscreen === 'boolean') tell(data.isFullscreen);
    });
} else {
    document.addEventListener('fullscreenchange', () => tell(document.fullscreenElement !== null));
}

export const setFullscreen = (on: boolean) => {
    if (shell.active) {
        shell.send('win-set-visibility', { fullscreen: on });
        tell(on);
    } else if (on) {
        void document.documentElement.requestFullscreen?.().catch(() => { /* not allowed here */ });
    } else if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => { /* already left */ });
    }
};

export const useFullscreen = (): [boolean, (on: boolean) => void] => {
    const [on, setOn] = useState(current);
    useEffect(() => {
        listeners.add(setOn);
        setOn(current);
        return () => {
            listeners.delete(setOn);
        };
    }, []);
    const set = useCallback((value: boolean) => setFullscreen(value), []);
    return [on, set];
};
