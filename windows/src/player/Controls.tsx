// The player's controls: the title along the top, and along the bottom the timeline with the buttons under it
// (play, jump back and forward, sound on the left; next episode, episodes, subtitles, sound track, speed, cast,
// sleep timer and full screen on the right), as on Codio's other apps.

import React, { useCallback, useRef, useState } from 'react';
import classnames from 'classnames';
import Icon, { type IconName } from './icons';
import type { VideoState } from './video';
import styles from './Player.less';

export type Panel = 'subtitles' | 'audio' | 'speed' | 'episodes' | 'cast' | 'sleep';

type Props = {
    shown: boolean,
    title: string,
    subtitle: string | null,
    hdr: string | null,
    state: VideoState,
    canSeek: boolean,
    hasNext: boolean,
    hasEpisodes: boolean,
    hasSubtitles: boolean,
    hasAudio: boolean,
    subtitlesOn: boolean,
    sleepOn: boolean,
    fullscreen: boolean,
    panel: Panel | null,
    onPanel: (panel: Panel) => void,
    onBack: () => void,
    onTogglePause: () => void,
    onSeek: (ms: number) => void,
    onVolume: (volume: number) => void,
    onMute: () => void,
    onNext: () => void,
    onFullscreen: () => void,
};

export const clock = (ms: number | null) => {
    if (ms === null || !isFinite(ms) || ms < 0) return '0:00';
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

// Clicks on the controls don't reach the picture (which would pause), nor close the menu they open.
const keep = (e: React.SyntheticEvent) => e.stopPropagation();

const Button = ({ icon, label, onClick, on, disabled, big }: { icon: IconName, label: string, onClick: () => void, on?: boolean, disabled?: boolean, big?: boolean }) => (
    <button className={classnames(styles['control'], { [styles['on']]: on, [styles['big']]: big })} title={label} aria-label={label} disabled={disabled}
        onClick={(e) => {
            e.stopPropagation();
            // Space and Enter stay the player's keys, not this button's.
            e.currentTarget.blur();
            onClick();
        }}>
        <Icon name={icon} />
    </button>
);

const Timeline = ({ state, canSeek, onSeek }: { state: VideoState, canSeek: boolean, onSeek: (ms: number) => void }) => {
    const bar = useRef<HTMLDivElement>(null);
    const [hover, setHover] = useState<number | null>(null);
    const [dragging, setDragging] = useState<number | null>(null);
    const duration = state.duration ?? 0;
    const at = useCallback((clientX: number) => {
        const rect = bar.current!.getBoundingClientRect();
        return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
    }, [duration]);
    const onDown = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!canSeek || e.button !== 0) return;
        setDragging(at(e.clientX));
        const move = (ev: MouseEvent) => setDragging(at(ev.clientX));
        const up = (ev: MouseEvent) => {
            window.removeEventListener('mousemove', move);
            window.removeEventListener('mouseup', up);
            setDragging(null);
            onSeek(at(ev.clientX));
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
    };
    const time = dragging ?? state.time ?? 0;
    const part = (ms: number | null) => duration > 0 && ms !== null ? `${Math.min(100, Math.max(0, ms / duration * 100))}%` : '0%';
    return (
        <div className={styles['timeline']} onMouseDown={keep} onClick={keep}>
            <span className={styles['time']}>{clock(time)}</span>
            <div ref={bar} className={classnames(styles['track'], { [styles['seekable']]: canSeek })}
                onMouseDown={onDown}
                onMouseMove={(e) => canSeek && setHover(at(e.clientX))}
                onMouseLeave={() => setHover(null)}>
                <div className={styles['rail']}>
                    <div className={styles['buffered']} style={{ width: part(state.buffered !== null && state.time !== null ? Math.max(state.buffered, state.time) : null) }} />
                    <div className={styles['played']} style={{ width: part(time) }} />
                </div>
                <div className={styles['thumb']} style={{ left: part(time) }} />
                {hover !== null && dragging === null ? <div className={styles['hover-time']} style={{ left: part(hover) }}>{clock(hover)}</div> : null}
            </div>
            <span className={styles['time']}>{duration > 0 ? `-${clock(duration - time)}` : clock(null)}</span>
        </div>
    );
};

const Volume = ({ state, onVolume, onMute }: { state: VideoState, onVolume: (v: number) => void, onMute: () => void }) => {
    const volume = state.volume ?? 100;
    const icon: IconName = state.muted || volume === 0 ? 'muted' : volume < 50 ? 'volume-low' : 'volume';
    return (
        <div className={styles['volume']} onMouseDown={keep} onClick={keep}>
            <Button icon={icon} label={state.muted ? 'Sound on' : 'Mute'} onClick={onMute} />
            <input className={styles['volume-slider']} type={'range'} min={0} max={100} step={1} value={state.muted ? 0 : Math.min(100, volume)}
                aria-label={'Volume'}
                style={{ ['--level' as any]: `${state.muted ? 0 : Math.min(100, volume)}%` }}
                onChange={(e) => onVolume(Number(e.target.value))} />
        </div>
    );
};

const Controls = (p: Props) => {
    const { state } = p;
    return (
        <>
            <div className={classnames(styles['top'], { [styles['hidden']]: !p.shown })} onMouseDown={keep} onClick={keep}>
                <button className={styles['back']} title={'Back'} aria-label={'Back'} onClick={p.onBack}><Icon name={'back'} /></button>
                <div className={styles['heading']}>
                    <div className={styles['title']}>{p.title}</div>
                    {p.subtitle ? <div className={styles['subtitle']}>{p.subtitle}</div> : null}
                </div>
                {p.hdr ? <div className={styles['badge']}>{p.hdr}</div> : null}
            </div>
            <div className={classnames(styles['bottom'], { [styles['hidden']]: !p.shown })} onMouseDown={keep} onClick={keep}>
                <Timeline state={state} canSeek={p.canSeek} onSeek={p.onSeek} />
                <div className={styles['buttons']}>
                    <div className={styles['group']}>
                        <Button big icon={state.paused === false ? 'pause' : 'play'} label={state.paused === false ? 'Pause' : 'Play'} onClick={p.onTogglePause} />
                        <Button icon={'replay10'} label={'Back 10 seconds'} disabled={!p.canSeek} onClick={() => p.onSeek((state.time ?? 0) - 10000)} />
                        <Button icon={'forward10'} label={'Forward 10 seconds'} disabled={!p.canSeek} onClick={() => p.onSeek((state.time ?? 0) + 10000)} />
                        <Volume state={state} onVolume={p.onVolume} onMute={p.onMute} />
                    </div>
                    <div className={styles['group']}>
                        {p.hasNext ? <Button icon={'next'} label={'Next episode'} onClick={p.onNext} /> : null}
                        {p.hasEpisodes ? <Button icon={'episodes'} label={'Episodes'} on={p.panel === 'episodes'} onClick={() => p.onPanel('episodes')} /> : null}
                        <Button icon={'subtitles'} label={'Subtitles'} on={p.panel === 'subtitles' || p.subtitlesOn} onClick={() => p.onPanel('subtitles')} />
                        {p.hasAudio ? <Button icon={'audio'} label={'Sound track'} on={p.panel === 'audio'} onClick={() => p.onPanel('audio')} /> : null}
                        <Button icon={'speed'} label={'Speed and picture'} on={p.panel === 'speed'} onClick={() => p.onPanel('speed')} />
                        <Button icon={'people'} label={'Cast'} on={p.panel === 'cast'} onClick={() => p.onPanel('cast')} />
                        <Button icon={'moon'} label={'Sleep timer'} on={p.panel === 'sleep' || p.sleepOn} onClick={() => p.onPanel('sleep')} />
                        <Button icon={p.fullscreen ? 'fullscreen-exit' : 'fullscreen'} label={p.fullscreen ? 'Leave full screen' : 'Full screen'} onClick={p.onFullscreen} />
                    </div>
                </div>
            </div>
        </>
    );
};

export default Controls;
