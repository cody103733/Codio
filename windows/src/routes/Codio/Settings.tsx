// Codio Settings (as on Android TV): one list, left/right (or click) changes a value, help on the right.
// Holds the auto-play options plus subtitles, audio, player and account, so nothing opens the old pages. What is listed
// comes from the core (menus.ts).

import React, { useMemo, useState } from 'react';
import classnames from 'classnames';
import { useNavigate } from 'react-router';
import { useProfile, usePlatform } from 'stremio/common';
import { useCore } from 'stremio/core';
import { useAutoPlaySettings, type AutoPlaySettings } from 'stremio/common/AutoPlay';
import { NavBar, styles } from './components';
import SignIn from './SignIn';
import { useProfiles, profileColor } from './profiles';
import { hours, libraryEntries, observeNow, profileId, thisYear, watchStats } from './stats';
import { useUpdate, updateLabel, updateHelp } from './update';
import SyncPanel, { syncLabel } from './SyncPanel';
import { engineChoice, switchEngine, type EngineChoice } from 'stremio/core/native/choice';
import { useSyncStatus } from './vault';
import { useSendSettings, sendValue } from './sendReceiver';
import { logText, logCount, clearLog, onLogChange } from './errorLog';
import { menus, type ActionRow, type ChoiceRow } from './menus';

declare const process: { env: Record<string, string | undefined> };

// The rows, their order, words and values come from the core (menus.ts, core/menus/settings.json); what each action
// row does, and the live text on its right, stays here.
type Heading = { kind: 'heading', id: string, label: string };
type More = { kind: 'more', id: string, label: string, help: string, section: string };
type Item = ChoiceRow | ActionRow | Heading | More;

// What each action row the core lists opens or does on this PC. An id not here (another app's) is skipped.
const ROUTES: Record<string, string> = { stats: '/stats', addons: '/addons' };
const ACTIONS = new Set(['stats', 'addons', 'account', 'profiles', 'sync', 'send', 'updates', 'errorLog', 'legal']);
const LEGAL_URL = 'https://github.com/cody103733/Codio/blob/main/NOTICE.md';

// Every row this app can show, with each section's title as a heading in front. Only rows kept in this app's own
// storage (auto-play settings, the Stremio profile and which engine runs) are choices here.
const allItems = (): Item[] => menus().settings.sections.flatMap((section) => [
    { kind: 'heading', id: `heading ${section.id}`, label: section.title } as Item,
    ...section.rows.filter((row) => row.kind === 'action' ? ACTIONS.has(row.id) : row.store === 'autoplay' || row.store === 'profile' || row.id === 'engine'),
]);

// The rows to show now: extras fold away behind a "More options" row at the end of their section, and a row is hidden
// while the on/off row it belongs to is off.
const shownItems = (items: Item[], opened: Set<string>, isOff: (id: string) => boolean): Item[] => {
    const text = menus().settings;
    const list: Item[] = [];
    let section = '';
    let extras: Item[] = [];
    const close = () => {
        if (extras.length === 0) return;
        const open = opened.has(section);
        if (open) list.push(...extras);
        list.push({
            kind: 'more', id: `more ${section}`, section, label: open ? text.fewer : text.more,
            help: open ? text.fewerHelp : text.moreHelp.replace('{names}', extras.map((e) => e.label).join(', ')),
        });
        extras = [];
    };
    items.forEach((item) => {
        if (item.kind === 'heading') {
            close();
            section = item.id;
        }
        if (item.kind === 'choice' && item.under && isOff(item.under)) return;
        if ((item.kind === 'choice' || item.kind === 'action') && item.extra) extras.push(item);
        else list.push(item);
    });
    close();
    return list;
};

// An action row's id, or the kind of any other row.
const aid = (item: Item) => item.kind === 'action' ? item.id : item.kind;

const indexOf = (item: ChoiceRow, value: unknown) => item.values.findIndex((v) => v === value);

const Settings = () => {
    const [settings, update] = useAutoPlaySettings();
    const profile = useProfile() as any;
    const core = useCore() as any;
    const navigate = useNavigate();
    const all = useMemo(allItems, []);
    const [focus, setFocus] = useState(() => all.find((i) => i.kind !== 'heading')?.id ?? '');
    const [opened, setOpened] = useState<Set<string>>(() => new Set());
    const [signingIn, setSigningIn] = useState(false);
    // The passcode form stays open while the mouse wanders over other rows.
    const [syncOpen, setSyncOpen] = useState(false);
    const syncStatus = useSyncStatus();
    const version = useMemo(() => {
        try {
            return process.env.CODIO_VERSION || '';
        } catch (_e) {
            return '';
        }
    }, []);
    const update_ = useUpdate(version);
    const send = useSendSettings();
    const platform = usePlatform() as any;
    const email: string | null = profile?.auth?.user?.email ?? null;
    const profiles = useProfiles();
    const [pick, setPick] = useState(-1);
    const currentIndex = profiles.current ? profiles.list.indexOf(profiles.current) : -1;
    const picked = pick >= 0 && pick < profiles.list.length ? pick : Math.max(0, currentIndex);

    // Read and written by store and key exactly as before, so saved values carry over.
    const current = (item: ChoiceRow): unknown => (item.id === 'engine' ? engineChoice() : item.store === 'autoplay' ? (settings as any)[item.key] : profile?.settings?.[item.key]) ?? item.default;
    const isOff = (id: string) => {
        const parent = all.find((i) => i.id === id);
        const value = parent?.kind === 'choice' ? current(parent) : true;
        return value === false || value === 'off';
    };
    const items = shownItems(all, opened, isOff);

    const change = (item: Item, step: number) => {
        if (aid(item) === 'profiles') {
            const n = profiles.list.length;
            if (n > 0) setPick((picked + step + n) % n);
            return;
        }
        if (item.kind !== 'choice') return;
        const index = indexOf(item, current(item));
        const next = item.values[index < 0 ? 0 : (index + step + item.values.length) % item.values.length];
        if (item.id === 'engine') {
            switchEngine(next as EngineChoice);
        } else if (item.store === 'autoplay') {
            update({ [item.key]: next } as Partial<AutoPlaySettings>);
        } else if (profile?.settings) {
            core.transport.dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...profile.settings, [item.key]: next } } });
        }
    };

    const activate = (item: Item) => {
        if (aid(item) !== 'sync') setSyncOpen(false);
        if (ROUTES[aid(item)]) navigate(ROUTES[aid(item)]);
        else if (aid(item) === 'account') {
            if (email) core.transport.dispatch({ action: 'Ctx', args: { action: 'Logout' } });
            else setSigningIn(true);
        } else if (aid(item) === 'profiles') {
            const p = profiles.list[picked];
            if (p) profiles.switchTo(p);
        } else if (item.kind === 'more') {
            setOpened((current) => {
                const next = new Set(current);
                if (!next.delete(item.section)) next.add(item.section);
                return next;
            });
        } else if (aid(item) === 'sync') {
            setSyncOpen(true);
        } else if (aid(item) === 'legal') {
            platform.openExternal?.(LEGAL_URL);
        } else if (aid(item) === 'send') {
            send.toggle();
        } else if (aid(item) === 'errorLog') {
            copyLog();
        } else if (aid(item) === 'updates') {
            if (update_.state.phase === 'current') update_.check();
            else update_.install();
        } else change(item, 1);
    };

    const statsLabel = useMemo(() => {
        observeNow();
        return `${hours(watchStats(libraryEntries(), profileId(), thisYear()).ms)} h in ${thisYear()} ›`;
    }, [profile?.auth?.user?._id]);

    const valueOf = (item: Item) => {
        const id = aid(item);
        if (id === 'stats') return statsLabel;
        if (ROUTES[id] || id === 'legal') return '›';
        if (id === 'account') return email ? 'Sign out' : 'Sign in';
        if (id === 'updates') return updateLabel(update_.state);
        if (id === 'send') return sendValue(send.settings);
        if (id === 'errorLog') return logNote || (logErrors === 0 ? 'No errors · Copy' : `${logErrors} error${logErrors === 1 ? '' : 's'} · Copy`);
        if (id === 'sync') return syncLabel(syncStatus, !!email);
        if (id === 'profiles') {
            if (profiles.list.length === 0) return email ? 'Make profiles on the iPhone' : 'Sign in first';
            if (profiles.switching) return 'Switching…';
            const p = profiles.list[picked];
            return picked === currentIndex ? `${p.name} (watching)` : `${p.name} · Enter to switch`;
        }
        if (item.kind !== 'choice') return '';
        const value = current(item);
        const index = indexOf(item, value);
        return index >= 0 ? item.labels[index] : String(value ?? '');
    };

    // Error log: the count on its row, the newest lines under its help, and Copy / Save / Clear.
    const [logVersion, setLogVersion] = useState(0);
    const [logNote, setLogNote] = useState('');
    React.useEffect(() => onLogChange(() => setLogVersion((v) => v + 1)), []);
    const logErrors = useMemo(() => logCount('E'), [logVersion]);
    const copyLog = () => {
        navigator.clipboard.writeText(logText()).then(() => setLogNote('Copied'), () => setLogNote('Couldn\'t copy'));
        setTimeout(() => setLogNote(''), 3000);
    };
    const saveLog = () => {
        const url = URL.createObjectURL(new Blob([logText()], { type: 'text/plain' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `codio-error-log-${new Date().toISOString().slice(0, 10)}.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    };
    const syncItem = all.find((i) => i.id === 'sync');
    const helpItem = (syncOpen && syncItem) || items.find((i) => i.id === focus) || items.find((i) => i.kind !== 'heading');
    const helpId = helpItem ? aid(helpItem) : '';
    const versionLine = menus().settings.version.replace('{version}', version);
    const error = menus().error;

    return (
        <div className={classnames(styles['codio'], styles['flat'])}>
            <div className={styles['settings']}>
                <div className={styles['settings-list']}>
                    {error ? <div className={styles['sign-in-error']}>{error}</div> : null}
                    {
                        items.map((item) => item.kind === 'heading' ?
                            <div key={item.id} className={styles['setting-heading']}>{item.label}</div>
                            : (
                                <div
                                    key={item.id}
                                    role={'button'}
                                    tabIndex={0}
                                    className={classnames(styles['setting'], { [styles['link']]: !!ROUTES[aid(item)] || aid(item) === 'legal', [styles['more']]: item.kind === 'more' })}
                                    onMouseEnter={() => setFocus(item.id)}
                                    onFocus={() => { setFocus(item.id); if (aid(item) !== 'sync') setSyncOpen(false); }}
                                    onClick={() => activate(item)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'ArrowLeft' && (item.kind === 'choice' || aid(item) === 'profiles')) { event.preventDefault(); event.stopPropagation(); change(item, -1); }
                                        if (event.key === 'ArrowRight' && (item.kind === 'choice' || aid(item) === 'profiles')) { event.preventDefault(); event.stopPropagation(); change(item, 1); }
                                        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(item); }
                                    }}
                                >
                                    <span className={styles['setting-label']}>{aid(item) === 'account' && email ? `Signed in as ${email}` : aid(item) === 'account' ? 'Not signed in' : item.label}</span>
                                    <span className={styles['setting-value']}>
                                        {item.kind === 'choice' || (aid(item) === 'profiles' && profiles.list.length > 1) ? <span className={styles['arrow']} onClick={(e) => { e.stopPropagation(); change(item, -1); }}>‹</span> : null}
                                        <span>{valueOf(item)}</span>
                                        {item.kind === 'choice' || (aid(item) === 'profiles' && profiles.list.length > 1) ? <span className={styles['arrow']} onClick={(e) => { e.stopPropagation(); change(item, 1); }}>›</span> : null}
                                    </span>
                                </div>
                            ))
                    }
                </div>
                <div className={styles['settings-help']}>
                    {
                        signingIn ?
                            <>
                                <div className={styles['help-title']}>Sign in</div>
                                <SignIn onDone={() => setSigningIn(false)} />
                            </>
                            :
                            <>
                                <div className={styles['help-title']}>{helpItem?.label}</div>
                                {helpId === 'updates' ? <div className={classnames(styles['body'], styles['lines'])}>{`You have Codio ${version}.\n\n${updateHelp(update_.state)}`}</div>
                                    : helpId === 'legal' ? <div className={classnames(styles['body'], styles['lines'])}>{(helpItem as ActionRow).help}</div>
                                        : helpItem && 'help' in helpItem ? <div className={styles['body']}>{helpItem.help}</div> : null}
                                {
                                    helpId === 'profiles' && profiles.list.length > 0 ?
                                        <div className={styles['profile-picks']}>
                                            {profiles.list.map((p, index) => (
                                                <button
                                                    key={p.email}
                                                    title={p.name}
                                                    className={classnames(styles['profile-pick'], { [styles['selected']]: index === currentIndex })}
                                                    onClick={() => { setPick(index); profiles.switchTo(p); }}
                                                >
                                                    <span className={styles['profile-face']} style={{ background: profileColor(p) }}>{p.name.trim().charAt(0).toUpperCase() || '?'}</span>
                                                    <span>{p.name}</span>
                                                </button>
                                            ))}
                                        </div>
                                        : null
                                }
                                {helpId === 'sync' ? <SyncPanel /> : null}
                                {
                                    helpId === 'errorLog' ?
                                        <>
                                            <div className={styles['log-buttons']}>
                                                <button onClick={copyLog}>{logNote || 'Copy'}</button>
                                                <button onClick={saveLog}>Save as file</button>
                                                <button onClick={() => clearLog()}>Clear</button>
                                            </div>
                                            <pre className={styles['log-lines']} data-version={logVersion}>
                                                {logText().split('\n').slice(1).filter(Boolean).slice(-60).reverse().join('\n')}
                                            </pre>
                                        </>
                                        : null
                                }
                                {helpId === 'profiles' && profiles.error ? <div className={styles['sign-in-error']}>{profiles.error}</div> : null}
                            </>
                    }
                </div>
                <div className={styles['version']}>{versionLine}</div>
            </div>
            <NavBar current={8} />
        </div>
    );
};

export default Settings;
