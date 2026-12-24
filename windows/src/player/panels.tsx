// The menus the player's buttons open, drawn as Codio's settings are: an inset grouped list with the chosen row
// marked in red.

import React from 'react';
import classnames from 'classnames';
import Icon from './icons';
import type { Track, VideoScale } from './video';
import type { SubtitleChoice } from './useTracks';
import { languageName, trackLanguage } from './languages';
import styles from './Player.less';

const keep = (e: React.SyntheticEvent) => e.stopPropagation();

const Row = ({ label, detail, chosen, onClick }: { label: string, detail?: string | null, chosen: boolean, onClick: () => void }) => (
    <button className={classnames(styles['row'], { [styles['chosen']]: chosen })} onClick={onClick}>
        <span className={styles['row-text']}>
            <span className={styles['row-label']}>{label}</span>
            {detail ? <span className={styles['row-detail']}>{detail}</span> : null}
        </span>
        {chosen ? <Icon className={styles['row-check']} name={'check'} /> : null}
    </button>
);

const Box = ({ className, children }: { className?: string, children: React.ReactNode }) => (
    <div className={className} onMouseDown={keep} onClick={keep} onWheel={keep}>{children}</div>
);

export const SubtitlesPanel = ({ className, choices, delay, onChoose, onDelay }: {
    className?: string, choices: SubtitleChoice[], delay: number, onChoose: (key: string | null) => void, onDelay: (ms: number) => void,
}) => {
    const own = choices.filter((c) => c.embedded);
    const fromAddons = choices.filter((c) => !c.embedded);
    const on = choices.some((c) => c.selected);
    return (
        <Box className={className}>
            <div className={styles['panel-title']}>Subtitles</div>
            <div className={styles['group-list']}>
                <Row label={'Off'} chosen={!on} onClick={() => onChoose(null)} />
            </div>
            {own.length > 0 ? <>
                <div className={styles['heading-small']}>In the video</div>
                <div className={styles['group-list']}>{own.map((c) => <Row key={c.key} label={c.label} detail={c.detail !== c.label ? c.detail : null} chosen={c.selected} onClick={() => onChoose(c.key)} />)}</div>
            </> : null}
            {fromAddons.length > 0 ? <>
                <div className={styles['heading-small']}>From addons</div>
                <div className={styles['group-list']}>{fromAddons.map((c) => <Row key={c.key} label={c.label} detail={c.detail} chosen={c.selected} onClick={() => onChoose(c.key)} />)}</div>
            </> : null}
            {own.length === 0 && fromAddons.length === 0 ? <div className={styles['panel-note']}>This video has no subtitles, and no addon found any.</div> : null}
            {on ? <>
                <div className={styles['heading-small']}>Timing</div>
                <div className={styles['stepper']}>
                    <button onClick={() => onDelay(delay - 250)} aria-label={'Earlier'}>−</button>
                    <span>{delay === 0 ? 'In sync' : `${delay > 0 ? '+' : ''}${(delay / 1000).toFixed(2)} s`}</span>
                    <button onClick={() => onDelay(delay + 250)} aria-label={'Later'}>+</button>
                </div>
            </> : null}
        </Box>
    );
};

export const AudioPanel = ({ className, tracks, selected, onChoose }: { className?: string, tracks: Track[], selected: string | null, onChoose: (id: string) => void }) => (
    <Box className={className}>
        <div className={styles['panel-title']}>Sound track</div>
        <div className={styles['group-list']}>
            {tracks.map((t) => <Row key={t.id} label={languageName(trackLanguage(t)) ?? t.label} detail={t.label} chosen={t.id === selected} onClick={() => onChoose(t.id)} />)}
        </div>
    </Box>
);

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const SpeedPanel = ({ className, speed, scale, onSpeed, onScale }: { className?: string, speed: number, scale: VideoScale, onSpeed: (s: number) => void, onScale: () => void }) => (
    <Box className={className}>
        <div className={styles['panel-title']}>Speed</div>
        <div className={styles['group-list']}>
            {SPEEDS.map((s) => <Row key={s} label={s === 1 ? 'Normal' : `${s}×`} chosen={Math.abs(speed - s) < 0.01} onClick={() => onSpeed(s)} />)}
        </div>
        <div className={styles['heading-small']}>Picture</div>
        <div className={styles['group-list']}>
            <Row label={'Size'} detail={scale === 'fit' ? 'Fit to screen' : scale === 'fill' ? 'Fill the screen' : 'Stretch'} chosen={false} onClick={onScale} />
        </div>
    </Box>
);

export const EpisodesPanel = ({ className, meta, current, onPick }: { className?: string, meta: any, current: string | null, onPick: (video: any) => void }) => {
    const videos: any[] = (meta.videos ?? []).filter((v: any) => typeof v.season === 'number');
    const now = videos.find((v) => v.id === current);
    const [season, setSeason] = React.useState<number>(now?.season ?? videos[0]?.season ?? 1);
    const seasons = Array.from(new Set(videos.map((v) => v.season))).sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
    const list = videos.filter((v) => v.season === season).sort((a, b) => a.episode - b.episode);
    // Opens on the episode playing now, not the top of the season.
    const playing = React.useRef<HTMLButtonElement | null>(null);
    React.useEffect(() => {
        playing.current?.scrollIntoView({ block: 'center' });
    }, []);
    return (
        <Box className={className}>
            <div className={styles['panel-title']}>{meta.name}</div>
            {seasons.length > 1 ?
                <div className={styles['chips']}>
                    {seasons.map((s) => <button key={s} className={classnames(styles['chip'], { [styles['chosen']]: s === season })} onClick={() => setSeason(s)}>{s === 0 ? 'Specials' : `Season ${s}`}</button>)}
                </div>
                : null}
            <div className={styles['episodes']}>
                {list.map((v) => (
                    <button key={v.id} ref={v.id === current ? playing : undefined} className={classnames(styles['episode'], { [styles['chosen']]: v.id === current })} onClick={() => v.id !== current && onPick(v)}>
                        <div className={styles['episode-picture']}>
                            {v.thumbnail ? <img src={v.thumbnail} alt={''} loading={'lazy'} /> : null}
                            {typeof v.progress === 'number' && v.progress > 0 ? <div className={styles['episode-progress']}><div style={{ width: `${Math.min(100, v.progress)}%` }} /></div> : null}
                        </div>
                        <div className={styles['episode-text']}>
                            <div className={styles['episode-title']}>{v.episode}. {v.title || v.name || `Episode ${v.episode}`}</div>
                            {v.watched ? <div className={styles['episode-note']}>Watched</div> : v.id === current ? <div className={styles['episode-note']}>Playing now</div> : null}
                        </div>
                    </button>
                ))}
            </div>
        </Box>
    );
};
