// The Up Next card, bottom right: near the end of an episode it shows the next one with a countdown, and the
// player starts it when the countdown runs out. The same rules on every Codio app (see DESIGN.md):
//
//  - Credits timed (IntroDB): the card comes up as the credits start and counts down 10 seconds.
//  - Credits not timed: the card comes up "Up Next" seconds before the end (Settings) and counts down to the end.
//  - "Next episode" set to Off: the card still offers the next episode, but nothing starts by itself.
//  - "Up Next" set to Don't show: no card.
//
// The countdown follows the video's position, so it stops while paused and goes away after seeking back.

import React from 'react';
import classnames from 'classnames';
import styles from './UpNext.less';
import { codioCore } from 'stremio/common/AutoPlay/core';

export type UpNextState = {
    // A countdown is running: `left` seconds to go, `fraction` 0..1 of it done.
    counting: boolean,
    left: number,
    fraction: number,
    // The countdown ran out: start the next episode now.
    fire: boolean,
};

// The card for position t (seconds), or null when it isn't time yet (or never is). The timing is in Codio's shared
// core (core/src/player.rs).
export const upNextAt = (outro: { start: number, end: number } | null, t: number, duration: number, beforeEndMs: number, playsByItself: boolean): UpNextState | null => {
    const core = codioCore();
    if (!core) return null;
    try {
        const m = core.call('playerMoment', { skip: outro ? { outro } : {}, t, duration, hasNext: true, beforeEndMs: beforeEndMs || 0, playsByItself });
        return m.upNext ?? null;
    } catch (e) {
        console.error('core playerMoment', e);
        return null;
    }
};

type Props = {
    className?: string,
    state: UpNextState,
    video: { title?: string, name?: string, season?: number, episode?: number, thumbnail?: string | null },
    fallbackPicture?: string | null,
    raised: boolean,
    onPlay: () => void,
    onDismiss: () => void,
};

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

const UpNext = ({ className, state, video, fallbackPicture, raised, onPlay, onDismiss }: Props) => {
    const [failed, setFailed] = React.useState(false);
    const picture = (!failed && video.thumbnail) || fallbackPicture || null;
    const title = video.title || video.name || '';
    const episode = typeof video.season === 'number' && typeof video.episode === 'number' ? `S${video.season} E${video.episode}` : '';
    return (
        <div className={classnames(className, styles['up-next'], { [styles['raised']]: raised })} onMouseDown={stop} onDoubleClick={stop} onClick={stop}>
            <div className={styles['picture']}>
                {picture ? <img src={picture} alt={''} onError={() => setFailed(true)} /> : null}
                {
                    state.counting || state.fraction >= 1 ?
                        <div className={styles['countdown']}><div style={{ width: `${state.fraction * 100}%` }} /></div>
                        : null
                }
            </div>
            <div className={styles['text']}>
                <div className={classnames(styles['heading'], { [styles['counting']]: state.counting })}>
                    {state.counting ? `Up Next in ${Math.max(1, Math.ceil(state.left))}` : 'Up Next'}
                </div>
                <div className={styles['episode']}>{[episode, title].filter(Boolean).join('  ·  ')}</div>
                <div className={styles['buttons']}>
                    <button className={styles['play']} tabIndex={-1} onClick={(e) => { e.stopPropagation(); onPlay(); }}>
                        <span className={styles['triangle']} />Play now
                    </button>
                    <button className={styles['dismiss']} tabIndex={-1} onClick={(e) => { e.stopPropagation(); onDismiss(); }}>
                        Watch credits
                    </button>
                </div>
            </div>
        </div>
    );
};

export default UpNext;
