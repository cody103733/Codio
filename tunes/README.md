# The music data

What Music's picks and music by mood ("rainy day jazz", "music like Norah Jones") know about artists and albums. Made here
ahead of time, like the movie data ([titles/README.md](../titles/README.md)); the apps keep the file on the device and
never ask a server anything. They download it when `titles.json` on the release `movie-data` has an entry `tunes`
(`{"file", "size", "version"}`); without it Music works as before.

`tunes-<date>.bin`: about 40,000 artists and albums: name, MusicBrainz id, an album's artist and year, how well known, tags
and one vector each. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

**Credit.** Based on articles from the English Wikipedia by its contributors (every article has their names under "View
history"), under CC BY-SA 4.0, changed: genres and categories shortened to tags, texts turned into numbers. Which artists
and albums there are comes from Wikidata (CC0); names, years and countries from MusicBrainz (CC0), and how many people
listen from ListenBrainz (CC0). MusicBrainz' own genres and tags are not used: they are for non-commercial use only.

## Making it

`music-data.yml` does this on GitHub every Monday and when something here changes; `publish.py` puts the file on the
release. By hand:

    pip install numpy onnxruntime tokenizers
    python3 tunes/collect.py WORK                    lists, listeners, page texts (up to two hours the first time)
    python3 tunes/make.py WORK MODEL tunes.bin       tags, vectors, the file
    cargo run --release --example moods -- tunes.bin model.bin "rainy day jazz"      (in core/) try it
    cargo run --release --example moods -- tunes.bin model.bin --taste taste.json    try the picks

`MODEL` and `model.bin` are the movies' (titles/README.md). The format is in `core/src/tunes.rs`.

`descriptions.txt` holds words written by hand for well-known artists and albums, one per line: `Wikipedia page
name|word, word, ...` (an artist's plain name will do). They say what genres don't: the mood, the occasion, the voice. Use
words people would type, and the same word for the same thing. Everything else gets the moods its genres usually have
(`MOODS` in words.py). A line that fits no page is named when building.
