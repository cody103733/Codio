// The player's icons, drawn as plain strokes so they match the rest of Codio (white on dark, round ends).

import React from 'react';

export type IconName =
    'play' | 'pause' | 'next' | 'back' | 'volume' | 'volume-low' | 'muted' | 'subtitles' | 'audio' | 'speed' |
    'fullscreen' | 'fullscreen-exit' | 'people' | 'moon' | 'episodes' | 'replay10' | 'forward10' | 'check' | 'close' | 'more';

const PATHS: Record<IconName, React.ReactNode> = {
    play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />,
    pause: <><rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" /></>,
    next: <><path d="M6 5.5v13l9-6.5z" fill="currentColor" stroke="none" /><path d="M18 5.5v13" /></>,
    back: <path d="M15 5l-7 7 7 7" />,
    volume: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" /><path d="M15.5 8.5a5 5 0 010 7M18 6a8.5 8.5 0 010 12" /></>,
    'volume-low': <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" /><path d="M15.5 8.5a5 5 0 010 7" /></>,
    muted: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></>,
    subtitles: <><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M7 12.5h3.5M13 12.5h4M7 15.5h6M15.5 15.5h1.5" /></>,
    audio: <><path d="M9 18V6.5l11-2V16" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></>,
    speed: <><path d="M4.5 16a8 8 0 1115 0" /><path d="M12 16l4-5.5" /></>,
    fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
    'fullscreen-exit': <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />,
    people: <><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19a5.5 5.5 0 0111 0" /><circle cx="16.5" cy="9.5" r="2.6" /><path d="M15.5 14.2a4.6 4.6 0 015.5 4.8" /></>,
    moon: <path d="M19 14.5A7.5 7.5 0 019.5 5a7.5 7.5 0 109.5 9.5z" />,
    episodes: <><rect x="3" y="4.5" width="18" height="11" rx="2" /><path d="M7 19.5h10" /></>,
    replay10: <><path d="M5 12a7 7 0 107-7H9" /><path d="M11 2.5L8.5 5 11 7.5" /><text x="12" y="15.5" fontSize="6.5" fontWeight="700" textAnchor="middle" fill="currentColor" stroke="none">10</text></>,
    forward10: <><path d="M19 12a7 7 0 11-7-7h3" /><path d="M13 2.5L15.5 5 13 7.5" /><text x="12" y="15.5" fontSize="6.5" fontWeight="700" textAnchor="middle" fill="currentColor" stroke="none">10</text></>,
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    close: <path d="M6 6l12 12M18 6L6 18" />,
    more: <><circle cx="6" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="18" cy="12" r="1.4" fill="currentColor" /></>,
};

const Icon = ({ name, className }: { name: IconName, className?: string }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {PATHS[name]}
    </svg>
);

export default Icon;
