//! One JSON-in, JSON-out entry point, so every app (WebAssembly today, native later) calls the core the same way.
//!
//! Request:  {"fn": "rank", "args": {...}}       Reply: {"ok": <result>}  or  {"error": "<what went wrong>"}

use crate::download::{download_options, pick_download};
use crate::episode::{source_fit, want_from_video_id, Want};
use crate::language::language_rank;
use crate::rank::{rank_streams, Options, Settings, Stream};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Request {
    #[serde(rename = "fn")]
    name: String,
    #[serde(default)]
    args: Value,
}

#[derive(Deserialize)]
struct RankArgs {
    streams: Vec<Value>,
    #[serde(default)]
    settings: Value,
    #[serde(default)]
    options: Option<Options>,
}

#[derive(Deserialize)]
struct DownloadArgs {
    streams: Vec<Value>,
    #[serde(default)]
    want: Option<String>,
}

#[derive(Deserialize)]
struct TextArgs {
    text: String,
    #[serde(default)]
    want: Option<Want>,
    #[serde(default)]
    language: Option<String>,
}

#[derive(Deserialize)]
struct VideoIdArgs {
    #[serde(rename = "videoId")]
    video_id: String,
    #[serde(default)]
    name: Option<String>,
}

fn settings_from(v: Value) -> Settings {
    // Settings come straight from the apps' storage: a value of the wrong type falls back to its default, field by
    // field, instead of failing the whole ranking.
    let mut s = Settings::default();
    let Value::Object(map) = v else { return s };
    let get = |k: &str| map.get(k);
    if let Some(Value::String(q)) = get("preferredQuality") {
        s.preferred_quality = q.clone();
    }
    if let Some(m) = get("fallbackMode").and_then(|m| serde_json::from_value(m.clone()).ok()) {
        s.fallback_mode = m;
    }
    if let Some(Value::Bool(b)) = get("preferCached") {
        s.prefer_cached = *b;
    }
    if let Some(Value::String(k)) = get("excludeKeywords") {
        s.exclude_keywords = k.clone();
    }
    if let Some(n) = get("maxAttempts").and_then(Value::as_f64) {
        s.max_attempts = n;
    }
    if let Some(n) = get("maxBitrateMbps").and_then(Value::as_f64) {
        s.max_bitrate_mbps = n;
    }
    s
}

fn dispatch(req: Request) -> Result<Value, String> {
    let err = |e: serde_json::Error| e.to_string();
    match req.name.as_str() {
        "version" => Ok(json!(crate::VERSION)),
        // What is in the menus (Settings, tabs, filters, title buttons, Music sections) for one app: menus.rs.
        "menus" | "settingsMenu" | "pageMenus" => {
            #[derive(Deserialize)]
            struct A {
                platform: String,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            match req.name.as_str() {
                "settingsMenu" => crate::menus::settings(&a.platform),
                "pageMenus" => crate::menus::pages(&a.platform),
                _ => crate::menus::menus(&a.platform),
            }
        }
        n if n.starts_with("podcast") => crate::podcast::call(n, &req.args).unwrap_or_else(|| Err(format!("unknown function {n}"))),
        "rank" => {
            let a: RankArgs = serde_json::from_value(req.args).map_err(err)?;
            // A source the core can't read is skipped, not fatal.
            let streams: Vec<Stream> = a.streams.into_iter().filter_map(|s| serde_json::from_value(s).ok()).collect();
            let ranked = rank_streams(&streams, &settings_from(a.settings), &a.options.unwrap_or_default());
            serde_json::to_value(ranked).map_err(err)
        }
        "rankLists" => {
            // {lists: [[stream]], settings, options} -> {ranked, keep: [[place in that list]]}: see rank::rank_lists.
            #[derive(Deserialize)]
            struct A {
                lists: Vec<Vec<Value>>,
                #[serde(default)]
                settings: Value,
                #[serde(default)]
                options: Option<Options>,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            // A source the core can't read is never picked (it keeps its place, so the places stay right).
            let lists: Vec<Vec<Stream>> =
                a.lists.into_iter().map(|l| l.into_iter().map(|s| serde_json::from_value(s).unwrap_or_default()).collect()).collect();
            let (ranked, keep) = crate::rank::rank_lists(&lists, &settings_from(a.settings), &a.options.unwrap_or_default());
            Ok(json!({ "ranked": serde_json::to_value(ranked).map_err(err)?, "keep": keep }))
        }
        "describe" => {
            // What a source's text says: quality, size, debrid cache state.
            let a: TextArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!({
                "quality": crate::quality::parse_quality(&a.text),
                "sizeGB": crate::quality::parse_size_gb(&a.text),
                "cached": crate::quality::is_cached(&a.text),
                "uncached": crate::quality::is_uncached(&a.text),
                // The picture badge: "Dolby Vision", "HDR10+", "HDR10", "HLG", "HDR" or null; and what a Dolby Vision
                // source shows as without its Dolby Vision layer.
                "video": crate::quality::video_tag(&a.text),
                "videoBase": crate::quality::base_video_tag(&a.text),
            }))
        }
        "downloadOptions" => {
            let a: DownloadArgs = serde_json::from_value(req.args).map_err(err)?;
            let streams: Vec<Stream> = a.streams.into_iter().map(|s| serde_json::from_value(s).unwrap_or_default()).collect();
            let options = download_options(&streams);
            let pick = pick_download(&options, a.want.as_deref());
            Ok(json!({ "options": options, "pick": pick }))
        }
        "forYouSeeds" => {
            #[derive(Deserialize)]
            struct A {
                items: Vec<Value>,
                #[serde(default)]
                ratings: Value,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::foryou::seeds(&a.items, &a.ratings, a.now)).map_err(err)
        }
        "ratingView" => Ok(crate::rating::view(req.args["stars"].as_f64().unwrap_or(0.0))),
        "ratingControl" => Ok(crate::rating::control(&req.args)),
        "ratingSave" => Ok(crate::rating::save(&req.args)),
        "ratingAsk" => Ok(crate::rating::ask(&req.args)),
        // The movie data file isn't in the core yet: both answer "noData" until it is.
        "forYou" => serde_json::to_value(crate::foryou::for_you(crate::titles::titles().as_deref().map(|t| t as _), &serde_json::from_value(req.args).map_err(err)?)).map_err(err),
        "moreLikeThis" => serde_json::to_value(crate::foryou::more_like_this(crate::titles::titles().as_deref().map(|t| t as _), &serde_json::from_value(req.args).map_err(err)?)).map_err(err),
        "newEpisodesFollow" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                library: Vec<crate::newep::Entry>,
                #[serde(default)]
                addons: Vec<crate::newep::Addon>,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::newep::follow(&a.library, &a.addons, a.now)).map_err(err)
        }
        "newEpisodesRequests" => {
            #[derive(Deserialize)]
            struct A {
                watch: Vec<crate::newep::Watch>,
                source: crate::newep::Source,
                #[serde(default)]
                found: Vec<String>,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::newep::requests(&a.watch, &a.source, &a.found)))
        }
        "newEpisodesKeep" => {
            #[derive(Deserialize)]
            struct A {
                answer: Value,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(Value::Object(crate::newep::keep(&a.answer, a.now)))
        }
        "newEpisodesAlerts" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                watch: Vec<crate::newep::Watch>,
                #[serde(default)]
                found: serde_json::Map<String, Value>,
                #[serde(default)]
                seen: serde_json::Map<String, Value>,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::newep::alerts(&a.watch, &a.found, &a.seen, a.now)).map_err(err)
        }
        "newEpisodesTell" => {
            #[derive(Deserialize)]
            struct A {
                alerts: Vec<crate::newep::Alert>,
                #[serde(default)]
                told: serde_json::Map<String, Value>,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::newep::tell(&a.alerts, &a.told, a.now)).map_err(err)
        }
        "calendarTitles" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                library: Vec<crate::calendar::Entry>,
                now: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::calendar::titles(&a.library, a.now)).map_err(err)
        }
        "calendarItems" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                meta: Value,
                title: crate::calendar::Title,
                now: f64,
                #[serde(default)]
                tz: i64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::calendar::items(&a.meta, &a.title, a.now, a.tz)).map_err(err)
        }
        "calendarPage" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                items: Vec<crate::calendar::Item>,
                now: f64,
                #[serde(default)]
                tz: i64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::calendar::page(a.items, a.now, a.tz)).map_err(err)
        }
        "musicNormalise" => {
            let a: TextArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::music::normalise(&a.text)))
        }
        "musicPick" => {
            // The candidates that are the recording `wanted`, surest first, at most three.
            #[derive(Deserialize)]
            struct A {
                wanted: crate::music::Track,
                candidates: Vec<crate::music::Track>,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::music::pick(&a.wanted, &a.candidates, 3)))
        }
        "musicMatch" => {
            // The first of `candidates` that is the recording `wanted`, or -1.
            #[derive(Deserialize)]
            struct A {
                wanted: crate::music::Track,
                candidates: Vec<crate::music::Track>,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            let i = a.candidates.iter().position(|c| crate::music::same_recording(&a.wanted, c));
            Ok(json!(i.map(|i| i as i64).unwrap_or(-1)))
        }
        // Music lookups (musicweb.rs): what to ask the music services and what their answers mean.
        "musicRequest" => crate::musicweb::request(&req.args),
        "musicParse" => crate::musicweb::parse(&req.args),
        "musicAddonNotice" => Ok(crate::musicweb::addon_notice(&req.args["addon"], &req.args["json"])),
        "musicChartAlbums" => Ok(crate::musicweb::chart_albums(&req.args)),
        "musicChartPeople" => Ok(crate::musicweb::chart_people(req.args["songs"].as_array().map(|a| a.as_slice()).unwrap_or(&[]))),
        "musicLeadArtist" => Ok(json!(crate::musicweb::lead_artist(req.args["name"].as_str().unwrap_or("")))),
        "musicAddonLink" => Ok(json!(crate::musicweb::base_link(req.args["text"].as_str().unwrap_or("")))),
        "musicGenres" => Ok(crate::musicweb::genres()),
        "musicShuffle" => {
            #[derive(Deserialize)]
            struct A {
                items: Vec<Value>,
                day: String,
                #[serde(default)]
                salt: String,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::dailymix::shuffle(&a.items, &a.day, &a.salt)))
        }
        "dailyMixLikeArtists" => {
            #[derive(Deserialize)]
            struct A {
                similar: Vec<Value>,
                day: String,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::dailymix::like_artists(&a.similar, &a.day)))
        }
        "dailyMixMadeForYou" => Ok(crate::dailymix::made_for_you(&req.args)),
        "dailyMixPlaylist" => Ok(json!(crate::dailymix::playlist_tracks(&req.args))),
        // Playing without the web page (core/src/autoplay.rs)
        "autoplaySettings" => Ok(crate::autoplay::settings(&req.args["saved"], req.args["tv"].as_bool().unwrap_or(false), req.args["tv4k"].as_bool().unwrap_or(false))),
        "addonRequests" => {
            let addons = req.args["addons"].as_array().cloned().unwrap_or_default();
            let s = |k: &str| req.args[k].as_str().unwrap_or("").to_string();
            Ok(json!(crate::autoplay::requests(&addons, &s("resource"), &s("type"), &s("id"))))
        }
        "addonStreams" => Ok(json!(crate::autoplay::streams(&req.args["answer"], req.args["addon"].as_str().unwrap_or("Addon")))),
        "autoplayReady" => Ok(json!(crate::autoplay::ready(&req.args))),
        "nextVideo" => Ok(json!(crate::episode::next_video(req.args["videos"].as_array().map(|v| v.as_slice()).unwrap_or(&[]), req.args["videoId"].as_str().unwrap_or(""), req.args["now"].as_f64()).and_then(|v| v["id"].as_str()))),
        "playTarget" => Ok(crate::episode::play_target(&req.args)),
        "netLimits" => Ok(crate::sources::limits()),
        // Addons that don't answer (core/src/health.rs)
        "addonPlan" => Ok(crate::health::plan(&req.args)),
        "addonHeard" => Ok(crate::health::heard(&req.args)),
        "addonChecks" => Ok(crate::health::checks(&req.args)),
        "addonsDown" => Ok(crate::health::down(&req.args)),
        "qualities" => Ok(crate::sources::qualities()),
        "sourceRows" => Ok(crate::sources::rows(&req.args)),
        "autoplayTooSmall" => Ok(crate::autoplay::too_small(&req.args)),
        "autoplayNext" => Ok(crate::autoplay::next(&req.args)),
        // While a video plays (core/src/watch.rs)
        "sourceWatch" => Ok(crate::watch::watch(&req.args)),
        "sourceProbe" => Ok(json!(crate::watch::probe(&req.args))),
        // Sound and subtitles in the player (core/src/tracks.rs)
        "matchTracks" => Ok(crate::tracks::match_tracks(&req.args)),
        "subtitleRequests" => Ok(json!(crate::tracks::requests(&req.args))),
        "subtitleLanguages" => Ok(json!(crate::tracks::languages(&req.args))),
        "subtitleRows" => Ok(json!(crate::tracks::rows(&req.args))),
        "rememberTracks" => Ok(crate::tracks::remember(&req.args)),
        "recallTracks" => Ok(crate::tracks::recall(&req.args)),
        "sourceSwitch" => {
            let a = &req.args;
            let read = |v: &Value| serde_json::from_value::<Stream>(v.clone()).ok();
            let streams: Vec<Stream> = a["streams"].as_array().map(|l| l.iter().filter_map(read).collect()).unwrap_or_default();
            let failed: Vec<String> = a["failed"].as_array().map(|l| l.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            let n = |k: &str| a[k].as_f64().unwrap_or(0.0);
            let options: Options = serde_json::from_value(a["options"].clone()).unwrap_or_default();
            Ok(crate::watch::switch(a["mode"].as_str().unwrap_or("next"), &streams, read(&a["playing"]).as_ref(), (n("width"), n("height")),
                &failed, n("capMbps"), &settings_from(a["settings"].clone()), &options))
        }
        // The library (core/src/library.rs)
        "libraryFromMeta" => Ok(crate::library::with_meta(req.args.get("item"), &req.args["meta"], req.args["now"].as_f64().unwrap_or(0.0))),
        "libraryProgress" => Ok(crate::library::progress(&req.args)),
        "librarySeek" => Ok(crate::library::seek(&req.args)),
        "libraryStopped" => Ok(crate::library::stopped(&req.args)),
        "libraryAdd" => Ok(crate::library::add(&req.args)),
        "libraryRemove" => Ok(crate::library::remove(&req.args)),
        "libraryRewind" => Ok(crate::library::rewind(&req.args)),
        "libraryMark" => Ok(crate::library::mark(&req.args)),
        "libraryMarkVideos" => Ok(crate::library::mark_videos(&req.args)),
        "libraryWatchedIds" => {
            let videos = req.args["videos"].as_array().cloned().unwrap_or_default();
            Ok(json!(crate::library::watched_ids(&req.args["item"], &videos)))
        }
        "libraryTouch" => Ok(crate::library::touch(&req.args)),
        "libraryContinueWatching" => {
            let items = req.args.as_array().cloned().unwrap_or_default();
            Ok(json!(crate::library::continue_watching(&items)))
        }
        "libraryMerge" => {
            let mine = req.args["mine"].as_array().cloned().unwrap_or_default();
            let incoming = req.args["incoming"].as_array().cloned().unwrap_or_default();
            Ok(json!(crate::library::merge(&mine, &incoming)))
        }
        "librarySyncPlan" => {
            let local = req.args["local"].as_array().cloned().unwrap_or_default();
            Ok(crate::library::sync_plan(&local, &req.args["remote"], req.args["now"].as_f64().unwrap_or(0.0)))
        }
        "isoTime" => Ok(json!(crate::library::iso(req.args.as_f64().unwrap_or(0.0)))),
        // The Stremio account (core/src/account.rs)
        "accountRequest" => crate::account::request(&req.args),
        "accountResult" => crate::account::result(&req.args),
        "accountSignedOut" => Ok(crate::account::signed_out(&req.args["settings"])),
        "accountSignedIn" => Ok(crate::account::signed_in(&req.args["profile"], &req.args["auth"])),
        "accountWithUser" => Ok(crate::account::with_user(&req.args["profile"], req.args["authKey"].as_str().unwrap_or(""), &req.args["user"])),
        "accountWithAddons" => Ok(crate::account::with_addons(&req.args["profile"], &req.args["answer"])),
        "accountInstall" => Ok(crate::account::install(&req.args["profile"], &req.args["addon"])),
        "accountUninstall" => Ok(crate::account::uninstall(&req.args["profile"], &req.args["addon"])),
        "accountSettings" => Ok(crate::account::settings(&req.args["profile"], &req.args["settings"])),
        "searchMerge" => {
            let a: crate::search::MergeArgs = serde_json::from_value(req.args).map_err(err)?;
            let (items, best) = crate::search::merged(&a);
            Ok(json!({ "items": items, "best": best }))
        }
        // The movie data and the search model (titles.rs): opens the files an app has downloaded. Only what is given.
        #[cfg(not(target_arch = "wasm32"))]
        "titlesOpen" => {
            use crate::titles::{map, set_encoder, set_titles};
            let open = |k: &str, set: fn(crate::titles::Bytes) -> bool| req.args[k].as_str().map(|p| map(p).is_some_and(set));
            Ok(json!({ "titles": open("titles", set_titles), "model": open("model", set_encoder), "tunes": open("tunes", crate::tunes::set_tunes) }))
        }
        // {version, count, model}: what is open
        "titlesInfo" => {
            let t = crate::titles::titles();
            Ok(json!({ "version": t.as_ref().map(|t| t.version().to_string()), "count": t.map_or(0, |t| t.len()), "model": crate::titles::encoder().is_some() }))
        }
        // Music by mood ("rainy day jazz", "like Norah Jones"): null when the words are a name
        "musicMood" => Ok(crate::tunes::mood(&serde_json::from_value(req.args).map_err(err)?).unwrap_or(Value::Null)),
        // Artists and albums picked from what you play and heart
        "musicForYou" => Ok(crate::tunes::for_you(&serde_json::from_value(req.args).map_err(err)?)),
        // Searching by topic ("christmas movies"): null when the words are no topic
        "topicSearch" => {
            let a: crate::topic::Args = serde_json::from_value(req.args).map_err(err)?;
            Ok(crate::topic::search(&a).unwrap_or(Value::Null))
        }
        "searchSuggest" => {
            let a: crate::search::SuggestArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::search::suggest(&a)))
        }
        "stationKeys" => {
            let t: Vec<Value> = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::station::keys_of(&t)))
        }
        "stationClaim" => {
            let a: crate::station::ClaimArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(crate::station::claim(&a))
        }
        "stationWeave" => {
            let a: crate::station::WeaveArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(crate::station::weave(&a))
        }
        "dailyMix" => {
            let a: crate::dailymix::MixArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(crate::dailymix::mix(&a)))
        }
        "playerMoment" => {
            let a: crate::player::Args = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::player::moment(&a)).map_err(err)
        }
        "statsSlot" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                watch: Value,
                #[serde(default)]
                listen: Value,
                kind: String,
                at: f64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            Ok(crate::stats::slot(&a.watch, &a.listen, &a.kind, a.at))
        }
        "statsWatch" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                slots: Vec<Value>,
                #[serde(default)]
                library: Vec<crate::stats::Title>,
                #[serde(default)]
                year: i64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::stats::watch(&a.slots, &a.library, a.year)).map_err(err)
        }
        "statsListen" => {
            #[derive(Deserialize)]
            struct A {
                #[serde(default)]
                slots: Vec<Value>,
                #[serde(default)]
                year: i64,
            }
            let a: A = serde_json::from_value(req.args).map_err(err)?;
            serde_json::to_value(crate::stats::listen(&a.slots, a.year)).map_err(err)
        }
        "sourceFit" => {
            let a: TextArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(source_fit(&a.text, a.want.as_ref())))
        }
        "languageRank" => {
            let a: TextArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(json!(language_rank(&a.text, a.language.as_deref())))
        }
        // Sync passcode (core/src/vault.rs, SYNC.md)
        "vaultKey" => crate::vault::call_key(&req.args),
        "vaultSeal" => crate::vault::call_seal(&req.args),
        "vaultOpen" => Ok(crate::vault::call_open(&req.args)),
        "vaultMerge" => Ok(crate::vault::merge(&req.args["local"], &req.args["remote"], &req.args["before"], req.args["now"].as_f64().unwrap_or(0.0))),
        "vaultChanged" => Ok(json!(crate::vault::changed_here(&req.args["local"], &req.args["before"]))),
        "vaultReadRequest" => Ok(crate::vault::read_request(req.args["authKey"].as_str().unwrap_or(""))),
        "vaultWriteRequest" => Ok(crate::vault::write_request(req.args["authKey"].as_str().unwrap_or(""), &req.args["box"], req.args["now"].as_f64().unwrap_or(0.0))),
        "vaultFromAnswer" => Ok(crate::vault::box_from_answer(&req.args["answer"]).unwrap_or(Value::Null)),
        // Smaller rules: trailers, sleep timer, Still watching?, error-log cleaning
        "trailerPath" => Ok(json!(crate::trailer::tmdb_path(&req.args["find"], req.args["series"].as_bool().unwrap_or(false), &req.args["tmdbId"]))),
        "trailerPick" => {
            // TMDB's videos first, else the addon's trailer.
            let found = crate::trailer::pick(&req.args["videos"]).or_else(|| crate::trailer::from_addon(&req.args["meta"]));
            Ok(json!(found))
        }
        "sleepTimer" => Ok(crate::sleep::call(&req.args)),
        "stillWatching" => Ok(crate::still::call(&req.args)),
        "logClean" => Ok(json!(crate::logclean::clean(req.args["text"].as_str().unwrap_or("")))),
        "wantFromVideoId" => {
            let a: VideoIdArgs = serde_json::from_value(req.args).map_err(err)?;
            Ok(match want_from_video_id(&a.video_id, a.name.as_deref()) {
                Some(w) => json!({ "name": w.name, "season": w.season, "episode": w.episode }),
                None => Value::Null,
            })
        }
        other => Err(format!("unknown function {other}")),
    }
}

/// Handles one JSON request and returns the JSON reply.
/// A mistake in the core (a Rust panic) comes back as an error reply on the native apps instead of closing the app
/// (WebAssembly is built with panic = abort, where the page's call fails instead).
pub fn call(request: &str) -> String {
    let reply = match serde_json::from_str::<Request>(request) {
        Ok(req) => {
            let name = req.name.clone();
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| dispatch(req))) {
                Ok(Ok(v)) => json!({ "ok": v }),
                Ok(Err(e)) => json!({ "error": e }),
                Err(p) => {
                    let why = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()));
                    json!({ "error": format!("{name} failed inside the core: {}", why.unwrap_or_default()) })
                }
            }
        }
        Err(e) => json!({ "error": format!("bad request: {e}") }),
    };
    reply.to_string()
}

// ---- WebAssembly exports: the page writes the request into memory it got from codio_alloc, calls codio_call, reads
// the reply (codio_call's pointer, codio_reply_len bytes) and hands both buffers back with codio_free. Plain 32-bit
// numbers only, so it runs on every WebView Codio meets.

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::sync::atomic::{AtomicUsize, Ordering};

    static REPLY_LEN: AtomicUsize = AtomicUsize::new(0);

    #[no_mangle]
    pub extern "C" fn codio_alloc(len: usize) -> *mut u8 {
        let mut buf = Vec::<u8>::with_capacity(len.max(1));
        let ptr = buf.as_mut_ptr();
        std::mem::forget(buf);
        ptr
    }

    /// # Safety
    /// `ptr` and `len` must come from `codio_alloc` (or `codio_call` / `codio_reply_len`) and be freed once.
    #[no_mangle]
    pub unsafe extern "C" fn codio_free(ptr: *mut u8, len: usize) {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }

    /// # Safety
    /// `ptr..ptr+len` must be a request written into memory from `codio_alloc(len)`.
    #[no_mangle]
    pub unsafe extern "C" fn codio_call(ptr: *const u8, len: usize) -> *mut u8 {
        let request = std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).unwrap_or("");
        let mut reply = super::call(request).into_bytes();
        reply.shrink_to_fit();
        let mut reply = std::mem::ManuallyDrop::new(reply);
        REPLY_LEN.store(reply.len(), Ordering::Relaxed);
        if reply.capacity() == 0 {
            return codio_alloc(1);
        }
        reply.as_mut_ptr()
    }

    /// Opens the movie data (kind 0), the search model (kind 1) or the music data (kind 2); 1 when it's a good file.
    ///
    /// # Safety
    /// `ptr..ptr+len` must be the file, written into memory from `codio_alloc(len)`. The core keeps it.
    #[no_mangle]
    pub unsafe extern "C" fn codio_open(kind: u32, ptr: *mut u8, len: usize) -> u32 {
        let bytes = crate::titles::Bytes::Memory(Vec::from_raw_parts(ptr, len, len.max(1)));
        u32::from(match kind {
            0 => crate::titles::set_titles(bytes),
            1 => crate::titles::set_encoder(bytes),
            _ => crate::tunes::set_tunes(bytes),
        })
    }

    /// The length of the last reply from `codio_call`.
    #[no_mangle]
    pub extern "C" fn codio_reply_len() -> usize {
        REPLY_LEN.load(Ordering::Relaxed)
    }
}

// ---- Native exports, for apps that link the core as a library (iPhone: static library, Android: JNI library).

/// C entry point: takes a NUL-terminated UTF-8 request, returns a NUL-terminated UTF-8 reply that the caller must
/// hand back to `codio_core_free`.
///
/// # Safety
/// `request` must be a valid NUL-terminated string.
#[cfg(not(target_arch = "wasm32"))]
#[no_mangle]
pub unsafe extern "C" fn codio_core_call(request: *const std::os::raw::c_char) -> *mut std::os::raw::c_char {
    let request = if request.is_null() { "" } else { std::ffi::CStr::from_ptr(request).to_str().unwrap_or("") };
    // A reply never holds a NUL (JSON escapes it), so this can't fail.
    std::ffi::CString::new(call(request)).unwrap_or_default().into_raw()
}

/// # Safety
/// `reply` must come from `codio_core_call` and be freed once.
#[cfg(not(target_arch = "wasm32"))]
#[no_mangle]
pub unsafe extern "C" fn codio_core_free(reply: *mut std::os::raw::c_char) {
    if !reply.is_null() {
        drop(std::ffi::CString::from_raw(reply));
    }
}

/// Android: `static native String call(String request)` in com.codio.tv.SharedCore. Strings cross as UTF-16, because the
/// JNI "UTF" calls use Java's modified UTF-8, which mangles emoji (sources are full of 💾 and ⚡).
#[cfg(target_os = "android")]
#[no_mangle]
pub unsafe extern "system" fn Java_com_codio_tv_SharedCore_call(
    env: *mut jni_sys::JNIEnv,
    _class: jni_sys::jclass,
    request: jni_sys::jstring,
) -> jni_sys::jstring {
    let f = &**env;
    let text = if request.is_null() {
        String::new()
    } else {
        let len = (f.GetStringLength.unwrap())(env, request);
        let chars = (f.GetStringChars.unwrap())(env, request, std::ptr::null_mut());
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(chars, len as usize));
        (f.ReleaseStringChars.unwrap())(env, request, chars);
        s
    };
    let reply: Vec<u16> = call(&text).encode_utf16().collect();
    (f.NewString.unwrap())(env, reply.as_ptr(), reply.len() as jni_sys::jsize)
}

#[cfg(test)]
mod tests {
    use super::call;

    #[test]
    fn json_round_trip() {
        let reply = call(r##"{"fn":"rank","args":{"streams":[
            {"name":"1080p","url":"https://x/1","deepLinks":{"player":"#/player/1"},"addonName":"A"},
            {"name":"720p","url":"https://x/2","deepLinks":{"player":"#/player/2"}},
            {"name":42}
        ],"settings":{"preferredQuality":"720p","maxAttempts":"oops"},"options":{"httpOnly":true}}}"##);
        let v: serde_json::Value = serde_json::from_str(&reply).unwrap();
        let ok = v["ok"].as_array().unwrap();
        assert_eq!(ok.len(), 2);
        assert_eq!(ok[0]["link"], "#/player/2");
        assert_eq!(ok[0]["quality"], "720p");
        assert_eq!(ok[1]["label"], "A · 1080p");
        assert!(ok[1]["mbps"].is_null());
    }

    #[test]
    fn c_entry_point() {
        let req = std::ffi::CString::new(r#"{"fn":"languageRank","args":{"text":"KOREAN 💾"}}"#).unwrap();
        unsafe {
            let reply = super::codio_core_call(req.as_ptr());
            assert_eq!(std::ffi::CStr::from_ptr(reply).to_str().unwrap(), r#"{"ok":1}"#);
            super::codio_core_free(reply);
        }
    }

    #[test]
    fn errors_are_replies() {
        assert!(call("nope").contains("error"));
        assert!(call(r#"{"fn":"what"}"#).contains("unknown function"));
        assert_eq!(call(r#"{"fn":"sourceFit","args":{"text":"S01E02","want":{"season":1,"episode":3}}}"#), r#"{"ok":2}"#);
    }
}
