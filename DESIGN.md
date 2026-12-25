# Codio design

One look and one vocabulary for Codio on Android TV, Android phones, iPhone and Windows. When a screen needs a colour or a
label, take it from here; when something new is needed, add it here and to all three theme files.

## Where the theme lives

| Platform | File |
| --- | --- |
| Android TV and phone | `android/src/com/codio/tv/ui/Theme.java` |
| iPhone | `ios/Codio/UI/Components.swift` (`Theme`) |
| Windows | `windows/src/routes/Codio/Codio.less` (the variables at the top) |

## Colours

| Name | Value | Used for |
| --- | --- | --- |
| red | `#E50914` | The brand colour: selected chips, progress, the line under the current tab |
| red-soft | `#FF5A5F` | Error text on dark backgrounds |
| logo gradient | `#FF4B2B` to `#C3001D` | The C of the wordmark only |
| black | `#000000` | Behind video and artwork |
| bg | `#0B0B0B` | Flat pages on TV and Windows (Search, Library, Settings), and the phones' tab bar. Phone pages are black |
| card | `#161616` | Rows, cards, poster placeholders |
| raised | `#262626` | Chips that aren't chosen, buttons and fields that sit on a card or page |
| line | `#333333` | Dividers, empty progress tracks |
| text | `#FFFFFF` | Titles and anything focused-on-dark |
| body | `#D6D6D6` | Paragraphs and help text |
| dim | `#B3B3B3` | Secondary labels, values, inactive tabs |
| faint | `#8C8C8C` | Hints and placeholders |
| focus | `#FFFFFF` | The focused or hovered row or button (text on it is on-focus `#111111`, secondary `#444444`) |

Profile colours, in order: `#E60A14`, `#2178F2`, `#FABA1A`, `#29AD61`, `#8C4DD9`, `#F27326`.

## Type and shape

- The iPhone app is the standard look. The other apps copy it, adapted to a remote (TV) or a mouse (Windows).
- Font: the system font (San Francisco on iPhone, Roboto on Android, Segoe UI on Windows).
- Focus is shown by turning the row or button white with dark text, never by an outline alone.
- Corners: 8 to 10 on rows, keys and buttons, fully round on chips and avatars.
- Chips and pills: red with white text when chosen, a thin white outline (50%) with no fill otherwise. Search and Library
  filters on phones are a segmented control with the chosen part red.
- The current page in the tab bar or top bar is red; the others are grey `#8E8E93`.
- Settings are an inset grouped list: small grey (`#8D8D93`) upper-case section headings, rows `#1C1C1E` joined into one
  rounded card per section with thin `#38383A` lines between them, the name in white on the left and what it's set to in
  red on the right.

## The wordmark

The red C with the play button **is** the C of "codio": the mark is followed by "odio". It is never shown as an icon next to
the full word.

## Words

| Say | Not |
| --- | --- |
| Shows | Series, TV shows |
| Library, "+ Library", "✓ In Library", "Added to Library" | My List, Watchlist |
| Sources | Streams, links |
| Smart auto-play | Autoplay |
| Skip Intro, Skip Recap, Skip Credits | |
| Up Next, "Up Next in 8", Play now, Watch credits | Next Episode button, Coming up |
| New episode (the red mark on a poster) | New, Unwatched |
| Who's watching | Switch user |

Top bar on TV and Windows: the places you browse are words (Home, For You, Movies, Shows, Music, Library); Search (a
magnifier) and Settings (two sliders) are icons on the right, next to the avatar. Addons opens from Settings, which stays
lit. The numbers each page passes for "current" (`NavBar`) are fixed, whatever the order drawn. Phones: Home, Search,
Music, Library, Settings along the bottom; For You, Shows and Movies are pills on Home.

Title pages, same order everywhere: Play, Library, Rate, Trailer, Send to TV (phones), Sources; the download button sits under
Play on phones and before Sources on Windows. The list itself is titled "Choose a source". The title's logo stands for
its name; the name is written out only when there is no logo.

Music: songs, albums and artists come from MusicBrainz; the audio comes from "music addons" (Eclipse Music's addon protocol, see `music/`), kept on the device and added by pasting a link. Words: Music, Songs, Albums, Artists, Recently played, Play next, Add to queue, Up next (the queue), Music addons, "No source available". Hearts and "Not interested" on songs, albums and artists shape the rows (Daily mix, Because you played, Similar to your favorites); it stays on the device. On the Android phone the Java for all of this is in `android/src/com/codio/tv/music/` (shared with TV) and the screens are `PhoneMusic`, `PhoneAlbum`, `PhoneArtist`, `PhoneMusicAddons`, `PhoneNowPlaying` and the `MiniBar` above the tab bar; playback runs in a foreground service so it continues with the screen off. On Android TV the screens are `MusicScreen` (home rows), `MusicSearchScreen`, `MusicAlbumScreen`, `MusicArtistScreen`, `MusicNowScreen` (what is playing, with the queue) and `MusicSettingsScreen` (addons, ListenBrainz account, your taste), built on `MusicPage`, `MusicStrip` and `TvMusicKit`; OK plays or opens, holding OK shows the options (Play next, Add to queue, Heart, Not interested), Play/Pause, Fast forward and Rewind work on every Music screen, and a bar along the bottom shows what is playing. Music pauses when a video starts.

### Music sections

The Music page has four parts, picked at the top (phones: a segmented control under the search field; TV and Windows:
chips). Each asks for its rows only when it is opened. Every row lives in one part:

1. **For you**: Daily mix, Recently played, Artists for you, More from (your top artist), New from artists you like,
   Albums for you, up to four rows of albums named after what you like ("Hard bop · Cool jazz"), Something different (see
   "Music by mood"). While the music data isn't there yet, or knows nothing you play: Because you played (your top artist
   and your second) and Similar to your favorites stand in for the picked rows.
2. **Browse**: New releases, Popular right now, Popular artists, Top 100, the genre charts in the order picked in Music
   settings, then the rows your music addons offer.
3. **Your music**: Downloaded (phones), Liked songs, Liked albums, Liked artists.
4. **Podcasts**: see "Podcasts".

The part you were on is kept while the app runs. The first time, Music opens on For you when there is something to show
there (plays, hearts, a ListenBrainz account), else on Browse. While you type in the search field, the choice becomes
Music / Podcasts. Addons, charts, the account and your taste are in "Music settings" (a sliders icon on phones).

### Music by mood

"Rainy day jazz" finds artists and albums that sound like that, and For you picks new ones from everything you play and
heart. The rules are in the shared core (`core/src/tunes.rs`: `musicMood`, `musicForYou`). It all happens on the device
with the music data (`tunes/README.md`) and the movies' search model: nothing typed or played leaves it.

- Artists and albums, not songs: there are too many songs, and most have no description anywhere.
- What counts as a mood: genres, moods and occasions the music data has a tag for ("jazz", "rainy day", "workout"), also
  in other words ("gym", "raining"), countries and decades (both a must), and mixes of them. With "music", "songs",
  "artists", "albums" or "best", or next to a word Codio knows, anything else works too: the small model finds the tags
  that mean about the same.
- "Music like Norah Jones" lists the artists and albums nearest to that artist or album.
- Any other words are a name and are searched as before; what is called exactly that comes first, the mood after it.
- Shown as two rows, "Artists for “rainy day jazz”" and "Albums for “rainy day jazz”", 30 each, at most two albums by one
  artist. "Artists" or "albums" in the words shows only that row.
- Picks: plays (a few count much, hundreds not much more; fading over months), hearts on artists, albums and songs all
  count together, "Not interested" pushes away. Only artists you don't play yet, in proportion to how much of your
  listening each taste is, a little different every day. No row says which artist it is because of.
- Code: Windows `music/mood.ts`, Android `music/Picks.java`, iPhone `Music/MusicPicks.swift`.

### What plays after a song

- **A song you pick** from search results, a chart, Recently played, an addon's row or Your stats plays, then songs like
  it, without end: songs people play in the same sittings (ListenBrainz similar recordings), songs by similar artists and
  now and then another by the same artist. Never the rest of the search results.
- **An artist** (Play, Shuffle or one of the popular songs): up to 50 of their most played songs, not just the 10 shown,
  then similar music without end. Play goes in order of popularity; a song you pick plays first and the rest is mixed.
- **Lists** play as they are and stop at the end: albums, Daily mix, Liked songs, downloads, Play / Shuffle / Play all on
  a chart, podcasts.
- No song twice, nothing marked Not interested, at most two songs per artist in each batch of about 20. More are found
  when 5 or fewer are left (not with Repeat all). "Add to queue" goes before the songs Codio added. With nothing similar
  to be found (offline), the list the song was picked from plays on. After 8 songs in a row that won't play, no more are
  added. While waiting: "Finding similar songs…".
- Sources need no account: similar songs, similar artists and the name lookup come from ListenBrainz Labs. An artist's
  most played songs come from ListenBrainz, which since 2026 answers 401 for artists it hasn't got at hand, and then from
  Deezer (by exact name). The first four similar songs come at once, the rest a little later.
- Code: `music/station.ts` + `player.ts` (Windows), `music/Station.java` + `MusicPlayer.java` (Android),
  `Music/Station.swift` + `MusicPlayer.swift` (iPhone); the three stations follow the same rules.

Songs that are still being prepared: when a music addon answers a song with "not ready yet" (503, 202 or 425, or a `status` like "downloading"; this is what a TorBox-backed addon sends while TorBox caches the song), Codio shows the addon's notice or "Preparing song on <addon>…" where "Finding a source…" was, waits as long as the addon asks (2 to 30 s, Retry-After) and asks again, for up to 3 minutes. A real answer (404, an error notice, a reply with no link) shows "No source available" at once; an addon that can't be reached gets two more tries. Skipping the song stops the wait. Code: `streamFor`/`isPreparing` in `windows/.../music/addons.ts`, `Addons.streamFor` in `android/.../music/Addons.java`, `MusicAddonClient.stream` in `ios/Codio/Music/MusicAddons.swift`.

Search filter: Both, Movies, Shows. Empty search shows "Recent searches" with "Clear recent searches" as the last row.

### Searching by topic

"Christmas movies" finds Christmas films, whatever their names are. The rules are in the shared core
(`core/src/topic.rs`, `topicSearch`). It all happens on the device with the movie data (`titles/README.md`): no key, no
website, nothing typed leaves it.

- What counts as a topic: a subject, mood or genre the movie data has a tag for ("christmas", "heist", "cozy"), also in
  other words ("xmas", "make you cry"), decades and years ("80s action", "movies from 1999"), countries ("korean
  shows"), studios ("pixar"), "new", and mixes of them. With "movies", "shows", "best" or two or more words, anything
  else works too: the small model finds the tags that mean about the same.
- Anything else is a title, searched as before. What is or starts like a title's name stays a title.
- Where the titles by topic go: first when the words ask for a list ("christmas movies") or are a plain subject, after a
  title named exactly that. When a well-known title has that very name ("alien"), or the words are only guessed at, the
  titles found by name come first.
- "Movies" or "shows" in the words picks the kind; the Both / Movies / Shows filter still counts. Years and countries
  are a must; subjects add up, and every one of them has to fit.
- Up to 60 titles, then the ones found by name. No spelling fix when there are titles by topic.
- The files (about 45 MB) come from GitHub after the first start and are looked at again once a week, on phones only on
  Wi-Fi. Until then Search finds names only.

## Settings

Sections, in order, with the same labels and help text everywhere a setting exists. What is in Settings (and the tabs,
Home pills, Search and Library filters, title page buttons and Music sections) is decided once in the shared core,
`core/menus/settings.json` and `core/menus/pages.json`: change wording, order or values there, and every app draws it in
its own style. Per-app differences are `field@platform` overrides and `only` lists.

Settings are kept short:
- A rarely changed setting is an "extra": it waits behind a grey "More options" row at the end of its section ("Fewer
  options" once open). Extras: If that quality isn't available, Prefer instant sources, Source list, Wait for slow addons,
  Skip a source that won't start, Skip Intro button, Up Next, Still watching?, Skip forward and back, Who's watching? and
  Mini player on phones, Start-up buffer, Hardware decoding, Pause when minimized, and the subtitles' size, colour and
  background. Skip sources above is never one.
- A setting that does nothing while another is off isn't shown then (the quality ones without Smart auto-play, Ambient
  screen after without the Ambient screen).
- Help is on the right on TV and Windows. On phones a row is its name and value only; tapping it opens the choices with
  the help beside them.

0. **You**: Your stats, Addons; on phones also Account, Sync passcode and Cast photos, each a row that opens its own page
1. **Playback**: Smart auto-play, Switch sources while watching (More options), Preferred quality, If that quality isn't available, Skip sources above, Prefer instant
   sources, Source list (TV, Windows), Next episode, Skip Intro button, Skip automatically, Up Next, Still watching?, New episode alerts,
   Who's watching? and Mini player (phones), Skip forward and back (TV)
2. **Picture & sound**: what the device's player offers (Dolby Vision, Start-up buffer, Audio format, Audio sync on TV;
   Hardware decoding, Surround sound on Windows; Ambient screen and Ambient screen after on TV and Windows)
3. **Downloads** (phones)
4. **Languages & subtitles**: Audio language, Subtitles, Subtitle language (TV, phones), Subtitle size, Subtitle colour
   (White, Yellow, Cyan, Green), Subtitle background (None, Shaded box, Black box). All of these belong to the profile:
   language, size, colour and background live in the profile's synced settings (`subtitlesLanguage`, `subtitlesSize`,
   `subtitlesTextColor`, `subtitlesBackgroundColor`, Stremio `#RRGGBBAA` colours); the TV and phones keep Subtitles
   (Off / Automatic) on the device for each profile. The players apply them to every video.
5. **Account** (TV, Windows): sign in or out, Who's watching, Cast photos (TMDB key), Sync passcode (rules in `SYNC.md`)
6. **About**: Updates, Error log (share it; rules in `LOGGING.md`), Legal, and the version as "Codio 1.2.3 for Android TV / Android / iPhone / Windows"

Choices read as plain values ("On", "Off", "Plays automatically", "4 seconds (balanced)"). The canonical wording is in
`android/src/com/codio/tv/ui/Setting.java`.

## Phones

Codio for iPhone and Codio for Android are the same screens, drawn to the same numbers (points on one are dp on the other).
`ios/Codio/UI` is the reference; `android/src/com/codio/tv/ui/Phone*.java` follows it. A change to one is made to both.

- **Tab bar**: Home, Search, Music, Library, Settings on black, filled icons over a 10 label; red when chosen, `#8E8E93`
  otherwise.
- **Home**: the featured poster blurred behind the top of the page. The wordmark and the avatar (32), the outlined pills
  "Shows" and "Movies", then a rounded featured card (2:3, corner 10) with the logo, "TOP 10 · #1 in Movies Today", the
  genres joined with " • ", Play (white) and "+ Library". Below: Continue Watching (110 by 160 cards with a play circle,
  progress and an ⓘ / S1:E2 bar), "Top 10 Movies Today" with big outlined numbers, then a row per catalog (posters 112 by
  168).
- **Search, Library, Settings**: a large title (34 bold) with the avatar (28) above it on the right.
- **Search**: the field ("Movies, shows or a topic"), Both / Movies / Shows, then "Recent searches" and popular titles, or the
  results (cells at least 104 wide, 8 apart).
- **Library**: All / Movies / Shows / Downloads, then the grid. (Windows sorts it with one button on the right that opens
  the choices.)
- **Movies / Shows** (from Home): outlined menu pills (catalog, genre) with a ⌄, then the grid.
- **Title page**: the picture with the logo on it, one grey info line (year, length, rating, genres), Play, Download, the
  description, then small drawn icons with their names: Library, Trailer, Send to TV, Sources. Share is in the iPhone's
  top corner.
- **Settings**: the grouped list above, red values and buttons, and the version at the bottom.

## Up Next

Near the end of an episode a card (bottom right) shows the next one: its picture, "Up Next in 8", "S1 E5 · Title", and the
buttons Play now and Watch credits (on TV: OK plays, Back keeps watching). The rules, the same in every app
(`android/src/com/codio/tv/ui/UpNext.java` is the reference):

- Credits timed by IntroDB: the card comes up as the credits start and counts down 10 seconds, then the next episode plays.
- Credits not timed: the card comes up as long before the end as the Up Next setting says (35 seconds unless changed) and
  counts down to the end.
- "Next episode" set to Off: the card still offers the next episode, but nothing starts by itself.
- "Skip automatically" with credits: the next episode starts as the credits begin, so there is no card to wait for.
- "Skip automatically" leaves alone the part a play resumes in (Resume in the credits stays there, Resume in the intro plays it) and skips nothing in the first 3 seconds of a play, while the resume point lands.
- Seeks made in Codio's own player controls are reported to the core (shim `__codioNativeSeek`), so a rewind is what Resume uses next time.
- The countdown follows the video's position: it stops while paused and goes away after seeking back.
- With auto-play on, the next episode starts the way a Play press does (Codio's loading screen, sources ranked by your
  settings), never with the addon's first source for it taken unchecked.
- Auto-play never starts a file that names another episode or season (S02E04 when S02E05 is wanted, a season 3 pack for
  season 2), and tries files that seem to be another show (right episode, no word of the show's name) only after all
  others. The rules are in `web/src/common/AutoPlay/episode.ts` (the Android/iPhone shim has the same, `__codioSourceFit`).

- The next episode is only one that is out: the last one that has aired ends on the title's page, and Play there goes on to
  the next once it is out (the core's `nextVideo` and `playTarget`). A season never runs on into the specials.

## Sound and subtitles in the player

- Subtitles are off until the viewer turns them on, in every app, also when the file marks some as default or forced.
  Settings can turn them on for everything: Subtitles > Automatic (TV, phones) or a language under Subtitles
  (Windows). Turned off for a show, they stay off there. On the Fire TV subtitles have made the video stutter.
- The subtitle menu lists the video's own subtitles, then those of the subtitle addons ("English · OpenSubtitles"), the
  viewer's languages first. On phones the addons' list opens from "Subtitles from your addons". The addons are asked when
  the list opens, and a file goes to the player only once it is picked: every added file makes starting and seeking slower.
- What the viewer picks (a sound track, subtitles, or subtitles off) is kept for that show or movie and found again by
  language in the next episode, whichever source plays: the file's own track first, then an addon's subtitles. Nothing is
  kept for a title until something is picked in the menu (core/src/tracks.rs; Windows: useTracks.ts).

## Switching sources while watching

- Switch sources while watching (on by default, under Smart auto-play) looks for a source that fits the settings better:
  first after 20 seconds, then after 5, 10 and 15 minutes. Nothing changes in the last 5 minutes of a video.
- The new source has to answer before the old one is let go. It goes on at the same spot with the same sound and
  subtitles, and a short message says why.
- A source the viewer picked from the Sources list is never swapped.
- A picture that stands still for 30 seconds, or a source the player gives up on, moves to the next source. Repeated
  waits for the internet move to a lighter file, and the lower limit is kept for the next hour.

## Addons that don't answer

The rules are the shared core's (`core/src/health.rs`), the same on every app.

- An addon gets 5 seconds. When it leaves a request unanswered that long while other servers do answer, a short notice says
  "<name> isn't answering. Codio won't wait for it until it's back.", at most once in 12 hours per addon.
- From then on nothing waits for it: Play, the Sources list, Home, Search, title pages and the subtitle list go on with the
  others. Its sources still join the list when they do come. Only when no other addon could help, or in Discover on one of
  its own lists, it is asked and waited for as usual.
- It is asked again in the background after 1, 5, 15 and then every 30 minutes, at the next moment Codio needs addons (Home
  opening, a title opening). An answer puts it back without a word.
- Settings > Addons shows the state in red under its name, with the next check. Opening the page asks it at once.

## Still watching?

Off unless turned on (Settings > Playback > Still watching?: Off, after 2, 3 or 5 episodes). When on, episodes that start
by themselves (the Up Next countdown, the end of an episode, credits skipped automatically) are counted; any key press,
click or touch sets the count back to 0. When the count is reached, the next episode doesn't start: the player stops (or
pauses, on Windows) and asks "Are you still watching <show>?" with Continue watching and I'm done for now. The rule is
in the shared core (`core/src/still.rs`).

## Sleep timer

Chosen in the video player (TV: a "Sleep timer" button after Cast; phones: a moon or "Sleep timer" at the top; Windows: a
moon in the control bar) and next to the music player (TV: a chip after Lyrics; iPhone: a moon by the song's name;
Android phone: "Sleep timer" above Up next; Windows: "☾ Sleep" in the music bar). Choices: Off, 15, 30, 45, 60 or 90
minutes, and End of this episode (movie, song). There is one timer for the whole app, kept until it runs out or is set
Off; it isn't saved when the app closes. When the minutes run out, the video stops and goes back to its page and music
pauses. "End of this episode" lets the episode finish and nothing starts after it (the Up Next card shows without a
countdown); it ends when the video player closes. The button shows what's set: "Sleep · 23 min", "Sleep · end of
episode", red while on. Choices, labels and when to stop are in the shared core (`core/src/sleep.rs`).

## Send to TV

Phones (Android and iPhone) send a movie or episode to Codio on a TV or PC on the same Wi-Fi and become its remote.
Full rules and the protocol in [SEND.md](SEND.md). Wording: "Send to TV" everywhere (button, menus, TV Settings row);
Windows Settings says "Send to this PC". The phone's list says "Looking for TVs…", then each TV by its device name
with "Codio is open" or "Playing <title>". The remote: title, episode, seek bar, ⟲10, play/pause, 30⟳, Next episode,
Stop. The TV shows "From <phone>: <title · S1 E2>". Setting: TV/PC Settings, "Send to TV" On (default) / Off, with the
TV's address shown next to it.

## New episode alerts

A show you're watching (watched in the last six months, or in the Library) gets a red "New episode" mark on its poster and
moves to the front of Continue Watching when an episode came out after you last watched it. The mark goes when you open the
show or watch something of it, and after 30 days. Phones also send a notification, checked a few times a day; tapping it
opens the show. The episode dates come from the catalog addons (Cinemeta's "last videos" list).

## Calendar

Library > Calendar shows when the next episodes and movies of what you follow come out. Phones: a "Calendar" row under the
Library's filter ("Next: Show S2 E5 · Friday") opens the page. TV and Windows: a "Calendar" chip after the Library's
filters, with the same "Next: …" line beside it. The rules, the same in every app
(`android/src/com/codio/tv/ui/ReleaseCalendar.java` is the reference):

- What it follows: movies and shows in the Library, plus shows watched in the last six months (Windows: shows in Continue
  Watching), at most 60, the most recently watched or added first.
- Dates come from each title's page at the first addon that has it (Cinemeta lists every episode, also those still to
  come; a movie's `released`). No new online service and no key.
- From a week ago to a year ahead. Specials (season 0) are left out. A date with a time is shown on the local day it
  airs; a bare date stays as it is.
- Several episodes of one show on the same day are one row: "S2 E1–E8 · 8 episodes". Otherwise "S2 E5 · Title", or
  "Movie".
- Days: Today, Tomorrow, the weekday for the rest of this week, then "Sat 13 Dec" (with the year when it isn't this
  year). After the days ahead comes "Out this past week", newest first, with the day on the right.
- Opening a row opens the title's page. Read again when what's followed changes, or after six hours.
- Code: `ReleaseCalendar.java` + `PhoneCalendar.java` (phone) + `CalendarScreen.java` (TV, opened from `LibraryScreen`);
  iPhone `Store/ReleaseCalendar.swift` + `UI/CalendarView.swift`; Windows `windows/src/routes/Codio/Calendar.tsx`
  (shown inside `Library.tsx`).

## For You

Picks made for each profile from everything it watched and rated, all together, worked out on the device. Nothing about
the viewer leaves it. TV and Windows: a "For You" section in the top bar after Home. Phones: a "For You" pill before
Shows and Movies at the top of Home. The page is Home's layout: the first pick big, then rows. No pick says why it is
there: many titles lead to each one, never a single "because you watched". The rules are in the shared core
(`core/src/foryou.rs`, calls `forYouSeeds`, `forYou`, `moreLikeThis`); the apps hand it the library and the ratings and
keep the day's rows.

- What titles are like comes from the movie data file: a vector per title, made ahead of time from its description. Near
  vectors, alike titles. Until the file is on the device, the page says the picks aren't ready.
- Your taste: up to 40 titles with weights. Stars count most: 5 = 2.2, 4 = 1.0, 3 = 0.35, 2.5 = 0, and below that more
  negative down to -1.6 at half a star, which pushes similar titles away. Unrated: finished 0.6 (up to 0.4 more for 10
  hours of watching, 0.3 for a movie seen again), started 0.25, given up on 0.05, only in the Library 0.2. Older
  watching counts less, never under half.
- Your titles are grouped by likeness. A candidate's score is how near it is to your six nearest titles, to all of your
  taste at once, and away from what you disliked (0.7), and how well known it is (0.3), with a small daily shake.
- Rows: "Top picks for you" (20: every group gets its share, and two are well-known titles a bit outside your usual), a
  row per bigger group named after its genres, "Something different", "More you might like". Each title once; titles you
  watched, saved or rated are left out.
- Kept per profile for the day; made again on a new day or when something new was watched or rated. "New picks" (phones,
  Windows) mixes them again.

**More like this**: a row at the bottom of every title's page, under the episodes on a show. The nearest titles to that
one, leaning a little towards your taste. No row when the data file doesn't know the title.
- What a title is about decides, and then who it's for: genres in common and movie or show count too, so a horror fan gets
  no cartoons about ghosts. Most of what only says where a title is from is left out, or one Korean thriller would bring a
  page of Korean romances. Well-known titles win from unknown ones that are about as close.
- "Something different" is well-known titles just outside your usual. Sexploitation is never suggested, only found by name.
- Trying picks on the real file: `cargo run --release --example picks -- titles.bin "Heat=5" "Cats=1"` (in `core/`).

## Ratings

Half to five stars, in half steps, on every app. The rules are in the shared core (`core/src/rating.rs`): what each
number is called, how the control moves, when to ask, how two devices' lists are joined. Kept per profile, and synced
with the sync passcode. The control always opens at 2.5, or at the title's rating, and is as big as the device allows:

- TV: a page of its own. Left and right move half a star, OK saves, Down reaches Remove rating / Not now.
- Phones: tap the stars or slide a finger over them (each half star ticks), or use − and +, then Save.
- Windows: the stars follow the pointer and a click saves; left, right and Enter do the same.

Opened by Rate on a title's page. "How was it?" opens by itself once per title, after 88 % of a movie or of a show's last
episode.

## Trailers

A Trailer button sits on every movie and show page that has one (TV and Windows: after Library; phones: next to Library
and Sources). The trailer is a YouTube video, chosen the same way in every app:

- With a TMDB key: TMDB's videos for the title (English or no language), YouTube only, a Trailer before a Teaser, an
  official one before others, otherwise TMDB's order.
- Without a key, or when TMDB has none: the trailer the catalog addon gave (`trailerStreams` / `trailers`, Cinemeta has one
  for most titles). No trailer found: no button. The picking is in the shared core (`core/src/trailer.rs`).
- Playing it: Android TV opens the YouTube TV app (Google TV's, then Fire TV's); Android phones open the YouTube app or the
  browser; iPhone opens the YouTube app, else an in-app web page. When no app can open it, Android plays YouTube's own player
  full screen inside Codio (OK pauses, Back closes). Windows always plays YouTube's player over the page (Back or Esc closes).

## Ambient screen

When Codio sits untouched (Android TV and Windows), a slideshow takes over instead of a still page or a dark screen:

- Pictures: the wide backdrop of titles in Continue Watching and the Library (Metahub's picture for IMDb ids, as these
  have none of their own), shuffled; topped up from the first Home row when there are fewer than 6. Each stays 12 seconds
  and cross-fades over 1.5 seconds. The title's logo (or its name) and year sit bottom left, the time top right; both
  shift a little with each picture so nothing stays in one place on the panel.
- Starts after Ambient screen after (1, 2, 5, 10, 15 or 30 minutes; TV 2, Windows 5 by default) with nothing pressed.
  Never over a video, the source search, a keyboard, Now Playing, a trailer or a dialog.
- Any button (Windows: any key, click or mouse move) brings back the screen underneath, and that press does nothing else.
- After an hour it turns black and, on the TV, lets the TV's own screen saver and sleep take over again.
- Light by design: two pictures in memory, frames only while a picture fades and once a minute for the clock.

## Voice search (Android TV)

- A round mic key sits at the end of the Search line, one step up from the keyboard. Press OK to speak.
- The remote's search/mic button opens Search and starts listening, when the TV passes that button to Codio (not over the video).
- The TV's own "Speak now" prompt is used when it has one (Google TV). Otherwise Codio shows its own Listening card and asks once for the microphone.
- A TV with no speech recognizer (most Fire TVs) shows no mic key; the remote button says "Voice search isn't available on this TV".
- What was heard becomes the search, and the focus moves to the first result.
- "Search for ... in Codio" from the TV's assistant opens Search with that text.

## Lyrics

Music shows the words of the song that is playing, from LRCLIB (lrclib.net: free, no key, no account).

- Lookup: `/api/get` with artist, title, album and length (seconds) first; if that finds nothing, `/api/search` with
  artist and title, keeping only an answer that is the same recording (same rules as matching a song to an addon:
  title and artist agree, length within 3 s). Timed lyrics win over plain ones.
- Timed (LRC) lyrics follow the song: the line being sung is white, sung lines darker grey, coming lines grey; the line
  counts as current 0.25 s early. The page keeps it a third of the way down unless you scrolled by hand in the last 4 s.
  Tap or click a line to jump there. Plain lyrics show as text with "These lyrics aren't timed to the song."
- Where: phones have a Lyrics card on Now Playing (the line now and the next one), tap for the full page; TV has a
  "Lyrics: On/Off" button on Now Playing that puts the words where the queue is; Windows has a Lyrics button in the mini
  player that opens a panel above it.
- Always credit "Lyrics from LRCLIB". Answers are cached a month; a downloaded song keeps its lyrics next to it.
- Code: `android/.../music/Lyrics.java`, `ios/Codio/Music/Lyrics.swift`, `windows/.../music/lyrics.ts` (+ `LyricsPanel.tsx`,
  desktop proxy `/api/music/lrclib`).

## Music downloads

The phone apps can keep songs to play offline (Android phone and iPhone; not TV or Windows).

- Download a song from its ⋯ menu, or a whole album with the album page's Download button. One song downloads at a time:
  the audio (found the same way playing finds it, so it needs a music addon), the cover and the lyrics.
- Downloads follow the same "Download over" setting as videos (Wi-Fi only by default: they wait for Wi-Fi).
- A downloaded song always plays from the file, wherever it was opened from (a song matching by key, or the same
  recording). The source line says "Downloaded".
- Your music starts with a "Downloaded" row when there are any; See all opens the list (Play, Shuffle, what is on the way,
  remove, Remove all). Song rows show a small ↓ mark: red when ready, grey while it downloads.
- Code: `android/.../music/MusicDownloads.java` (files/music-downloads.json, app Music folder) + `ui/PhoneMusicDownloads.java`;
  `ios/Codio/Music/MusicDownloads.swift` (Application Support/MusicDownloads, file names stored, not paths) + `MusicExtras.swift`.

## Podcasts

Podcasts live inside Music, on all four apps. They are free: nothing goes through addons, debrid or torrents.

- Way in: the "Podcasts" part of the Music page (see "Music sections"). Music's search field looks for shows while you are
  there; on the TV it is the "Search podcasts" button.
- Finding shows: Apple's free podcast directory (iTunes Search API, no key). "Top podcasts" is Apple's podcast chart for
  the device's country (`rss.applemarketingtools.com`, falling back to the older iTunes chart, then the US), looked up in
  one `itunes.apple.com/lookup?id=a,b,c` call for the feed links.
- Episodes: read straight from the show's public RSS feed (enclosure link, guid, pubDate, itunes:duration, itunes:image,
  notes), newest 300, newest first. Kept an hour; the last copy is used offline.
- An episode is a music track: id `podcast:` + FNV-1a 64 (hex) of its guid (or the audio link when there is none), the same
  on every app; artist = the show; album = "Nov 28 · 42 min"; streamURL = the audio link. So the music player, mini player,
  queue and phone downloads take it as it is.
- The rows: Continue listening (started, not finished), New episodes (followed shows, last 60 days, up to 3 a
  show), Your shows, Top podcasts; searching shows shows. A show's page: Follow / Following, Play latest, what it is
  about (tap for all), Episodes (50, then Show more).
- Tapping an episode plays it on its own (tapping the playing one pauses). Its menu: Mark as played / not played, Play
  next, Add to queue, Download (phones), Episode notes, Go to show.
- Progress: saved every 10 seconds and on pause; an episode starts again 3 seconds before where you stopped. Within 45
  seconds (or 5%) of the end counts as Played, and so does reaching the end. Rows show "12 min left" or "Played" and a
  thin red bar.
- Podcasts don't count as music: no hearts, no taste, no Recently played, no Your stats, no lyrics lookup, never sent to
  ListenBrainz. Now Playing swaps Shuffle and Repeat for back 15 s and ahead 30 s on iPhone and Windows.
- Followed shows and progress stay on the device (Android prefs `podcast_follows` / `podcast_progress`, iOS
  `podcast_follows_v1` / `podcast_progress_v1`, Windows localStorage `codioPodcastFollows` / `codioPodcastProgress`).
- Rules shared by all four apps (directory links, reading Apple's answers and the feeds in any text encoding, ids, labels,
  New episodes, progress): Codio's core, `core/src/podcast.rs` (`podcast*` functions). The apps fetch (feeds: at most
  16 MB) and keep what they found.
- Code: Android `music/Podcasts.java`, `ui/PhonePodcasts.java`, `ui/PodcastRows.java`, `ui/PodcastSearchScreen.java`, `ui/PodcastShowScreen.java`
  (+ TvMusicKit, MusicPlayer, MusicDownloads); iOS `Music/Podcasts.swift`, `Music/PodcastViews.swift`; Windows
  `desktop/codio-music.js` (`/api/music/podcasts/directory|feed`, fetches and keeps copies) + `music/podcastData.ts`,
  `music/Podcasts.tsx`.

## Your stats

A recap page for the profile: "Your 2026" and "All time" (a segmented control at the top). It is opened from Settings,
the first section ("You": "Your stats", with the hours this year as its value).

- **Codio counts it itself** (since TV 1.15, Phone 1.9, iPhone 0.16, Windows 1.18). Watching: the player's clock, on
  every device, for the title playing; only forward steps of up to 3 s count, so paused time, seeking, skipping and
  source switches add nothing. Listening: a song counts once when it starts playing (any source, downloads too, also
  when Android moves it from its own player to VLC), its length adds to the minutes.
- **Shared through the account**: each device keeps its own counts per profile and puts them in the profile's Stremio
  account as the hidden library entry `codio:stats` (type other, removed, temp; JSON in `name`):
  `{"v":1,"devices":{"<deviceId>":{"kind","at","since","watch":{"<year>":{"<id>":[ms,type,name,poster]}},
  "listen":{"<year>":{"s":seconds,"p":plays,"songs":{"<artist|title>":[count,track]},"artists":{"<artist>":[count,name]}}}}}}`.
  A device only ever replaces its own slot (read, replace, write), at most every 10 minutes, and when the stats page
  opens. It keeps its top 400 titles, 150 songs and 100 artists a year in the account. The page adds up every slot.
- **Before Codio**: All time also shows "+ N h before Codio" under Hours watched: the Stremio library's own running
  totals (`overallTimeWatched`) beyond what Codio counted. That number is not exact (it also grows with rewatches and
  scrubbing), so it is never mixed into the counts or the top lists.
- **The page**, in order: four tiles (Hours watched, Titles watched with "N movies · N shows" under it, Minutes listened,
  Songs played), then Top shows and Top movies (5 each, poster, name, hours), then Top songs (5: cover, title, artist,
  plays) and Top artists (5, plays). A section with nothing in it says so in one grey line. The note at the bottom says
  since when Codio has counted. Tapping a show or movie opens it; a song plays it.
- Code: `android/.../ui/Stats.java` (shared rules, sync) + `PhoneStats.java` + TV `StatsScreen.java`, ticks from
  `TvView`/`PhoneUi.playerEvent`; `ios/Codio/Store/Stats.swift` + `UI/StatsView.swift`, ticks from `Engine.playerSignal`;
  `windows/.../Codio/stats.ts` + `StatsPage.tsx`, ticks from `routes/Player/Player.js`.

## Watching downloads counts

A download watched on a phone counts toward the account like a stream (since Phone 1.9.1, iPhone 0.16.1): Continue
Watching, the resume point on every device, watched time and the Library's watched marks for movies.

- The core never sees a download play (it plays from the file), so the phone keeps a queue per profile
  (`offline_progress_v1`: library id -> `{type,name,poster,video,offset,dur,add,done,at}`, ms). It is updated every 15 s
  while a download plays, when the player closes and when the video ends; `add` is played time counted like Your stats.
  A different episode of the same show keeps the earlier one queued as `<id>#<video>` so its time isn't lost.
- With internet and a signed-in account it is written straight into the account's library item (`datastoreGet`, then
  `datastorePut` with a new `_mtime`), then the core is asked to `SyncLibraryWithAPI` so it pulls it. Sent when the
  player closes, when the library is read, and 3 s after the network comes back. Without internet it just waits.
- If the title was watched somewhere else after the download played (`lastWatched` newer), only the time is added and
  the other device's place is kept. A title not in the library becomes a hidden (temp) item, like streaming it.
  Past 90 % (or the end) counts as watched: resume point 0, `timesWatched` + 1, movies `flaggedWatched`.
- Windows downloads play through the core's own player, so its progress is saved like a stream; the library is synced
  again as soon as the internet comes back (`online` event in `App.js`).
- Code: `android/.../ui/OfflineProgress.java` (hooks in `PhonePlayer.savePosition/ended/closing`, `PhoneUi.playerEvent`,
  `Store.updateFromWeb`), `ios/Codio/Store/OfflineProgress.swift` (hooks in `Engine`).

## Rules that are not about looks

- Only http(s) and debrid sources. No torrents.
- Sources stay out of sight unless "Source list" is set to Shown.
- The bitrate limit ("Skip sources above") always stays a setting.
