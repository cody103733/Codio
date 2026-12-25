# Privacy

Codio has no servers of its own and no account system of its own. It collects no analytics, crash reports or advertising data for its author. Settings, downloads, the music library and the cache stay on the device.

What leaves the device goes straight from the app to the service that a feature needs:

| Service | What it gets | When |
| --- | --- | --- |
| Stremio (`api.strem.io` and Stremio's default addons) | Your Stremio sign-in, library, watch progress and installed addons, plus the usage events that Stremio's own engine sends, as in Stremio's apps | When you sign in, and while you use the app signed in. See Stremio's privacy policy. |
| Addons you add (video and music) | What you search for, the title or song you want to play, and anything you put in the addon's own link | When you browse, search or press Play |
| TMDB (`api.themoviedb.org`) | Your own TMDB API key and the title being looked at | Cast photos, trailers |
| YouTube | The trailer's video id, through the YouTube app or YouTube's embedded player (privacy-enhanced `youtube-nocookie.com` on Windows) | When you press Trailer |
| IntroDB (`api.introdb.app`) | The episode's IMDb id, season and episode | Skip Intro times |
| MusicBrainz, Cover Art Archive | Artist, album and song names and ids | The Music tab |
| Apple (iTunes Search and Apple's public chart feeds), Deezer, Last.fm (with your own key) | Artist and song names, the chart country | Music charts, artist photos, an artist's popular songs, Popular rows |
| LRCLIB (`lrclib.net`) | Song title, artist, album and length | Lyrics |
| Apple's podcast directory (`itunes.apple.com`, `rss.applemarketingtools.com`) | What you search for in Podcasts, the country | Finding shows, Top podcasts |
| Each podcast's own feed and audio host | A normal request for the feed or the episode (many podcast hosts count downloads, like any podcast app) | When you open a show, follow one, or play or download an episode |
| ListenBrainz (Music, no account) | The name or id of a song or artist you play or open | Popular songs, similar songs and similar artists |
| ListenBrainz (only if you connect it) | Your token, the songs you play, and requests for your recommendations | Scrobbling and Daily mix |
| GitHub (`github.com`, `raw.githubusercontent.com`) | A normal download request | Checking for and downloading Codio updates, and the movie and music data for For You, Music's picks and searching by topic or mood (once a week; what you search for, watch, play or rate is never sent) |

Each service handles that data under its own privacy policy. Like any internet request, each one also sees your IP address.

**Sync passcode.** If you turn it on, your TMDB key, music addons, ListenBrainz account, music settings and star ratings are encrypted on the device with your passcode and stored in a hidden entry of your Stremio library, so your other devices can read them. Without the passcode nobody, Stremio included, can open it. Details in [SYNC.md](SYNC.md).

**Send to TV.** While Codio is open on a TV or PC with Send to TV on, it can be found by devices on your home network and answers Codio apps there (what's playing, play this, pause). A phone sends the title, episode, where you'd got to, your profile's name and email, and the phone's name straight to the TV over your Wi-Fi; nothing goes to a server. "Send through your account" saves the same details in a hidden entry of your Stremio library (not encrypted) so your TV can offer it, until something else is sent. Switch it off on the TV or PC in Settings, Send to TV.

**Your stats.** When signed in, the play time and song plays that Codio counts for Your stats are kept in a hidden entry of your Stremio library (not encrypted), so all your devices show the same numbers. They hold title names and ids, song titles and artists, and counts. Nothing else is sent anywhere for stats.

**Error log.** Each app keeps a log of problems on the device (Settings, About, Error log), with links, keys, email addresses and other account details taken out before anything is written (rules in [LOGGING.md](LOGGING.md)). It is sent nowhere unless you share it yourself. On a TV, "Get address" lets a browser on your home network read it for 15 minutes with the code shown.

Removing the app and its data removes what it kept on that device. What a service already received is controlled by that service.
