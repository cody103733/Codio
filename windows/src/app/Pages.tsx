// Codio's pages and where they sit. Pages on a lower level stay open (hidden) under the one on top, so going back to
// Home or a list returns to the same spot: 0 Home, 1 the other top-bar pages, 2 a title's page, 3 the player.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { matchPath, Navigate, Route, Routes, useLocation, useNavigate, type Location } from 'react-router';
import Codio from 'codio/routes/Codio';
import Player from 'codio/player';
import { useProfile } from 'codio/engine';
import { RouteActiveProvider } from './routeActive';

export const PLAYER_PATH = '/player/:stream/:streamTransportUrl?/:metaTransportUrl?/:type?/:id?/:videoId?';
export const DETAIL_PATH = '/metadetails/:type?/:id?/:videoId?';

type Page = { path: string, level: number, element: React.ReactElement };

const PAGES: Page[] = [
    { path: '/intro', level: 1, element: <Codio.Intro /> },
    { path: '/discover/:transportUrl?/:type?/:catalogId?', level: 1, element: <Codio.Discover /> },
    { path: '/movies', level: 1, element: <Codio.Movies /> },
    { path: '/series', level: 1, element: <Codio.Series /> },
    { path: '/foryou', level: 1, element: <Codio.ForYou /> },
    { path: '/music', level: 1, element: <Codio.Music /> },
    { path: '/music/artist/:id', level: 1, element: <Codio.MusicArtist /> },
    { path: '/music/album/:id', level: 1, element: <Codio.MusicAlbum /> },
    { path: '/music/chart/:id', level: 1, element: <Codio.MusicChart /> },
    { path: '/music/podcast/:id', level: 1, element: <Codio.MusicPodcast /> },
    { path: '/stats', level: 1, element: <Codio.Stats /> },
    { path: '/library/:type?', level: 1, element: <Codio.Library /> },
    { path: '/calendar/:year?/:month?', level: 1, element: <Codio.Library /> },
    { path: '/continuewatching/:type?', level: 1, element: <Codio.Library /> },
    { path: '/search', level: 1, element: <Codio.Search /> },
    { path: '/addons/:type?/:transportUrl?/:catalogId?', level: 1, element: <Codio.Addons /> },
    { path: '/settings', level: 1, element: <Codio.Settings /> },
    { path: '/preferences', level: 1, element: <Codio.Settings /> },
    { path: DETAIL_PATH, level: 2, element: <Codio.Detail /> },
    // Links made by older versions.
    { path: '/detail/:type?/:id?/:videoId?', level: 2, element: <Codio.Detail /> },
    { path: PLAYER_PATH, level: 3, element: <Player /> },
    { path: '/', level: 0, element: <Codio.Home /> },
];
const LEVELS = 4;

const pageAt = (location: Location) => PAGES.find((page) => matchPath({ path: page.path, end: true }, location.pathname));

type Open = { page: Page, location: Location } | null;

const opened = (before: Open[], location: Location): Open[] => {
    const page = pageAt(location);
    if (!page) return before;
    return Array.from({ length: LEVELS }, (_, level) => level < page.level ? before[level] ?? null : level === page.level ? { page, location } : null);
};

/** Where Back goes when there is no page to go back to (Codio opened on a title or the player). */
export const backFallback = (location: Location): string => {
    for (const path of [PLAYER_PATH, DETAIL_PATH]) {
        const match = matchPath({ path, end: true }, location.pathname);
        const { type, id, videoId } = match?.params ?? {};
        if (match && type && id && (path === PLAYER_PATH || videoId)) return `/metadetails/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
    }
    return '/';
};

const Pages = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const profile = useProfile() as any;
    const [open, setOpen] = useState<Open[]>(() => opened([], location));
    const signedIn = useRef(profile.auth !== null);

    useLayoutEffect(() => setOpen((before) => opened(before, location)), [location]);

    // Signed out: the intro page. Signed in on the intro page: Home.
    useEffect(() => {
        const now = profile.auth !== null;
        if (signedIn.current && !now) navigate('/intro', { replace: true });
        else if (now && location.pathname === '/intro') navigate('/', { replace: true });
        signedIn.current = now;
    }, [profile.auth, location.pathname]);

    if (!pageAt(location)) return <Navigate to={'/'} replace />;
    const shown = open.filter((o): o is NonNullable<Open> => o !== null);
    return (
        <>
            {shown.map((o, index) => {
                const top = index === shown.length - 1;
                return (
                    <div key={`${o.page.level}:${o.page.path}`} className={'codio-page'} style={top ? undefined : { visibility: 'hidden', pointerEvents: 'none' }} aria-hidden={!top}>
                        <RouteActiveProvider value={top}>
                            <Routes location={o.location}>
                                <Route path={o.page.path} element={o.page.element} />
                            </Routes>
                        </RouteActiveProvider>
                    </div>
                );
            })}
        </>
    );
};

export default Pages;
