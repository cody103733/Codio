# The movie data

What For You, "More like this" and searching by topic ("christmas movies") know about movies and shows. It is made here
ahead of time and published as files on the GitHub release `movie-data`; the apps download them, keep them on the device
and never ask a server anything.

| File on the release | What it is | License |
| --- | --- | --- |
| `titles.json` | Which files are the newest: `{"titles": {"file", "size", "version"}, "model": {...}}` | |
| `titles-<date>.bin` | About 40,000 movies and shows: name, year, IMDb id, genres, how well known, tags and one vector each | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| `model-<n>.bin` | The small model that turns typed words into a vector: [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) by sentence-transformers, changed: its weights are stored as whole bytes | Apache 2.0 ([text](LICENSE-model.txt)) |
| `views.json.gz` | Page views, so a refresh only asks for what is new. Not for the apps | |

**Credit.** Based on articles from the English Wikipedia by its contributors (every title's article has their names under
"View history"), under CC BY-SA 4.0, changed: categories shortened to tags, texts turned into numbers. The list of titles
comes from Wikidata (CC0). Nothing comes from IMDb or TMDB, whose terms don't allow passing their data on.

## Making it

    pip install numpy onnxruntime onnx tokenizers
    python3 titles/gather.py WORK                    lists, page texts, page views (hours the first time)
    python3 titles/build.py WORK MODEL titles.bin    tags, vectors, the file (about 15 minutes, less after the first time)
    python3 titles/model.py MODEL model.bin          only when the model changes
    cargo run --release --example search -- titles.bin model.bin "christmas movies"     (in core/) try it

`MODEL` is a folder with the model's `model.onnx`, `tokenizer.json` and `vocab.txt`. The formats are in
`core/src/titles.rs` and `core/src/encoder.rs`. `.github/workflows/movie-data.yml` makes a fresh file every week.

`descriptions.txt` holds tags written by hand for well-known titles, one per line: `Wikipedia page name|tag, tag, ...`.
They say what categories don't: the mood ("cozy", "mind-bending"), what happens, who it is for. Use words people would
type, and the same word for the same thing across titles. A line that fits no page is named when building.
