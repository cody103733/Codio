# Building Lantern

- `main.go`, `esv.go`, `search.go`, `store.go`: the local server and app window. `web/`: the interface, plain ES modules, embedded in the program.
- `library/`: reads SWORD modules and plain-text commentaries into packs. `cmd/mklib`: converts a folder of SWORD modules.
- `library/bible.go`, `library/sqlite.go`: read translations the reader adds, in any common format, into the same packs. They run only on the reader's computer. `match` in `web/text.js` links their words to the Hebrew and Greek through the tagged BSB; a file named ESV uses the ESV word tags instead.
- `tools/build_data.py`: makes `data/*.zip` from STEPBible-Data, BSB-publishing/bsb-data, OpenBible cross references and plain-text public domain Bibles. Usage is at the top of the file.
- `words/*.txt`: definitions and reasons for 11,536 words and names, written for this app by Claude (AI), without the ESV text. Together with the 1,668 rare names that `tools/names.py` describes from the STEPBible records, every Greek and Hebrew word in the Bible has an entry. The format is described in `tools/words.py`: a long form, a short form with one line per word, and names (`names*.txt`), whose reason `names.py` adds when it is left out. `python3 words/check.py <unzipped data>/conc` lists English wordings that no reason covers yet.
- `tools/definitions.py`: joins those entries and the names with dated senses from Liddell-Scott-Jones and with related languages and verse-by-verse senses from the unabridged Brown-Driver-Briggs (public domain, github.com/eliranwong/unabridged-BDB-Hebrew-lexicon, table rows as JSON). It writes `defs/*.json`, which is zipped into `data/reference.zip`. Run it after `build_data.py` or after editing `words/`.
- `backup.go`, `find.go`, `docx.go`: backup and restore, the original-word and grammar search, and Word files. In `web/`, each tool has its own file (`guide`, `atlas`, `map`, `timeline`, `find`, `study`, `topics`, `plans`, `backup`, `merge`) that receives the shared helpers from `app.js`.
- `data/study.zip` holds `guide.json` (`tools/guide.py`, from `guide/*.txt`, written by Claude), `people.json` and `places.json` (`tools/atlas.py`, from STEPBible TIPNR and OpenBible geocoding), and `tokens.bin` and `tags.json` (`tools/tokens.py`). `web/map/*.webp` come from `tools/relief.py`.
- `deeper/`: the lists behind five tools, one text file each, with the format at the top. `speeches.tsv` (who speaks to whom, from Clear Bible's MACULA data, listeners by Claude), `ot-in-nt.txt`, `manuscripts.txt` and `gospels.txt` (written by Claude). `tools/greek_ot.py` lines up the Greek Old Testament with the Hebrew verses. `tools/deeper.py <unzipped data> <greek_ot output> data/deeper.zip` checks and packs them all. The screens are `speakers`, `quotes`, `manuscripts`, `gospels` and `diagram` in `web/`. Diagrams keep word positions, not text.
- `tools/glosses.py`: labels each word by its most used sense in `gloss.json`. Run it after `build_data.py`.
- Studies, topics and memory verses store references, never verse text. Keep it so: the ESV's terms limit what may be stored. `tooMuch` in `web/study.js` refuses to print more ESV text than Crossway allows.
- Tests: `node --test test/merge.test.mjs test/plans.test.mjs test/deeper.test.mjs`, `go test ./...`, and `DIR=<unzipped data> node --test test/text.test.mjs`. `test/mock_esv.mjs` stands in for api.esv.org.
- Windows build: `go-winres make --arch amd64`, then `GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w" -o Lantern.exe .`

Two rules from Crossway's API terms shape the code: at most 500 verses or half a book of ESV text is kept, for up to 30 days, in `esv-recent.json` (`esv.go`), and it is never passed to an AI system. `web/explain.js` only picks, by plain rules, which prepared explanation matches the word on screen.

The copy in `C:\claude\Lantern` is the working one: `web/` is read from disk when it sits beside the program, and `source/` holds the rest. To rebuild there, copy that `web/` folder into `source/` first, because the build embeds it.

## iPhone and iPad

The app in `ios/` is a small Swift shell around the same Go server and the same `web/` interface: `phone.go` runs the server, `phone_ios.go` is what Swift calls, and `Reader.swift` shows the page and handles printing, sharing files, the keyboard and links. `web/phone.js` turns the study panel into a sheet on small screens, on every platform.

- `ios/build.sh device` makes `out/Lantern-unsigned.ipa`. `tools/shrink.py` first repacks the data so the app stays under GitHub's 100 MB limit for one file. It needs a Mac with Xcode and Go. `data/` holds the five data files and `library-packs/` the included commentaries and dictionaries.
- `.github/workflows/lantern.yml` does that on GitHub's Mac, then runs `ios/test.sh`, which uses the app on a simulated iPhone and iPad. It runs on every push to the `lantern` branch, and when the commit message contains `[publish]`, `ios/publish.sh` then puts the app and the SideStore list on the `lantern-app` branch.
- `test/ui/phone.mjs` checks the phone and tablet layouts in Chrome.
