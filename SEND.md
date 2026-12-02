# Send to TV

A phone (Codio for Android phones or iPhone) sends a movie or episode to Codio on a TV (Android TV, Fire TV, Google TV)
or a Windows PC on the same Wi-Fi, then works as its remote. Nothing goes through a cloud server: the phone talks to the
TV directly. The TV finds its own source with its own Smart auto-play settings (quality, bitrate limit, debrid), using
the addons and TMDB key it already has (shared through the account and the sync passcode).

## Finding TVs

- While Codio is open (or in the background) on a TV or PC and "Send to TV" is on in its Settings, it listens on TCP
  port **47632** and announces itself on the network (mDNS / DNS-SD, Bonjour) as service type `_codio._tcp` with TXT
  records `id` (random, kept), `name` (the device name), `kind` (`tv` or `pc`), `v=1`.
- Phones look for `_codio._tcp` (Android NsdManager, iPhone NetServiceBrowser) and also ask every TV they sent to
  before (the last 6 addresses) directly, which helps on networks that block announcements. A TV's address can also
  be typed in; the TV shows it in Settings, Send to TV.
- Android TV: `ui/SendReceiver.java` (NsdManager). Windows: `desktop/codio-send.js` answers mDNS itself on UDP 5353.

## Requests

Plain HTTP with JSON. Every request needs the header `X-Codio: 1`; a web page can't send it without asking first, and
the receivers never say yes, so only Codio apps get through. Answers are JSON with `ok` (and `error`, a sentence for
the person, when not ok).

| Request | Body / answer |
| --- | --- |
| `GET /codio/info` | `{ app: "codio", v: 1, id, name, kind }` |
| `GET /codio/status` | `{ ok, state: idle/loading/playing, title, episode ("S1 E2"), type, id, videoId, time, duration, paused, hasNext, name }` (seconds) |
| `POST /codio/play` | `{ type, id, videoId, name, poster, episode, episodeTitle, time, from, profile: { email, name } }` |
| `POST /codio/control` | `{ action, value }`: `pause`, `play`, `toggle`, `seek` (value = seconds), `skip` (value = +/- seconds), `next`, `stop` |

## What the TV does with a request

- Comes to the front if Codio is in the background (Android 10+ only when Codio may "display over other apps"; on
  Windows the window is brought forward).
- Profile: if the phone's profile (email) is one of this TV's profiles and not the one in use, the TV switches to it
  first (waits up to 20 s), so progress goes to the right person. A profile the TV doesn't have: it plays as the TV's.
- Loads the title's details (for the episode list and Next episode), then plays like Play does (Smart auto-play).
- `time` is where the phone had got to (its saved spot or its download's spot; 0 = let the TV resume from the
  account). Once the video plays, the TV jumps there unless it already started within 30 s of it.
- A short note shows on the TV: "From Cody's iPhone: Breaking Bad · S1 E2".

## Not on the same Wi-Fi

"Send through your account" saves the request (plus `at`, ms since 1970, and a random `nonce`) in the hidden library
entry `codio:sendto` (type `other`, removed + temp, like `codio:vault`). When Codio opens on a TV or PC with the same
account (or every 5 minutes on Windows, at most once a minute on the TV), it offers it once: "Sent from …" with Play and
Not now. It is offered only within 6 hours, and each device remembers the last nonce it offered.

## The phone's side

- Android phone: "📺 TV" next to Library/Sources on a title's page (sends what Play would start), and a long press on an
  episode (Play / Send to TV / Choose a source). Code: `ui/SendTv.java`, `ui/PhoneSendSheet.java`.
- iPhone: "Send to TV" icon under the description, and "Send to TV" in an episode's menu (long press). Code:
  `Store/SendToTV.swift`, `UI/SendToTVSheet.swift`. Needs the Local Network permission (asked the first time).
- The list shows each TV with what it's playing; "Remote" opens the remote for a TV that's already playing.
- Remote: title and episode, a seek bar, back 10 s, play/pause, forward 30 s, Next episode (when there is one), Stop.
  It asks the TV for its status every second.
