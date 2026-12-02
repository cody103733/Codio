// Send to TV on Windows (SEND.md): phones with Codio on the same Wi-Fi send a movie or episode here and use it as a
// remote. desktop/codio-send.js takes their requests on the network; this component (mounted once in App.js) picks
// them up from it, plays them with Smart auto-play, passes remote buttons to the player (Player.js listens for the
// "codio-remote" event) and reports what the player shows. Also offers what a phone sent through the account.

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useProfile } from 'stremio/common';
import { useProfiles } from './profiles';

type SendRequest = {
    type?: string, id?: string, videoId?: string, name?: string, episode?: string, time?: number, from?: string,
    profile?: { email?: string, name?: string }, nonce?: string, at?: number,
};

const call = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(path, {
        method,
        headers: { 'X-Codio': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    return response.json();
};

const enc = encodeURIComponent;
export const sendLabel = (r: SendRequest) => `${r.name || ''}${r.episode ? `  ·  ${r.episode}` : ''}`;

// ---------------------------------------------------------------- Settings row

export type SendSettings = { enabled: boolean, name: string, address: string | null };

export const useSendSettings = () => {
    const [s, setS] = useState<SendSettings | null>(null);
    useEffect(() => {
        call('/api/send/settings').then(setS).catch(() => setS(null));
    }, []);
    const toggle = () => {
        const enabled = !(s?.enabled ?? true);
        call('/api/send/settings', 'POST', { enabled }).then(setS).catch(() => {});
    };
    return { settings: s, toggle };
};

export const SEND_HELP = 'Phones and iPhones with Codio on the same Wi-Fi can send a movie or episode to this PC and work as a remote. '
    + 'If a phone doesn\'t find this PC, type the address shown here into it. The first time, Windows may ask whether Codio may use your network: allow it on private networks.';

export const sendValue = (s: SendSettings | null) => !s ? '…' : !s.enabled ? 'Off' : s.address ? `On · ${s.address}` : 'On';

// ---------------------------------------------------------------- the receiver

const ACCOUNT_ID = 'codio:sendto';
const FRESH_MS = 6 * 3600 * 1000;

const SendReceiver = () => {
    const navigate = useNavigate();
    const profile = useProfile() as any;
    const profiles = useProfiles();
    const email: string | null = profile?.auth?.user?.email ?? null;
    const authKey: string | null = profile?.auth?.key ?? null;
    const [offer, setOffer] = useState<SendRequest | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const pendingSeek = useRef<{ videoId: string, time: number, until: number } | null>(null);
    const waitingProfile = useRef<{ request: SendRequest, until: number } | null>(null);
    const latest = useRef({ email, profiles, navigate });
    latest.current = { email, profiles, navigate };

    const play = (r: SendRequest) => {
        if (!r.id) return;
        const type = r.type || 'movie';
        const videoId = r.videoId || r.id;
        const ipc = (window as any).chrome?.webview;
        ipc?.postMessage(JSON.stringify({ id: 0, type: 6, args: ['win-focus'] }));
        setNote(`From ${r.from || 'your phone'}: ${sendLabel(r)}`);
        setTimeout(() => setNote(null), 6000);
        pendingSeek.current = r.time && r.time > 5 ? { videoId, time: r.time, until: Date.now() + 180000 } : null;
        latest.current.navigate(`/detail/${enc(type)}/${enc(r.id)}/${enc(videoId)}?autoplay=1`);
    };

    // As the phone's profile, when this PC has it.
    const take = (r: SendRequest) => {
        const want = r.profile?.email?.toLowerCase();
        const { email: now, profiles: ps } = latest.current;
        const p = want ? ps.list.find((x) => x.email.toLowerCase() === want) : undefined;
        if (p && p.token && (!now || now.toLowerCase() !== want)) {
            ps.switchTo(p);
            waitingProfile.current = { request: r, until: Date.now() + 20000 };
            return;
        }
        play(r);
    };

    useEffect(() => {
        const w = waitingProfile.current;
        if (!w) return;
        if ((email && email.toLowerCase() === w.request.profile?.email?.toLowerCase()) || Date.now() > w.until) {
            waitingProfile.current = null;
            setTimeout(() => play(w.request), 1500);
        }
    }, [email]);

    // The inbox (requests from phones), read for as long as Codio is open.
    useEffect(() => {
        let stop = false;
        const loop = async () => {
            while (!stop) {
                try {
                    const { events } = await call('/api/send/inbox');
                    for (const e of events || []) {
                        if (e.kind === 'play') take(e.request || {});
                        else if (e.kind === 'control') window.dispatchEvent(new CustomEvent('codio-remote', { detail: { action: e.action, value: e.value } }));
                        if (e.kind === 'control' && e.action === 'stop') pendingSeek.current = null;
                    }
                } catch (_e) {
                    await new Promise((r) => setTimeout(r, 5000));
                }
            }
        };
        loop();
        return () => { stop = true; };
    }, []);

    // What the player shows, for the phone's remote; and the phone's spot once the sent video plays.
    useEffect(() => {
        const timer = setInterval(() => {
            const st = (window as any).__codioRemoteState;
            const fresh = st && Date.now() - st.at < 4000 ? st : null;
            call('/api/send/state', 'POST', fresh ?? { state: 'idle' }).catch(() => {});
            const seek = pendingSeek.current;
            if (!seek) return;
            if (Date.now() > seek.until) {
                pendingSeek.current = null;
            } else if (fresh && fresh.state === 'playing' && fresh.duration > 0) {
                if (fresh.videoId === seek.videoId && Math.abs(fresh.time - seek.time) > 30) {
                    window.dispatchEvent(new CustomEvent('codio-remote', { detail: { action: 'seek', value: seek.time } }));
                }
                pendingSeek.current = null;
            }
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    // Sent through the account (the phone wasn't on this Wi-Fi): offered once, within 6 hours.
    useEffect(() => {
        if (!authKey) return;
        let cancelled = false;
        const check = async () => {
            try {
                const settings = await call('/api/send/settings');
                if (!settings.enabled) return;
                const response = await fetch('https://api.strem.io/api/datastoreGet', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ authKey, collection: 'libraryItem', ids: [ACCOUNT_ID], all: false }),
                });
                const data = await response.json();
                const item = (data?.result || []).find((i: any) => i && i._id === ACCOUNT_ID);
                if (!item || !item.name || cancelled) return;
                const r: SendRequest = JSON.parse(item.name);
                if (!r.nonce || !r.id || Math.abs(Date.now() - (r.at || 0)) > FRESH_MS) return;
                if (localStorage.getItem('codio_send_offered') === r.nonce) return;
                localStorage.setItem('codio_send_offered', r.nonce);
                setOffer(r);
            } catch (_e) { /* offline: next time */ }
        };
        check();
        const timer = setInterval(check, 5 * 60 * 1000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [authKey]);

    if (!offer && !note) return null;
    const box: React.CSSProperties = {
        position: 'fixed', right: 24, bottom: 24, zIndex: 1000, background: '#1c1c1e', color: '#fff', borderRadius: 12,
        padding: '16px 18px', boxShadow: '0 8px 30px rgba(0,0,0,.6)', maxWidth: 380, fontSize: 15,
    };
    const button = (primary: boolean): React.CSSProperties => ({
        marginRight: 10, marginTop: 12, padding: '8px 16px', borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 600,
        background: primary ? '#E50914' : 'rgba(255,255,255,.12)', color: '#fff',
    });
    if (offer) {
        return (
            <div style={box}>
                <div style={{ fontWeight: 700 }}>{`Sent from ${offer.from || 'your phone'}`}</div>
                <div style={{ opacity: 0.75, marginTop: 4 }}>{sendLabel(offer)}</div>
                <button style={button(true)} onClick={() => { setOffer(null); take(offer); }}>Play</button>
                <button style={button(false)} onClick={() => setOffer(null)}>Not now</button>
            </div>
        );
    }
    return <div style={box}>{note}</div>;
};

export default SendReceiver;
