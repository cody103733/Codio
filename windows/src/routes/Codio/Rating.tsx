// Rating a title on the PC: five big stars that follow the pointer in half stars, and a click saves. On the keyboard,
// left and right move half a star and Enter saves. Opened by Rate on a title's page, and by itself after a movie or a
// show's last episode ("How was it?"). It lies over every page (App.tsx).

import React, { useEffect, useRef, useState } from 'react';
import classnames from 'classnames';
import { useToast } from 'codio/app/toast';
import { CodioButton, useEscape, styles } from './components';
import { at, look as lookOf, openAt, openRating, saveRating, step, useRatingCard, useStars, type Card, type Look } from './ratings';

const Star = ({ fill }: { fill: number }) => (
    <svg viewBox={'0 0 24 24'} className={styles['rate-star']}>
        <path d={STAR} className={styles['rate-star-empty']} />
        <path d={STAR} className={styles['rate-star-full']} style={{ clipPath: `inset(0 ${(1 - fill) * 100}% 0 0)` }} />
    </svg>
);
const STAR = 'M12 1.8l3.1 6.6 7.1.9-5.2 5 1.3 7.2L12 18l-6.3 3.5L7 14.3l-5.2-5 7.1-.9z';

const RateCard = ({ card }: { card: Card }) => {
    const toast = useToast();
    const had = useStars(card.id);
    const [picked, setPicked] = useState<Look>(() => openAt(had));
    const [hover, setHover] = useState<Look | null>(null);
    const stars = useRef<HTMLButtonElement>(null);
    const shown = hover ?? picked;
    const close = () => openRating(null);
    const save = (value: number) => {
        toast.show({ type: 'success', message: saveRating(card, value) });
        close();
    };
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null;
        stars.current?.focus();
        return () => before?.focus?.();
    }, []);
    useEscape(() => { close(); return true; });
    const under = (e: React.MouseEvent) => {
        const box = stars.current!.getBoundingClientRect();
        return at((e.clientX - box.left) / box.width);
    };
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        setPicked(step(shown.stars, e.key === 'ArrowLeft' ? -1 : 1));
        setHover(null);
    };
    return (
        <div className={classnames(styles['codio'], styles['rate'])} onClick={close}>
            <div className={styles['rate-card']} role={'dialog'} aria-label={'Rate'} onClick={(e) => e.stopPropagation()}>
                <div className={styles['rate-title']}>{card.asked ? 'How was it?' : had > 0 ? 'Your rating' : 'Rate this'}</div>
                <div className={styles['rate-name']}>{card.name}</div>
                <button
                    ref={stars}
                    className={styles['rate-stars']}
                    aria-label={`${shown.label} stars, ${shown.word}`}
                    onMouseMove={(e) => setHover(under(e))}
                    onMouseLeave={() => setHover(null)}
                    onKeyDown={onKeyDown}
                    onClick={(e) => save(e.detail > 0 ? under(e).stars : shown.stars)}
                >
                    {shown.fills.map((fill, i) => <Star key={i} fill={fill} />)}
                </button>
                <div className={styles['rate-word']}>{`${shown.label}  ·  ${shown.word}`}</div>
                <div className={styles['rate-buttons']}>
                    <CodioButton label={'Save'} primary onClick={() => save(picked.stars)} />
                    {had > 0 ? <CodioButton label={'Remove rating'} onClick={() => save(0)} /> : null}
                    <CodioButton label={card.asked ? 'Not now' : 'Cancel'} onClick={close} />
                </div>
            </div>
        </div>
    );
};

// The title page's button: "☆ Rate", or your stars.
export const RateButton = ({ id, type, name }: { id: string, type: string, name: string }) => {
    const stars = useStars(id);
    return <CodioButton label={lookOf(stars).button} onClick={() => openRating({ id, type, name, asked: false })} />;
};

const Rating = () => {
    const card = useRatingCard();
    return card ? <RateCard key={card.id} card={card} /> : null;
};

export default Rating;
