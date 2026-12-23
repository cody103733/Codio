// Library > Calendar: when the next episodes and movies of what you follow come out.
//
// Follows the movies and shows in the Library plus the shows in Continue Watching (at most 60, the most recent
// first). Dates come from each title's page at the catalog addon (Cinemeta lists every episode, also the ones still
// to come). The dates, days and headings come from Codio's shared core (core/src/calendar.rs), the same on every app;
// see DESIGN.md "Calendar".

import React, { useEffect, useMemo, useState } from 'react';
import { type Addon, type Meta } from './api';
import { Spinner, styles } from './components';
import { codioCore } from 'stremio/common/AutoPlay/core';

export type CalendarItem = {
    showId: string,
    type: string,
    name: string,
    poster: string | null,
    videoId: string,
    title: string,
    season: number,
    episode: number,
    lastEpisode: number,
    // Episodes of the show out that day (1 for a movie).
    count: number,
    // The local day it comes out, "yyyy-MM-dd", and "Today", "Friday" or "13 Dec".
    day: string,
    shortDay?: string,
    released: number,
};

type Section = { day: string, heading: string, items: CalendarItem[] };

const MAX_TITLES = 60;
const REFRESH_EVERY = 6 * 3600000;

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// This PC's offset from UTC now, in minutes (east positive).
const tz = () => -new Date().getTimezoneOffset();

export const itemLine = (i: CalendarItem) => {
    if (i.type === 'movie') return 'Movie';
    if (i.count > 1) return `S${i.season} E${i.episode}–E${i.lastEpisode} · ${i.count} episodes`;
    return `S${i.season} E${i.episode}${i.title ? ` · ${i.title}` : ''}`;
};

const supportsMeta = (a: Addon, type: string, id: string) => {
    const resources = Array.isArray(a.manifest?.resources) ? a.manifest.resources : [];
    return resources.some((r: any) => {
        let types = a.manifest?.types, prefixes = a.manifest?.idPrefixes;
        if (typeof r === 'string') {
            if (r !== 'meta') return false;
        } else if (r && typeof r === 'object') {
            if (r.name !== 'meta') return false;
            if (r.types) types = r.types;
            if (r.idPrefixes) prefixes = r.idPrefixes;
        } else return false;
        if (Array.isArray(types) && !types.includes(type)) return false;
        if (Array.isArray(prefixes) && prefixes.length > 0 && !prefixes.some((p: string) => id.startsWith(p))) return false;
        return true;
    });
};

const parse = (m: any, t: Meta): CalendarItem[] => {
    const core = codioCore();
    if (!core) return [];
    try {
        return core.call('calendarItems', { meta: m, title: { id: t.id, type: t.type, name: t.name, poster: t.poster }, now: Date.now(), tz: tz() })
            .map((i: any) => ({ ...i, poster: i.poster ?? null }));
    } catch (e) {
        console.error('core calendarItems', e);
        return [];
    }
};

const itemsFor = async (t: Meta, addons: Addon[]): Promise<CalendarItem[]> => {
    for (const a of addons) {
        if (!supportsMeta(a, t.type, t.id)) continue;
        try {
            const response = await fetch(`${a.base}/meta/${encodeURIComponent(t.type)}/${encodeURIComponent(t.id)}.json`);
            if (!response.ok) continue;
            const json = await response.json();
            if (json?.meta) return parse(json.meta, t);
        } catch (e) {
            // Try the next addon.
        }
    }
    return [];
};

// The last answer, kept while Codio runs so that the Library opens without waiting.
let last: { sig: string, at: number, items: CalendarItem[] } | null = null;

export const useReleaseCalendar = (titles: Meta[], addons: Addon[], ready: boolean) => {
    const follow = useMemo(() => {
        const seen = new Set<string>();
        return titles.filter((m) => (m.type === 'movie' || m.type === 'series') && !seen.has(m.id) && seen.add(m.id)).slice(0, MAX_TITLES);
    }, [titles]);
    const sig = `${follow.map((m) => `${m.type}/${m.id}`).join(',')}|${addons.map((a) => a.base).join(',')}`;
    const [state, setState] = useState<{ items: CalendarItem[], loaded: boolean }>(() => ({ items: last?.items ?? [], loaded: last !== null }));
    useEffect(() => {
        if (!ready || addons.length === 0) return;
        if (last && last.sig === sig && Date.now() - last.at < REFRESH_EVERY) {
            setState({ items: last.items, loaded: true });
            return;
        }
        let cancelled = false;
        (async () => {
            const found: CalendarItem[] = [];
            let next = 0;
            const worker = async () => {
                while (next < follow.length && !cancelled) {
                    const t = follow[next++];
                    found.push(...await itemsFor(t, addons));
                }
            };
            await Promise.all([worker(), worker(), worker(), worker(), worker()]);
            if (cancelled) return;
            last = { sig, at: Date.now(), items: found };
            setState({ items: found, loaded: true });
        })();
        return () => { cancelled = true; };
    }, [sig, ready]);
    const today = dayKey(new Date());
    const page = useMemo((): { sections: Section[], next: string | null } => {
        const core = codioCore();
        try {
            if (core) {
                const p = core.call('calendarPage', { items: state.items, now: Date.now(), tz: tz() });
                return { sections: p.sections, next: p.next ?? null };
            }
        } catch (e) {
            console.error('core calendarPage', e);
        }
        return { sections: [], next: null };
    }, [state.items, today]);
    const { sections, next } = page;
    return { sections, next, loaded: state.loaded };
};

export const nextLine = (next: string | null, loaded: boolean) => {
    if (next) return next;
    return loaded ? 'Upcoming episodes and movies' : 'Looking for release dates…';
};

const Poster = ({ url, name }: { url: string | null, name: string }) => {
    const [failed, setFailed] = useState(false);
    return (
        <span className={styles['cal-poster']}>
            {url && !failed ? <img src={url} alt={''} loading={'lazy'} onError={() => setFailed(true)} /> : <span>{name}</span>}
        </span>
    );
};

const Calendar = ({ sections, loaded, onOpen }: { sections: Section[], loaded: boolean, onOpen: (i: CalendarItem) => void }) => {
    if (sections.length === 0) {
        return loaded ?
            <div className={styles['empty']}>Nothing coming up. New episodes and movies for what's in your Library show up here.</div>
            : <div className={styles['empty']}><Spinner /></div>;
    }
    return (
        <div className={styles['calendar']}>
            {
                sections.map((s) => (
                    <React.Fragment key={s.day}>
                        <div className={styles['cal-day']}>{s.heading}</div>
                        {
                            s.items.map((i) => (
                                <button key={`${i.showId}|${i.videoId}`} className={styles['cal-row']} onClick={() => onOpen(i)}>
                                    <Poster url={i.poster} name={i.name} />
                                    <span className={styles['cal-text']}>
                                        <span className={styles['cal-name']}>{i.name}</span>
                                        <span className={styles['cal-line']}>{itemLine(i)}</span>
                                    </span>
                                    {s.day === 'past' ? <span className={styles['cal-when']}>{i.shortDay}</span> : null}
                                </button>
                            ))
                        }
                    </React.Fragment>
                ))
            }
        </div>
    );
};

export default Calendar;
