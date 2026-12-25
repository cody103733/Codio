// For You: rows picked for this profile from what it watched and rated (DESIGN.md "For You"). The picks are made by
// forYouData.ts and kept for the day; the page shows the saved ones at once and new ones when those are out of date.

import React, { useEffect, useState } from 'react';
import classnames from 'classnames';

import { backgroundOf, logoOf, infoLine, parseMeta, type Meta } from './api';
import { NavBar, Backdrop, TitleArt, Spinner, CodioButton, styles } from './components';
import { Row } from './Home';
import { supportsMeta } from './Calendar';
import { useAddons, useHomeScroll, useOpen } from './useCodio';
import { build, cached, needsBuild, type ForYouResult } from './forYouData';

// The first pick with its description, rating and logo, from the addon that has its details.
const useDetails = (pick: Meta | null): Meta | null => {
    const addons = useAddons();
    const [full, setFull] = useState<Meta | null>(null);
    useEffect(() => {
        if (!pick) return;
        let current = true;
        const addon = addons.find((a) => supportsMeta(a, pick.type, pick.id));
        if (addon) {
            fetch(`${addon.base}/meta/${encodeURIComponent(pick.type)}/${encodeURIComponent(pick.id)}.json`)
                .then((r) => r.json())
                .then((r) => { if (current && r?.meta) setFull(parseMeta(r.meta, pick.type)); })
                .catch(() => { /* the pick as it is */ });
        }
        return () => { current = false; };
    }, [pick?.id, addons]);
    return full && full.id === pick?.id ? { ...pick, ...full } : pick;
};

const ForYou = () => {
    const { open, play } = useOpen();
    const [result, setResult] = useState<ForYouResult | null>(cached);
    const [message, setMessage] = useState<string | null>(null);
    const [active, setActive] = useState<Meta | null>(null);
    const { dim, solid, inRows, onScroll } = useHomeScroll();

    const refresh = (fresh: boolean) => {
        setMessage(null);
        // The page is drawn first: comparing the whole movie list takes a moment.
        setTimeout(() => {
            if (!fresh && !needsBuild()) return;
            const made = build(fresh);
            if (made.result) setResult(made.result);
            setMessage(made.message);
        }, 30);
    };
    useEffect(() => { refresh(false); }, []);

    const rows = result?.rows ?? [];
    const hero = useDetails(rows[0]?.items[0] ?? null);
    const shown = inRows && active ? active : hero;

    return (
        <div className={classnames(styles['codio'], styles['home'], styles['foryou'])}>
            <Backdrop src={backgroundOf(shown)} delay={inRows ? 300 : 0} />
            <div ref={dim} className={styles['home-dim']} style={{ opacity: 0 }} />
            <div className={styles['page-scroll']} data-scroller={''} onScroll={onScroll}>
                <div className={styles['hero']}>
                    {
                        hero ?
                            <div className={classnames(styles['info'], styles['hero-info'])}>
                                <button className={styles['hero-art']} onClick={() => open(hero)} title={hero.name}>
                                    <TitleArt meta={hero} logo={logoOf(hero)} width={680} height={220} textSize={76} className={styles['info-art']} />
                                </button>
                                <div className={styles['meta-line']}>{infoLine(hero)}</div>
                                {hero.description ? <div className={classnames(styles['body'], styles['lines-3'])} style={{ width: 'calc(var(--u) * 860)' }}>{hero.description}</div> : null}
                                <div className={styles['buttons']}>
                                    <CodioButton label={'Play'} play primary autoFocus onClick={() => (hero.type === 'movie' ? play(hero) : open(hero))} />
                                    <CodioButton label={'More info'} onClick={() => open(hero)} />
                                    <CodioButton label={'New picks'} onClick={() => refresh(true)} />
                                </div>
                            </div>
                            :
                            <div className={styles['foryou-empty']}>
                                <div className={styles['foryou-title']}>For You</div>
                                {message ? <div className={styles['foryou-text']}>{message}</div> : <Spinner />}
                                {message === null ? <div className={styles['foryou-text']}>Finding titles that fit what you watch…</div> : null}
                                {message ? <CodioButton label={'Try again'} primary autoFocus onClick={() => refresh(true)} /> : null}
                            </div>
                    }
                </div>
                <div className={styles['rows']}>
                    {
                        rows.map((row) => (
                            <Row key={row.id} eager title={row.title} catalog={null} items={row.items} onFocusItem={setActive} onOpen={open} onPlay={play} />
                        ))
                    }
                </div>
            </div>
            <NavBar current={1} solid={solid} />
        </div>
    );
};

export default ForYou;
