// Codio Search: the query box and Movies / Shows chips at the top, results (or recent searches) below.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import classnames from 'classnames';
import { useSearchParams } from 'react-router-dom';

import { searchCatalogs, homeCatalogs, loadCatalog, type Addon, type Meta } from './api';
import { codioCore } from 'codio/autoplay/core';
import { NavBar, PosterGrid, Spinner, styles } from './components';
import { limits } from 'codio/engine/limits';
import { useAddons, useOpen } from './useCodio';
import { labelOf, menus } from './menus';
import { get as tmdb, pool, tmdbKey, today, toPick } from './forYouData';

// Movies / Shows / Both filter (names and order from the core, menus.ts). Remembered for this run of the app; starts
// on Both.
type Kind = 'both' | 'movie' | 'series';
const isKind = (id: string): id is Kind => id === 'both' || id === 'movie' || id === 'series';
let lastKind: Kind = 'both';

// Recent searches (newest first), listed while nothing is typed. A search is kept once you open one of its results.
const RECENT_KEY = 'codioRecentSearches';
const loadRecent = (): string[] => {
    try {
        const list = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(list) ? list.filter((q) => typeof q === 'string').slice(0, 8) : [];
    } catch (_e) {
        return [];
    }
};
const saveRecent = (list: string[]) => {
    try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch (_e) { /* storage full or off */ }
    return list;
};

// ---- best match first, and a spelling fix: Codio's shared core (core/src/search.rs), the same as on iPhone.

const keyOf = (m: Meta) => `${m.type}/${m.id}`;

// One list from every catalog's results: best fit first, then the most popular. best is 3 or more when nothing fits
// well (time to try the spelling fix). Without the core: the lists one after another.
const mergeLists = (q: string, lists: Meta[][], topic: Meta[] = [], topicPlace = 2): { items: Meta[], best: number } => {
    const byKey = new Map<string, Meta>();
    [...lists, topic].forEach((l) => l.forEach((m) => { if (!byKey.has(keyOf(m))) byKey.set(keyOf(m), m); }));
    const core = codioCore();
    if (core) {
        try {
            const r = core.call('searchMerge', { query: q, lists: lists.map((l) => l.map((m) => ({ id: keyOf(m), name: m.name }))), topic: topic.map((m) => ({ id: keyOf(m) })), topicPlace });
            const items = (Array.isArray(r?.items) ? r.items : []).map((i: any) => byKey.get(String(i?.id))).filter(Boolean) as Meta[];
            return { items, best: typeof r?.best === 'number' ? r.best : 4 };
        } catch (e) {
            console.error('core searchMerge', e);
        }
    }
    return { items: Array.from(byKey.values()), best: 4 };
};

// Titles the spelling fix can choose from: the popular lists (fetched once a run), the library and what you watched.
let popularTitles: Promise<string[]> | null = null;
const knownTitles = async (addons: Addon[]): Promise<string[]> => {
    if (!popularTitles) {
        const lists = homeCatalogs(addons).filter((c) => c.type === 'movie' || c.type === 'series').slice(0, 4);
        popularTitles = Promise.all(lists.map((c) => Promise.race([
            loadCatalog(c, null, 0, null).catch(() => [] as Meta[]),
            new Promise<Meta[]>((resolve) => setTimeout(() => resolve([]), limits().addonMs)),
        ])))
            .then((all) => all.flat().map((m) => m.name));
    }
    const library: string[] = [];
    ['library', 'library_recent'].forEach((key) => {
        try {
            const items = JSON.parse(window.localStorage.getItem(key) ?? '{}')?.items ?? {};
            Object.values(items).forEach((it: any) => { if (it && typeof it.name === 'string') library.push(it.name); });
        } catch (_e) { /* no library yet */ }
    });
    return [...(await popularTitles), ...library];
};

const suggestFor = (q: string, titles: string[]): string | null => {
    const core = codioCore();
    if (!core) return null;
    try {
        const s = core.call('searchSuggest', { query: q, titles });
        return typeof s === 'string' && s.length > 0 ? s : null;
    } catch (e) {
        console.error('core searchSuggest', e);
        return null;
    }
};

// ---- by topic ("christmas movies"): the core reads the words and says what to ask TMDB (core/src/topic.rs).

type TopicStep = { place: number, needsKey: boolean, need: string[], items: any[] };
const topicStep = (query: string, kind: Kind, answers: Record<string, any>): TopicStep | null => {
    const core = codioCore();
    if (!core) return null;
    try {
        return core.call('topicSearch', { query, kind, day: today(), hasKey: tmdbKey().length > 0, answers }) ?? null;
    } catch (e) {
        console.error('core topicSearch', e);
        return null;
    }
};

// Follows the core's steps: the keywords, the titles, then their IMDb ids in two goes. found gets the titles so far.
const topicTitles = async (query: string, kind: Kind, first: TopicStep, current: () => boolean, found: (items: Meta[]) => void) => {
    const answers: Record<string, any> = {};
    let step: TopicStep | null = first;
    for (let turn = 0; turn < 8 && step && step.need.length > 0 && current(); turn++) {
        const need: string[] = step.need;
        const got = await pool(need, tmdb);
        need.forEach((path, i) => { answers[path] = got[i] ?? null; });
        step = topicStep(query, kind, answers);
        if (step && step.items.length > 0 && current()) found(step.items.map(toPick));
    }
};
// Titles found by name wait this long for the topic's, when those come first: then nothing moves.
const HOLD_MS = 4000;

const Search = () => {
    const addons = useAddons();
    const [kind, setKindState] = useState<Kind>(lastKind);
    const setKind = (k: Kind) => {
        lastKind = k;
        setKindState(k);
    };
    const catalogs = useMemo(() => searchCatalogs(addons).filter((c) => kind === 'both' || c.type === kind), [addons, kind]);
    const opener = useOpen();
    const [recent, setRecent] = useState(loadRecent);
    const [searchParams, setSearchParams] = useSearchParams();
    const [query, setQuery] = useState(() => searchParams.get('search') ?? '');
    const [results, setResults] = useState<Meta[]>([]);
    const [pending, setPending] = useState(0);
    const [searched, setSearched] = useState('');
    // The spelling searched for instead ("Showing results for …"); exact: the person asked for their own words.
    const [fixed, setFixed] = useState<string | null>(null);
    const [exact, setExact] = useState(false);
    // A topic, but no TMDB key to look it up with: what to say.
    const [note, setNote] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const request = useRef(0);

    useEffect(() => {
        input.current?.focus();
    }, []);

    useEffect(() => {
        const q = query.trim();
        const timer = setTimeout(() => {
            const id = ++request.current;
            setResults([]);
            setFixed(null);
            setNote(null);
            setSearched(q);
            setSearchParams(q.length > 0 ? { search: q } : {}, { replace: true });
            if (q.length === 0) {
                setPending(0);
                return;
            }
            const wanted = (list: Meta[]) => list.filter((m) => kind === 'both' || m.type === kind);
            // Each list gets an addon's time and no more, so a slow addon only leaves its own results out.
            const search = (text: string) => Promise.all(catalogs.map((c) => Promise.race([
                loadCatalog(c, null, 0, text).catch(() => [] as Meta[]),
                new Promise<Meta[]>((resolve) => setTimeout(() => resolve([]), limits().addonMs)),
            ]).then(wanted)));
            const lists: Meta[][] = catalogs.map(() => []);
            const first = topicStep(q, kind, {});
            if (first?.needsKey) setNote(labelOf(menus().searchHint, 'topicKey') ?? null);
            const about = first && !first.needsKey ? first : null;
            let topic: Meta[] = [];
            let hold = about !== null && about.place < 2;
            const show = () => {
                if (id === request.current && !hold) setResults(mergeLists(q, lists, topic, about?.place).items);
            };
            setPending(catalogs.length + (about ? 1 : 0));
            const byTopic = about === null ? Promise.resolve() :
                topicTitles(q, kind, about, () => id === request.current, (items) => { topic = items; hold = false; show(); })
                    .catch((e) => console.error('topic search', e))
                    .then(() => {
                        if (id !== request.current) return;
                        hold = false;
                        show();
                        setPending((p) => Math.max(0, p - 1));
                    });
            if (hold) setTimeout(() => { if (hold) { hold = false; show(); } }, HOLD_MS);
            const each = catalogs.map((c, index) => loadCatalog(c, null, 0, q).catch(() => [] as Meta[]).then((list) => {
                if (id !== request.current) return;
                lists[index] = wanted(list);
                show();
                setPending((p) => Math.max(0, p - 1));
            }));
            // Nothing close: fix the spelling from titles Codio knows and search that ("the godfathr" -> "the godfather").
            // A slow addon does not hold it up: it runs when every list is in, or after 3 seconds.
            const settled = Promise.race([Promise.all(each), new Promise((resolve) => setTimeout(resolve, 3000))]);
            void Promise.all([settled, byTopic]).then(async () => {
                if (topic.length > 0 || id !== request.current || exact || mergeLists(q, lists).best < 3) return;
                // Then the titles this search found (addons often find the film but list it below near misses).
                const s = suggestFor(q, [...await knownTitles(addons), ...mergeLists(q, lists).items.map((m) => m.name)]);
                if (!s || s.toLowerCase() === q.toLowerCase() || id !== request.current) return;
                setPending(1);
                const more = await search(s);
                if (id !== request.current) return;
                setPending(0);
                const r = mergeLists(s, [...more, ...lists]);
                if (r.best < 3) {
                    setFixed(s);
                    setResults(r.items);
                }
            });
        }, 450);
        return () => clearTimeout(timer);
    }, [query, catalogs, kind, exact]);

    const remember = () => {
        const q = query.trim();
        if (q.length > 0) saveRecent([q, ...loadRecent().filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 8));
    };
    const open = (meta: Meta) => { remember(); opener.open(meta); };
    const play = (meta: Meta) => { remember(); opener.play(meta); };

    return (
        <div className={classnames(styles['codio'], styles['flat'], styles['search'])}>
            <div className={styles['search-left']}>
                <div className={styles['search-query']}>
                    <input
                        ref={input}
                        className={styles['search-input']}
                        value={query}
                        placeholder={`Search ${(labelOf(menus().searchHint, 'field') ?? '').toLowerCase()}`.trim()}
                        spellCheck={false}
                        maxLength={60}
                        onChange={(e) => { setExact(false); setQuery(e.target.value); }}
                    />
                </div>
                <div className={styles['search-types']}>
                    {menus().searchKinds.filter((i) => isKind(i.id)).map(({ id: k, label }) => (
                        <button
                            key={k}
                            className={classnames(styles['chip'], { [styles['selected']]: kind === k })}
                            onClick={() => setKind(k as Kind)}
                            onMouseDown={(e) => e.preventDefault()}>
                            {label}
                        </button>
                    ))}
                    {fixed !== null && query.trim().length > 0 ?
                        <div className={styles['search-fixed']}>
                            <span>Showing results for “{fixed}”</span>
                            <button onClick={() => setExact(true)}>Search instead for “{query.trim()}”</button>
                        </div>
                        : null}
                    {note !== null && query.trim().length > 0 ? <div className={styles['search-fixed']}><span>{note}</span></div> : null}
                </div>
            </div>
            <div className={styles['search-results']}>
                {query.trim().length > 0 ? <PosterGrid items={results} cols={7} onOpen={open} onPlay={play} /> : null}
                {
                    results.length === 0 && query.trim().length > 0 ?
                        <div className={styles['search-empty']}>
                            {pending > 0 ? <Spinner /> : searched.length > 0 ? `No results for “${searched}”` : null}
                        </div>
                        : null
                }
                {
                    query.trim().length === 0 && recent.length > 0 ?
                        <div className={styles['recent']}>
                            <div className={styles['recent-title']}>{labelOf(menus().searchHint, 'recent')}</div>
                            {recent.map((q) => <button key={q} className={styles['recent-row']} onClick={() => setQuery(q)}>{q}</button>)}
                            <button className={classnames(styles['recent-row'], styles['clear'])} onClick={() => setRecent(saveRecent([]))}>{labelOf(menus().searchHint, 'clearRecent')}</button>
                        </div>
                        : null
                }
            </div>
            <NavBar current={5} />
        </div>
    );
};

export default Search;
