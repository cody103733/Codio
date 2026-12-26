"""Runs the Codio APK in an emulator: takes over from the old version (or starts fresh), plays an episode from the
test addon, lets it run into the next one and to the end, and prints what happened. Needs adb root (google_apis image).

The test has six parts that can run side by side: "episodes" (subtitles, next episode), "long" (switching sources, the
menus), "pages" (For You, Search, rating), "topic" (the published movie data arrives, and a search by topic uses it),
"music" (the same for the music data: picks from what was played, and a search by mood) and "dead" (an addon that never
answers). Without PART in the environment all run.

[PART=episodes|long|pages|topic|music|dead] python3 test/android/check.py tv|phone new.apk [old.apk]"""
import base64
import json
import os
import re
import glob
import subprocess
import sys
import time

KIND, NEW = sys.argv[1], sys.argv[2]
OLD = sys.argv[3] if len(sys.argv) > 3 else None
PKG = "com.codio.tv" if KIND == "tv" else "com.codio.phone"
ACT = PKG + "/com.codio.tv.MainActivity"
DATA = "/data/data/" + PKG
PART = os.environ.get("PART", "")
failures = []


def adb(*a, **k):
    return subprocess.run(["adb", *a], capture_output=True, text=True, errors="replace", timeout=180, input=k.get("input")).stdout


def sh(cmd, **k):
    return adb("shell", cmd, **k)


def put(path, text):
    """Writes a file as the app's own user."""
    uid = sh("stat -c %u " + DATA).strip()
    d = path.rsplit("/", 1)[0]
    sh("mkdir -p %s && chown %s:%s %s" % (d, uid, uid, d))
    sh("cat > " + path, input=text)
    sh("chown %s:%s %s && restorecon -R %s" % (uid, uid, path, DATA))


def start(*extra):
    print(sh("am start -W -n %s %s" % (ACT, " ".join(extra))).strip().replace("\n", " | "))


def install_from(folder):
    """Another version over this one, everything it has saved stays (None: the one that is tested)."""
    apk = NEW if not folder else glob.glob(folder + "/Codio-AndroidTV-*-" + os.path.basename(NEW).rsplit("-", 1)[1])[0]
    print("VERSION", folder or "new", adb("install", "-r", "-d", "-g", apk).strip())


def stop():
    sh("am force-stop " + PKG)


def log():
    """The system log since the last fresh_log()."""
    return adb("logcat", "-d", "-v", "time").split(mark)[-1]


mark = "\0"


def fresh_log():
    """(Clearing it sometimes fails without a word, and then the last start passes for this one.)"""
    global mark
    adb("logcat", "-c")
    mark = "CODIO-TEST-%d" % (time.time() * 1000)
    sh("log -t codiotest " + mark)


def shot(name):
    sh("screencap -p /sdcard/s.png")
    adb("pull", "/sdcard/s.png", "/tmp/s.png")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", "/tmp/s.png", "-vf", "scale=480:-2", "-q:v", "8", "/tmp/s.jpg"])
    try:
        print("SHOT %s %s" % (name, base64.b64encode(open("/tmp/s.jpg", "rb").read()).decode()))
    except OSError as e:
        print("no picture", e)


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (" (" + str(detail) + ")" if detail else ""), flush=True)
    if not ok:
        failures.append(name)
    return ok


def wait(name, pattern, seconds):
    end = time.time() + seconds
    while time.time() < end:
        m = re.search(pattern, log())
        if m:
            return check(name, True, m.group(0))
        time.sleep(3)
    return check(name, False, "not seen in %d s" % seconds)


def tap(text):
    sh("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml")
    ui = sh("cat /sdcard/ui.xml")
    m = re.search(r'(?:text|content-desc)="[^"]*%s[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"' % text, ui)
    if not m:
        print("on screen:", re.findall(r'text="([^"]+)"', ui))
        return False
    a, b, c, d = map(int, m.groups())
    sh("input tap %d %d" % ((a + c) // 2, (b + d) // 2))
    return True


def keys(*names):
    for n in names:
        sh("input keyevent KEYCODE_DPAD_" + n)
        time.sleep(0.4)


def trust():
    """Android takes the test addon's https certificate."""
    certs = "/system/etc/security/cacerts"
    adb("push", "ca.pem", "/data/local/tmp/ca.pem")
    name = subprocess.run(["openssl", "x509", "-in", "ca.pem", "-noout", "-subject_hash_old"], capture_output=True, text=True).stdout.strip() + ".0"
    print(sh("mkdir -p /data/local/tmp/certs && cp %s/* /data/local/tmp/certs/ && cp /data/local/tmp/ca.pem /data/local/tmp/certs/%s && mount -t tmpfs tmpfs %s"
             " && cp /data/local/tmp/certs/* %s/ && chmod 644 %s/* && chcon -R u:object_r:system_file:s0 %s; ls %s | wc -l" % (certs, name, certs, certs, certs, certs, certs)))


def half_watched(*shows):
    """Library items for the test addon's shows: (id, spot, length), in milliseconds."""
    now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    return {show: {"_id": show, "_ctime": now, "_mtime": now, "name": "Spot show", "type": "series", "poster": "", "posterShape": "poster", "removed": False,
                    "temp": False, "behaviorHints": {}, "state": {
                        "timeOffset": offset, "duration": duration, "timeWatched": 0, "overallTimeWatched": 0, "timesWatched": 0, "flaggedWatched": 0,
                        "lastWatched": now, "noNotif": False, "video_id": show + ":1:1", "watched": ""}}
            for show, offset, duration in shows}


def put_library(items):
    put(DATA + "/files/engine/library.json", json.dumps(dict(json.loads(sh("cat %s/files/engine/library.json" % DATA) or "{}"), items=items)))


def memory(when):
    """What the app takes (PSS), and whether Android was running low."""
    info = sh("dumpsys meminfo " + PKG)
    parts = {k: int(v) // 1024 for k, v in re.findall(r"^ *(Java Heap|Native Heap|Graphics|Private Other|TOTAL(?: PSS)?):\s+(\d+)", info, re.M)}
    print("MEMORY", when, "MB:", parts)
    low = [l for l in log().splitlines() if re.search(r"lowmemorykiller|OutOfMemory|onTrimMemory|Clamp target GC|Low on memory|am_low_memory", l)]
    print("low memory lines:", len(low), low[-3:])


def library():
    try:
        return json.loads(sh("cat %s/files/engine/library.json" % DATA))["items"]
    except (ValueError, KeyError):
        return {}


adb("root")
time.sleep(3)
adb("wait-for-device")
if KIND == "tv":
    sh("wm size 1920x1080 && wm density 320")
# Android's own boxes lie over the app and take its keys and taps: "Viewing full screen", and another app that doesn't
# respond (the launcher, on a busy machine). Codio's own freezes are looked for in the log at the end.
if not os.environ.get("BOXES"):
    sh("settings put secure immersive_mode_confirmations confirmed; settings put global hide_error_dialogs 1; am force-stop com.google.android.apps.nexuslauncher")  # (its box may be up already)
print("abis", sh("getprop ro.product.cpu.abilist").strip())
lock = json.load(open("lock/access-lock.json"))["hash"]


def unlock(more=""):
    put(DATA + "/shared_prefs/codio.xml", '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n<map><string name="access_unlocked">%s</string>'
        '<string name="ask_profile">off</string>%s</map>\n' % (lock, more))


print(adb("install", "-g", OLD or NEW))
unlock()
if OLD:
    start()
    time.sleep(40)
    stop()
    print(adb("install", "-r", "-g", NEW))

adb("logcat", "-c")
start()
wait("takes over from the web page", r"took over the web page's profile.*", 90)
wait("the web page closes", r"the web page is closed.*", 20)
if not sh("pidof " + PKG).strip():
    print("\n".join(l for l in log().splitlines() if re.search(r"AndroidRuntime|Codio|codio|FATAL|DEBUG|linker", l))[:9000])
    sys.exit("the app doesn't start")
time.sleep(20)
shot("home")
check("Home has its catalogs without an account", len(json.loads(sh("cat %s/files/engine/profile.json" % DATA))["addons"][0]["manifest"]["catalogs"]) > 0)
check("still running", bool(sh("pidof " + PKG).strip()))
stop()

# The test addon, and its show's page.
profile = json.loads(sh("cat %s/files/engine/profile.json" % DATA))
manifest = json.loads(subprocess.run(["curl", "-s", "http://127.0.0.1:8000/manifest.json"], capture_output=True, text=True).stdout)
profile["addons"].append({"manifest": manifest, "transportUrl": "http://10.0.2.2:8000/manifest.json", "flags": {}})
put(DATA + "/files/engine/profile.json", json.dumps(profile))
put(DATA + "/files/engine/autoplay.json", json.dumps({"enabled": True, "hideSources": True, "preferredQuality": "1080p", "maxBitrateMbps": 70, "startupTimeoutSeconds": 120, "fasterStartV1": True}))
text = ""
if PART in ("", "episodes"):
    adb("logcat", "-c")
    start("--es open_show cdt1 --es open_type series --es open_name Test")
    time.sleep(15)
    shot("detail")
    check("second start has no web page", "Chrome version" not in log())
    if KIND == "tv":
        sh("input keyevent KEYCODE_DPAD_CENTER")
    else:
        check("Play is on the page", tap("Play  ?S1 E1"))
    wait("auto-play starts a source", r"starting source 1/\d.*", 30)
    wait("the broken source is skipped", r"starting source 2/\d.*", 60)
    wait("the picture runs", r"picture running.*", 240)  # the emulator's first video takes up to two minutes
    time.sleep(3)
    shot("playing")
    check("nothing turned subtitles on", "addon subtitles on" not in log())
    # Subtitles from an addon: picked in the player's menu, and on again in the next episode by themselves.
    if KIND == "tv":
        time.sleep(8)  # the controls that come up with the video are gone: OK brings them back, on Pause
        for k in ("CENTER", "RIGHT", "RIGHT", "CENTER"):
            sh("input keyevent KEYCODE_DPAD_" + k)
            time.sleep(1)
        time.sleep(4)
        shot("subtitles-menu")
        for k in ("DOWN", "DOWN", "CENTER"):
            sh("input keyevent KEYCODE_DPAD_" + k)
            time.sleep(0.5)
    else:
        # uiautomator can't read the screen while a video plays, so the button is tapped by its place and the lists are
        # gone through with keys: the addons are the last row of the first list, English is the first of the second.
        for n in range(4):
            sh("input tap 1000 300; sleep 1; input tap 2070 105; sleep 2")
            shot("tracks-menu")
            sh("input keyevent KEYCODE_DPAD_UP; sleep 0.5; input keyevent KEYCODE_MOVE_END; sleep 0.5; input keyevent KEYCODE_DPAD_CENTER; sleep 4")
            shot("subtitles-menu")
            sh("input keyevent KEYCODE_DPAD_UP; sleep 0.5; input keyevent KEYCODE_DPAD_CENTER; sleep 5")
            if "addon subtitles on" in log():
                break
    wait("the addon's subtitles go on", r"addon subtitles on: English, track \d+", 30)
    time.sleep(5)
    shot("subtitles")
    end = time.time() + 150
    while time.time() < end and "cdt1" not in library():
        time.sleep(3)
    it = library().get("cdt1", {}).get("state", {})
    check("the spot is saved", (it.get("timeOffset") or 0) > 0, it)
    end = time.time() + 150
    while time.time() < end and len(re.findall(r"starting source 2/", log())) < 2:
        time.sleep(3)
    check("the next episode starts by itself", len(re.findall(r"starting source 2/", log())) >= 2)
    time.sleep(10)
    shot("next")
    end = time.time() + 40
    while time.time() < end and len(re.findall(r"addon subtitles on: English", log())) < 2:
        time.sleep(3)
    check("the next episode has the same subtitles", len(re.findall(r"addon subtitles on: English", log())) >= 2)
    time.sleep(5)
    shot("next-subtitles")
    end = time.time() + 150
    while time.time() < end and len(re.findall(r"end-file: eof", log())) < 2:
        time.sleep(3)
    check("the last episode plays to its end", len(re.findall(r"end-file: eof", log())) >= 2)
    time.sleep(5)
    shot("after")
    check("an episode that isn't out yet doesn't start", "cdt1:1:3" not in log() and len(re.findall(r"starting source 1/", log())) == 2)
    state = library().get("cdt1", {}).get("state", {})
    check("both episodes count as watched", state.get("timesWatched") == 2, state)
    print("library", json.dumps(library().get("cdt1")))

if PART in ("", "long", "long-http"):
    # A longer video: a better source turns up while it plays, takes over, stops answering, and the first one goes on.
    text += log()
    stop()
    trust()
    # Settings > Subtitles: Automatic, for the long video only.
    unlock('<string name="subs_auto">on</string>')
    profile["addons"].append({"manifest": dict(manifest, id="codio.late", name="Codio late", idPrefixes=["cdt2"], resources=["stream"]),
                              "transportUrl": "http://10.0.2.2:8000/late/manifest.json", "flags": {}})
    put(DATA + "/files/engine/profile.json", json.dumps(profile))
    put(DATA + "/files/engine/autoplay.json", json.dumps({"enabled": True, "hideSources": True, "preferredQuality": "1080p", "maxBitrateMbps": 70, "startupTimeoutSeconds": 120, "fasterStartV1": True}))
    adb("logcat", "-c")
    start("--es open_show cdt2 --es open_type series --es open_name Long")
    time.sleep(10)
    if KIND == "tv":
        sh("input keyevent KEYCODE_DPAD_CENTER")
    else:
        check("Play is on the long show's page", tap("Play  ?S1 E1"))
    wait("the long video starts", r"starting source 1/1 720p.*", 60)
    wait("Automatic turns subtitles on", r"addon subtitles on: English, track \d+", 240)
    wait("a better source takes over", r"better source: moving to 1080p", 480)
    wait("at the same spot", r"starting source 1/\d 1080p from \d+s", 10)
    time.sleep(12)
    check("with the same subtitles", len(re.findall(r"addon subtitles on: English", log())) >= 2)
    shot("better")
    wait("a source that stops is noticed", r"At \d+s, \d to try", 240)
    wait("the other source goes on from there", r"starting source \d/\d 720p from \d+s", 60)
    time.sleep(12)
    shot("went-on")
    memory("after source switching")
    print("feed lines:", "\n".join(l for l in log().splitlines() if "feed:" in l or "stutter" in l))
    if KIND == "tv":
        check("the read-ahead is used for https only", ("feed: new download" in log()) == (PART != "long-http"))
    print("\n".join(re.findall(r"(?:starting source|better source|lighter source|a source didn't).*|.*to try\.", log())))

    # The menus come from the shared core: Music, its podcasts, and Settings have to open with something in them.
    text += log()
    stop()
    adb("logcat", "-c")
    start()
    time.sleep(12)


    if KIND == "tv":
        keys(*["UP"] * 6, *["RIGHT"] * 4, "CENTER")
        time.sleep(12)
        shot("music")
        keys(*["UP"] * 8, *["RIGHT"] * 3, "CENTER")
        time.sleep(4)
        shot("settings")
        keys("DOWN", "DOWN", "CENTER")
        time.sleep(2)
        shot("settings-2")
    else:
        check("Music opens", tap("Music"))
        time.sleep(12)
        shot("music")
        # The section buttons are drawn as one picture: Podcasts is the last quarter of it, under the search field.
        sh("input tap 900 520")
        time.sleep(10)
        shot("podcasts")
        check("Settings opens", tap("Settings"))
        time.sleep(4)
        shot("settings")
    check("still running after the menus", bool(sh("pidof " + PKG).strip()))
if PART in ("", "ahead") and KIND == "tv":
    # Stand-in clips (what a debrid addon sends when a file isn't ready) are skipped, and the next episode is got ready
    # while Up Next shows. Only https sources are looked at ahead of time, so the test addon's certificate is trusted first.
    text += log()
    stop()
    trust()
    adb("logcat", "-c")
    start("--es open_show cdt3 --es open_type series --es open_name Ahead")
    time.sleep(15)
    shot("ahead-detail")
    check("the stand-in isn't known yet when Play is pressed", "a stand-in clip" not in log())
    sh("input keyevent KEYCODE_DPAD_CENTER")
    # (On a slow machine the player finds out first, and the look ahead of time is given up.)
    wait("the stand-in clip is noticed", r"a stand-in clip of \d+ KB, not the file|starting source 2/2 720p", 60)
    known = len(re.findall("a stand-in clip", log()))
    wait("the real file starts instead", r"starting source 2/2 720p.*", 20)
    wait("its picture runs", r"picture running.*", 240)
    check("nothing of the stand-in counts as watched", (library().get("cdt3", {}).get("state", {}).get("timesWatched") or 0) == 0)

    def asked(what):
        return [float(l.split()[1]) for l in open("addon.log") if l.startswith("at ") and what in l]

    wait("Up Next gets episode 2 ready", r"next episode: 2 sources, 2 to try", 150)
    time.sleep(3)
    shot("up-next")
    check("episode 2's stand-in is found while Up Next shows", len(re.findall("a stand-in clip", log())) > known)
    end = time.time() + 60
    while time.time() < end and len(re.findall(r"starting source 2/2 720p", log())) < 2:
        time.sleep(1)
    check("episode 2 starts with the real file", len(re.findall(r"starting source 2/2 720p", log())) >= 2)
    check("episode 2's stand-in never reached the player", len(re.findall(r"starting source 1/2", log())) <= 1)
    check("episode 2's sources were asked for once", len(asked("/stream/series/cdt3:1:2")) == 1, asked("/stream/series/cdt3:1:2"))
    end = time.time() + 180
    while time.time() < end and len(re.findall(r"next episode: 2 sources", log())) < 2:
        time.sleep(2)
    check("Up Next gets episode 3 ready", len(re.findall(r"next episode: 2 sources", log())) >= 2)
    # (Episode 1 tried its best source too, before that turned out to be a stand-in.)
    end = time.time() + 90
    while time.time() < end and len(re.findall(r"starting source 1/2 1080p", log())) < 2:
        time.sleep(1)
    check("episode 3 starts with its best source", len(re.findall(r"starting source 1/2 1080p", log())) >= 2)
    time.sleep(10)
    shot("episode-3")
    stream, file = asked("/stream/series/cdt3:1:3"), asked("/ahead/3/1080p.mp4")
    lines = log().splitlines()
    print("\n".join(l for l in lines if re.search(r"starting source|next episode:|stand-in|end-file|picture running|a source didn't|CodioTiming", l)))
    began = [l for l in lines if "starting source 1/2 1080p" in l][1:2]
    check("episode 3's sources were asked for once", len(stream) == 1, stream)
    # (The emulator's clock is the machine's, but may be in another time zone: only minutes and seconds are compared.)
    m = re.search(r"\d\d:(\d\d):(\d\d\.\d+)", began[0]) if began else None
    ahead = ((int(m.group(1)) * 60 + float(m.group(2))) - file[0]) % 3600 if m and file else -1
    check("episode 3's file was fetched before it started", 1 < ahead < 60, "%.1f s before" % ahead)
    check("still running after the episodes", bool(sh("pidof " + PKG).strip()))
if PART in ("", "spot") and KIND == "tv":
    # A spot saved with another, longer file: 500 s into a file of 75 s. Going on from there would end it at once.
    text += log()
    stop()
    trust()
    items = half_watched(("cdt4", 500000, 600000), ("cdt5", 500000, 600000), ("cdt6", 40000, 75000), ("cdt7", 500000, 600000))
    for show, wait_for in (("cdt4", "known before Play"), ("cdt5", "known after Play"), ("cdt6", "a good spot"), ("cdt7", "watched to the end")):
        print("---", show, wait_for)
        stop()
        put_library(items)
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Spot" % show)
        time.sleep(15)
        shot(show + "-detail")
        known = "start of the file kept (75s long)" in log()
        check("the file's length is " + ("not known yet" if show == "cdt5" else "known") + " when Play is pressed", known != (show == "cdt5"))
        sh("input keyevent KEYCODE_DPAD_CENTER")
        if show == "cdt6":
            wait("a good spot is gone on from", r"starting source 1/1 1080p from 40s", 30)
        else:
            wait("the spot past the end is noticed", r"the saved spot \(500s\) is past the end of this file", 60)
            wait("the video starts from the beginning", r"starting source 1/1 1080p\s*\n", 20)
        if wait("its picture runs", r"picture running.*", 240):
            time.sleep(12)
            shot(show + "-playing")
            check("it plays on", "end-file: eof" not in log())
            if show == "cdt7":
                end = time.time() + 120
                while time.time() < end and len(re.findall(r"starting source 1/1 1080p", log())) < 2:
                    time.sleep(2)
                time.sleep(5)
                state = library().get(show, {}).get("state", {})
                check("the episode counts as watched", state.get("timesWatched") == 1, state)
                check("the show moves to the next episode", state.get("video_id") == "cdt7:1:2" and (state.get("timeOffset") or 0) < 60000, state.get("video_id"))
            # Back leaves the video, and the spot is saved.
            sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
            time.sleep(6)
            state = library().get(show, {}).get("state", {})
            at = state.get("timeOffset") or 0
            check("the spot saved now is a real one", (40000 if show == "cdt6" else 1000) < at < 75000, state)
            check("with the file's own length", abs((state.get("duration") or 0) - 75000) < 1500, state.get("duration"))
            if show != "cdt7":
                check("not watched yet", state.get("timesWatched") == 0)
        print("\n".join(l for l in log().splitlines() if re.search(r"starting source|saved spot|end-file|picture running|a source didn't|CodioTiming", l)))
        text += log()
if PART in ("", "early", "early-http", "resume", "resume-ab") and KIND == "tv":
    # Half watched, and Play is pressed as soon as the page is there: the file's start is only just being fetched.
    text += log()
    stop()
    trust()
    items = half_watched(("cdt6", 40000, 75000), ("cdt8", 40000, 75000), ("cdt9", 40000, 75000), ("cdt0", 40000, 75000))

    def asked(what):
        return [l for l in open("addon.log") if l.startswith("at ") and what in l]

    # (cdt6 comes from a fast server, and first: the emulator's first video takes long to show a picture.)
    # (then with the page open for a while before Play, and from the beginning)
    # ("resume": one of them over and over, to compare two versions)
    for show, how in [("cdt6", "early")] + [("cdt8", "later")] * 10 if PART.startswith("resume") else [(s, "early") for s in ("cdt6", "cdt8", "cdt9", "cdt8", "cdt0", "cdt0")] + [
            (s, how) for how in ("later", "beginning") for s in ("cdt6", "cdt8", "cdt9", "cdt0")]:
        print("---", show, how)
        stop()
        fresh = how == "beginning"
        if PART == "resume-ab" and show == "cdt8":
            # The live version and the new one in turn, on one machine.
            turn = not globals().get("turn", False)
            install_from("test-build/live" if turn else None)
        put_library({k: v for k, v in items.items() if not fresh or k != show})
        adb("logcat", "-c")
        before = len(asked("/spot/" + show))
        start("--es open_show %s --es open_type series --es open_name Spot" % show)
        end = time.time() + 30
        while time.time() < end and len(asked("/spot/" + show)) == before:
            time.sleep(0.1)
        if how == "later":
            time.sleep(15)
        early = "start of the file kept" not in log()
        sh("input keyevent KEYCODE_DPAD_CENTER")
        if show != "cdt6" and how == "early":
            check("Play is pressed before the file's start is here", early)
        wait("it starts at the right spot", r"starting source 1/1 1080p" + ("\\s" if fresh else " from 40s"), 30)
        if wait("its picture runs", r"picture running (\d+) ms after open", 240):
            print("START", show, how, re.search(r"picture running (\d+) ms", log()).group(1), "ms")
            time.sleep(12)
            shot("early-" + show)
            check("it plays on", "end-file: eof" not in log() and "picture running" in log())
            sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
            time.sleep(6)
            state = library().get(show, {}).get("state", {})
            check("the new spot is saved", (5000 if fresh else 45000) < (state.get("timeOffset") or 0) < 75000, state.get("timeOffset"))
        print("\n".join(l for l in log().splitlines() if re.search(r"starting source|end-file|picture running|a source didn't|CodioTiming", l)))
        text += log()
    check("the connection broke off in between", PART.startswith("resume") or "broken off" in open("addon.log").read())

    # On Home: the half watched title keeps focus for a moment, and its sources are looked up.
    print("--- Home")
    stop()
    put_library(half_watched(("cdt8", 40000, 75000)))
    adb("logcat", "-c")
    before = len(asked("/stream/series/cdt8:1:1"))
    start()
    time.sleep(15)
    keys("DOWN")
    time.sleep(6)
    shot("early-home")
    check("Home looks up the half watched title's sources", len(asked("/stream/series/cdt8:1:1")) > before)
    keys("RIGHT", "LEFT", "UP", "DOWN")
    time.sleep(3)
    check("still running on Home", bool(sh("pidof " + PKG).strip()))
    sh("input keyevent KEYCODE_DPAD_CENTER")
    time.sleep(10)
    shot("early-home-ok")
    text += log()
    stop()
if PART in ("", "jump") and KIND == "tv":
    # Jumps: what was just played and what comes next is still here, 5 minutes away isn't.
    text += log()
    stop()
    trust()
    adb("logcat", "-c")

    def asked(what):
        return [l for l in open("addon.log") if l.startswith("at ") and what in l]

    start("--es open_show cdtj --es open_type series --es open_name Film")
    time.sleep(15)
    sh("input keyevent KEYCODE_DPAD_CENTER")
    wait("the film starts", r"starting source 1/1 1080p", 30)
    wait("its picture runs", r"picture running.*", 240)
    memory("at the start of the film")
    time.sleep(30)
    memory("after 30 s")
    for what, key, times, by in (("10 s back", "DPAD_LEFT", 1, r"-(?:9|1[01])"), ("10 s forward", "DPAD_RIGHT", 1, r"(?:9|1[01])"),
                                 ("5 minutes forward", "MEDIA_FAST_FORWARD", 15, r"(?:29\d|30\d)"), ("10 s back there", "DPAD_LEFT", 1, r"-(?:9|1[01])"),
                                 ("5 minutes back", "MEDIA_REWIND", 15, r"-(?:29\d|30\d)")):
        before, lines = len(asked("/film/cdtj")), len(re.findall("jump by %ss" % by, log()))
        opened = log().count("feed: new download")
        sh("input keyevent " + " ".join(["KEYCODE_" + key] * times))
        end, found = time.time() + 60, []
        while time.time() < end and len(found) <= lines:
            time.sleep(1)
            found = re.findall(r"jump by %ss: going on after \d+ ms" % by, log())
        check(what, len(found) > lines, found[-1] if len(found) > lines else "not seen in 60 s")
        time.sleep(8)
        shot("jump-" + what.replace(" ", "-"))
        print("requests to the server for it:", len(asked("/film/cdtj")) - before)
        if what == "10 s back there":
            stepped = len(asked("/film/cdtj")) - before
            anew = log().count("feed: new download") - opened
        memory("after " + what)
    time.sleep(40)
    memory("40 s later")
    print("feed downloads:", len(re.findall("feed: new download", log())))
    check("the shared read-ahead is used", "feed: new download" in log())
    # (10 s back right after the long jump is about 4 MB before the place it landed on.)
    # (VLC doesn't always ask for that: then the jump needs no request. Since 1.32.8 it is fetched before anybody asks.)
    # What counts: the read-ahead goes on, it isn't thrown away for a new download from the earlier place.
    check("a step back keeps the read-ahead", anew == 0, "%d new downloads, %d requests, added when asked for: %s"
          % (anew, stepped, "feed: a step back" in log()))
    check("it still plays", "end-file" not in log() and len(re.findall("starting source", log())) == 1)
    print("\n".join(l for l in log().splitlines() if re.search(r"starting source|end-file|picture running|feed:|jump by|stutter|CodioTiming", l)))

    sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
    time.sleep(10)
    memory("after leaving the player")
    print("--- cut off")
    text += log()
    stop()
    adb("logcat", "-c")
    start("--es open_show cdtx --es open_type series --es open_name Film")
    time.sleep(15)
    sh("input keyevent KEYCODE_DPAD_CENTER")
    wait("the file that is cut off starts", r"starting source 1/2 1080p", 30)
    wait("the lost connection is tried again", r"feed: connection lost.*", 60)
    wait("the other source takes over where it ended", r"starting source \d/\d 720p from [34]\ds", 150)
    time.sleep(12)
    shot("cut-off")
    print("\n".join(l for l in log().splitlines() if re.search(r"starting source|end-file|picture running|feed:|to try|stutter", l)))
    text += log()
    stop()
if PART in ("", "end") and KIND == "tv":
    # An episode's last minutes: Up Next has the next one's file started, and jumps in this one still go on through the read-ahead.
    trust()
    # (At 3 Mbit/s all the rest of the episode is here by then; at 16 the download still runs.)
    for show, at, length in (("cdtk", 225, 300), ("cdte", 640, 720)):
        print("---", show)
        text += log()
        stop()
        put_library(half_watched((show, at * 1000, length * 1000)))
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Last" % show)
        time.sleep(15)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        wait("the episode goes on near its end", r"starting source 1/1 1080p from %ds" % at, 30)
        wait("its picture runs", r"picture running.*", 240)
        wait("Up Next gets the next episode ready", r"next episode: 1 sources, 1 to try", 150)
        wait("the next episode's file is started", r"start of the file kept \(75s long\)", 20)
        for what, key, times, by in (("10 s back near the end", "DPAD_LEFT", 1, r"-(?:9|1[01])"), ("2 minutes back near the end", "MEDIA_REWIND", 6, r"-(?:11\d|12\d)")):
            lines, feeds = len(re.findall("jump by %ss" % by, log())), log().count("feed: new download")
            sh("input keyevent " + " ".join(["KEYCODE_" + key] * times))
            end, found = time.time() + 60, []
            while time.time() < end and len(found) <= lines:
                time.sleep(1)
                found = re.findall(r"jump by %ss: going on after \d+ ms" % by, log())
            check(what, len(found) > lines, found[-1] if len(found) > lines else "not seen in 60 s")
            if times > 1:
                check("the long jump goes through the read-ahead", log().count("feed: new download") > feeds)
                time.sleep(15)
            shot(show + "-" + what.replace(" ", "-"))
        check("the episode still plays", "end-file" not in log() and len(re.findall("starting source", log())) == 1)
        # Back to its end.
        sh("input keyevent " + " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 5))
        end = time.time() + 150
        while time.time() < end and len(re.findall("starting source 1/1 1080p", log())) < 2:
            time.sleep(1)
        check("the next episode starts", len(re.findall("starting source 1/1 1080p", log())) == 2)
        end = time.time() + 60
        while time.time() < end and len(re.findall("picture running", log())) < 2:
            time.sleep(1)
        check("the next episode's picture runs", len(re.findall("picture running", log())) >= 2)
        time.sleep(12)
        shot(show + "-next-episode")
        sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
        time.sleep(6)
        state = library().get(show, {}).get("state", {})
        check("the next episode is the one kept", state.get("video_id") == show + ":1:2" and 5000 < (state.get("timeOffset") or 0) < 60000, state)
        check("still running after the last minutes", bool(sh("pidof " + PKG).strip()))
        print("\n".join(l for l in log().splitlines() if re.search(r"starting source|end-file|picture running|feed|jump by|stutter|next episode:|a source didn't|CodioTiming", l)))
        text += log()
        stop()
def still():
    """The picture doesn't move."""
    a, b = (subprocess.run(["adb", "exec-out", "screencap"], capture_output=True, timeout=60).stdout for _ in range(2) if not time.sleep(2))
    return a == b


def moves_again(seconds):
    end = time.time() + seconds
    while time.time() < end:
        if not still():
            return True
    return False


def sound():
    """Codio's own sound is running."""
    uid = sh("stat -c %u " + DATA).strip()
    found = re.findall(r".*u/pid:.*", sh("dumpsys audio"))
    if any(re.search(r"u/pid:%s/\d+ (-- )?state:started" % uid, l) for l in found):
        return True
    print("no sound of", uid, "in", found)
    return False


def seen(what):
    return [l for l in adb("logcat", "-d", "-v", "time", "-s", "CodioPlay", "CodioDV", "CodioTiming", "CodioVlc", "CodioSubs", "ActivityManager").splitlines() if re.search(what, l)]


def show_lines(what="TESTLOAD|starting source|end-file|feed|jump by|stutter|proxy GET|stats 10s|a source|to try|stopped|picture running", most=9000):
    print("\n".join(l for l in log().splitlines() if re.search(what, l))[-most:])


STILL = r"the start came to a standstill: [^\n]*"
if PART in ("still", "still-http") and KIND == "tv":
    # A start that comes to a standstill is opened again after 8 s; one that is only slow is left alone.
    text += log()
    stop()
    trust()
    shows = ("cdt6", "cdtu", "cdtv", "cdtw", "cdt8", "cdt9", "cdt0", "cdtra", "cdtrb", "cdtrc", "cdtrd")
    items = half_watched(*((s, 40000, 75000) for s in shows))
    runs = [(s, "early") for s in shows] + [("cdtu", "early")] * 3 + [("cdtu", "away"), ("cdtv", "away"), ("cdt8", "away")] + [(s, "early") for s in shows[2:]]
    for n, (show, how) in enumerate(runs):
        print("---", n, show, how)
        stop()
        put_library(items)
        fresh_log()
        start("--es open_show %s --es open_type series --es open_name Spot" % show)
        time.sleep(4)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        if how == "away":
            # (The loading screen takes no pause. Leaving Codio pauses the player.)
            wait("it opens", r"video output up", 60)
            sh("input keyevent KEYCODE_HOME")
            time.sleep(14)
            check("nothing is opened again while Codio is away", not re.search(STILL, log()) and len(re.findall("loadfile #", log())) == 1)
            start()
            time.sleep(12)
            shot("still-away-%d" % n)
            print("\n".join(x for x in log().splitlines() if re.search(r"starting source|end-file|CodioTiming|standstill|loadfile|libVLC hangs", x)))
            continue
        if wait("its picture runs", r"picture running (\d+) ms after open", 240):
            time.sleep(6)
        l = log()
        opens, stills = len(re.findall("loadfile #", l)), re.findall(STILL, l)
        ran = re.search(r"picture running (\d+) ms", l)
        print("START", n, show, how, ran.group(1) if ran else "never", "ms,", opens, "opens,", stills)
        up = re.search(r"video output up (\d+) ms", l)
        if show == "cdtu" and up and int(up.group(1)) > 8000:
            print("(the player hadn't got as far as its video output when the server went silent: not a case for the rule)")
        elif show == "cdtu":
            check("the standstill was noticed, once", len(stills) == 1 and opens == 2)
        elif show == "cdtw" and PART == "still-http":
            print("(over http nobody can tell that server from one that has stopped)")
        else:
            check("a slow start is left alone", not stills and opens == 1)
        where = [float(x) for x in re.findall(r"loadfile #\d+ from ([\d.]+)s", l)]
        check("always from the same spot", len(where) == opens and set(where) == {40.0}, where)
        print("\n".join(x for x in l.splitlines() if re.search(r"starting source|end-file|a source didn't|CodioTiming|standstill|loadfile|libVLC hangs", x)))
    text += log()
    stop()
if PART in ("lost", "lost-play") and KIND == "tv":
    # A title page is opened over and over: do its details always arrive? The packets tell where a request went that didn't.
    # (lost-play: each time Codio is stopped in the middle of a video before it.)
    text += log()
    stop()
    trust()
    began, n, bad = time.time(), 0, {}
    print("tcpdump:", sh("which tcpdump").strip())
    versions = ["test-build/live", None]
    count = {v: 0 for v in versions}
    while time.time() - began < 40 * 60:
        version = versions[n // 25 % 2]
        if n % 25 == 0:
            stop()
            install_from(version)
        n += 1
        count[version] += 1
        stop()
        fresh_log()
        asked = open("addon.log").read().count("/meta/series/cdt6")
        sh("rm -f /data/local/tmp/net.pcap; (tcpdump -i any -s 200 -w /data/local/tmp/net.pcap tcp port 8000 >/dev/null 2>&1 &) ; sleep 0.3")
        start("--es open_show cdt6 --es open_type series --es open_name Spot")
        end = time.time() + 9
        while time.time() < end and open("addon.log").read().count("/meta/series/cdt6") == asked:
            time.sleep(0.2)
        came = open("addon.log").read().count("/meta/series/cdt6") > asked
        sh("sleep 0.5; pkill tcpdump; sleep 0.2")
        if not came or "failed: java.net" in log():
            bad.setdefault(version, []).append(n)
            print("LOST", n, version or "new", "server asked:", came)
            print("\n".join("PACKET " + x for x in sh("tcpdump -n -tt -r /data/local/tmp/net.pcap 2>/dev/null | head -60").splitlines()))
            print("\n".join("LINE " + x for x in log().splitlines() if re.search(r"Codio|ConnectivityService|NetworkMonitor|WifiService|netd|Displayed", x))[:9000])
        if PART == "lost-play" and came:
            sh("input keyevent KEYCODE_DPAD_CENTER")
            end = time.time() + (150 if n == 1 else 20)
            while time.time() < end and "picture running" not in log():
                time.sleep(0.5)
            time.sleep(2)
    print("LOST in all:", {v or "new": "%d of %d" % (len(bad.get(v, [])), count[v]) for v in versions}, bad)
    stop()
if PART in ("switch", "switch-http") and KIND == "tv":
    # The source stops sending and the other one takes over in the player that is still open, again and again: does every
    # start get going?
    text += log()
    stop()
    trust()
    began, n, moved, slowest, bad = time.time(), 0, 0, 0, 0
    while time.time() - began < 38 * 60:
        n += 1
        stop()
        put_library(half_watched(("cdtl", (200 + n % 40 * 4) * 1000, 720000)))
        fresh_log()
        start("--es open_show cdtl --es open_type series --es open_name Switch")
        time.sleep(3)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        end = time.time() + (300 if n == 1 else 150)
        while time.time() < end and not re.search(r"starting source \d/\d 720p.*picture running", log(), re.S):
            time.sleep(1)
        time.sleep(2)
        l = log()
        runs, opens, stills = [int(x) for x in re.findall(r"picture running (\d+) ms", l)], len(re.findall("loadfile #", l)), re.findall(STILL, l)
        moved += re.search(r"starting source \d/\d 720p", l) is not None
        slowest = max([slowest] + runs[n == 1:])
        print("SWITCH", n, "pictures after", runs, "ms,", opens, "opens", stills, flush=True)
        if stills or opens != 2 or len(runs) != 2 or re.search("libVLC hangs|didn't start", l):
            bad += 1
            shot("switch-%d" % n)
            print("\n".join(x for x in l.splitlines() if re.search(r"CodioPlay|CodioTiming|CodioVlc|standstill", x)))
            text += l
    print("SWITCHES %d of %d starts moved, slowest picture %d ms, %d odd" % (moved, n, slowest, bad))
    check("the other source takes over every time", moved == n and n > 5)
    stop()
if PART in ("hang", "hang-http", "hang-vlc", "hang-back") and KIND == "tv":
    # Two jumps close together, over and over: how often does the player stop for good, and what gets it going again?
    # (hang-vlc: with everything VLC says, for the first time it stops. hang-back: Back is pressed then, and another video opened.)
    text += log()
    stop()
    trust()
    unlock('<string name="subs_auto">on</string>')  # subtitles have to come back too
    jumps, stops = 0, []
    if PART == "hang-vlc":
        adb("logcat", "-G", "64M")
    HELP = r"The player stopped after a jump[^.]*|libVLC hangs"

    def stamp(l):
        return sum(float(x) * y for x, y in zip(re.search(r"(\d\d):(\d\d):(\d\d\.\d+)", l).groups(), (3600, 60, 1)))

    for go, (show, at, length) in enumerate((("cdtj", 300, 720), ("cdte", 640, 720)) * 2):
        text += "" if PART == "hang-vlc" else log()
        stop()
        put_library(half_watched((show, at * 1000, length * 1000)))
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Last" % show, *(["--es vlc_opts --verbose=3"] if PART == "hang-vlc" else []))
        time.sleep(15)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        wait("its picture runs", r"picture running.*", 240)
        time.sleep(50 if show == "cdte" else 10)  # (cdte: Up Next is there then)
        memory("at the start")
        print("sound:", sound())
        back = True
        for n in range(30):
            helped = len(seen(HELP))
            key, times = ("REWIND", 6) if n % 2 == 0 else ("FAST_FORWARD", 5)
            sh("input keyevent KEYCODE_DPAD_LEFT; sleep 1.6; input keyevent " + " ".join(["KEYCODE_MEDIA_" + key] * times))
            jumps += 1
            jumped = time.time()
            # The picture tells, once the controls are gone. Until then the log does.
            time.sleep(6)
            help = seen(HELP)[helped:]
            if not help and not (still() and still()):
                continue
            while not help and time.time() < jumped + 40:
                time.sleep(0.5)
                help = seen(HELP)[helped:]
            before = [l for l in seen("going on after") if not help or stamp(l) < stamp(help[0])][-1]
            if PART == "hang-back" and help and go % 2:
                sh("input keyevent KEYCODE_HOME")
                print("STOPPED", show, n + 1, "Home about %.1f s after the jump" % (time.time() - jumped))
                stops.append("%s after %d jumps, Home" % (show, n + 1))
                time.sleep(12)
                start()
                time.sleep(20)
                shot("home-back-%s-%d" % (show, go))
                if still():  # (paused by Home)
                    sh("input keyevent KEYCODE_DPAD_CENTER; sleep 1; input keyevent KEYCODE_DPAD_CENTER")
                    time.sleep(8)
                ran = [l for l in seen("picture running") if stamp(l) > stamp(help[0])]
                check("Codio's screen goes on after Home", moves_again(40))
                check("the video has a picture after Home", bool(ran) and sound())
                shot("home-playing-%s-%d" % (show, go))
                print("\n".join(seen("TESTLOAD|stopped after|libVLC|new player|old player|starting source|loadfile|picture running|stats 10s|ANR")[-16:]))
                break
            if PART == "hang-back" and help:
                sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
                at_back = len(seen("starting source|picture running"))
                print("STOPPED", show, n + 1, "Back about %.1f s after the jump" % (time.time() - jumped))
                for n in range(12):  # (a picture a second: the player is replaced meanwhile)
                    shot("back-%s-%d-%02d" % (show, go, n))
                    time.sleep(0.4)
                print("new player before the other video:", len([l for l in seen("libVLC hangs") if stamp(l) > stamp(help[0])]))
                check("nothing starts by itself after Back", len(seen("starting source|picture running")) == at_back)
                print("a sound output still open:", sound())
                stops.append("%s after %d jumps, Back" % (show, n + 1))
                start("--es open_show cdt6 --es open_type series --es open_name Spot")
                time.sleep(12)
                shot("other-%s-%d" % (show, go))
                sh("input keyevent KEYCODE_DPAD_CENTER")
                print("OK pressed for the other video")
                end = time.time() + 60
                ran = []
                while time.time() < end and not ran:
                    time.sleep(1)
                    ran = [l for l in seen("picture running") if stamp(l) > stamp(help[0])]
                check("the other video plays", bool(ran), "%.1f s after the freeze was noticed" % (stamp(ran[0]) - stamp(help[0])) if ran else "")
                time.sleep(8)
                for a, b in zip(seen("starting source 1/1 1080p$|starting source 1/1 1080p from")[-1:], ran):
                    print("the other video took %.1f s" % (stamp(b) - stamp(a)))
                check("its picture moves", moves_again(20))
                check("with sound", sound())
                shot("other-playing-%s-%d" % (show, go))
                print("\n".join(seen("TESTLOAD|stopped after|libVLC|new player|old player|starting source|loadfile|picture running|ANR")[-12:]))
                break
            time.sleep(35)
            help = seen(HELP)[helped:]
            ran = [l for l in seen("picture running") if help and stamp(l) > stamp(help[0])]
            back = bool(ran) if help else moves_again(30)
            stops.append("%s after %d jumps: %s, %s" % (show, n + 1, " + ".join(re.search(HELP, l).group(0) for l in help) or "nothing done",
                         "picture %.1f s after the jump" % (stamp(ran[-1]) - stamp(before)) if ran else "no new picture"))
            print("STOPPED", stops[-1], flush=True)
            if help and not ran:
                # Where every thread of the app is.
                sh("rm -f /data/anr/*; kill -3 $(pidof %s)" % PKG)
                time.sleep(6)
                trace = sh("cat /data/anr/*")
                for part in trace.split("\n\n"):
                    if re.match(r'"(main|codio-vlc.*|codio.*|Vlc.*)"', part.strip()):
                        print("THREAD\n" + part.strip()[:3500])
            print("\n".join(seen("TESTLOAD|stopped after|libVLC|new player|old player|going on after|picture running|starting source|loadfile|stats 10s|subtitles on|ANR")[-14:]))
            shot("stopped-%s-%d-%d" % (show, go, n))
            if back:
                check("after it: the picture moves", moves_again(20))
                check("after it: sound", sound())
                check("after it: subtitles are on again", len(re.findall("addon subtitles on", "\n".join(seen("addon subtitles on")))) >= 2)
                state = library().get(show, {}).get("state", {})
                print("spot in the library", state.get("timeOffset"))
            memory("after it")
            if PART == "hang-vlc":
                l = [re.sub(r"(https?://)\S+", r"\1...", x) for x in log().splitlines()]
                k = next((i for i, x in enumerate(l) if re.search(HELP, x)), len(l))
                print("VLC BEFORE\n" + "\n".join([x for x in l[:k] if "input keyevent" not in x and "CodioUi" not in x][-250:]) + "\nVLC AFTER\n" + "\n".join(l[k:k + 400]) + "\nVLC END")
                break
            if not back:
                break
        check("no jump leaves the picture still for good: %s, time %d" % (show, go + 1), back, "%d jumps" % (n + 1))
        memory("at the end")
        if PART != "hang-vlc":
            show_lines()
        elif stops:
            break
    print("SAVED: flushed just before waiting:", text.count("flushed just before") + log().count("flushed just before"))
    print("STOPS: %d in %d jumps\n%s" % (len(stops), jumps, "\n".join(stops)))
    text += "" if PART == "hang-vlc" else log()
    stop()
MEDIA = r"mediaserver|media\.|android\.hardware\.media|audioserver|surfaceflinger|android\.hardware\.graphics"


def media_service(when):
    """What Android's own media processes hold: open files, threads, memory, and the decoders given out."""
    print("MEDIA", when)
    for l in sh("ps -A -o PID,NAME").splitlines():
        pid, _, name = l.strip().partition(" ")
        if not re.search(MEDIA, name) and name.strip() != PKG:
            continue
        files = sh("ls -l /proc/%s/fd" % pid)
        print("MEDIA  %-48s pid %-6s files %-5d (ashmem/dmabuf/sync %d) threads %-4d %s kB" % (
            name.strip()[-48:], pid, len(files.splitlines()) - 1, len(re.findall("ashmem|dmabuf|sync_file|goldfish|ion", files)),
            len(sh("ls /proc/%s/task" % pid).split()), (re.findall(r"VmRSS:\s+(\d+)", sh("cat /proc/%s/status" % pid)) or ["?"])[0]))
    held = sh("dumpsys media.resource_manager").split("Events logs")[0]  # (the log names every decoder there ever was)
    print("MEDIA  decoders given out:", len(re.findall(r"(?i)(?:non-)?secure-codec", held)), "clients:", len(re.findall(r"Id: ", held)))
    print("MEDIA  " + "\nMEDIA  ".join(l for l in held.splitlines()[:40] if l.strip()))


if PART == "leak":
    # Does Android's media service keep something of every video? 30 starts and stops, then 30 double jumps, then Codio is closed.
    text += log()
    stop()
    trust()
    media_service("before Codio")
    put_library(half_watched(("cdtj", 300000, 720000), ("cdt6", 20000, 75000)))
    adb("logcat", "-G", "16M")
    adb("logcat", "-c")
    start()

    def play(show, most=60):
        before = len(seen("picture running"))
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(6)
        if KIND == "phone":
            tap("(?:Play|Resume|Continue)[^\"]*E1")
        else:
            keys("CENTER")
        end = time.time() + most
        while time.time() < end and len(seen("picture running")) <= before:
            time.sleep(0.5)
        return len(seen("picture running")) > before

    play("cdtj", 300)  # (the emulator's first video ever takes long)
    time.sleep(8)
    sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK")
    time.sleep(10)
    media_service("after 1 video")
    failed = 0
    for n in range(30):
        failed += not play(("cdt6", "cdtj")[n % 2])
        time.sleep((6, 1.5, 3)[n % 3])
        sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK")
        time.sleep(2)
        if n % 10 == 9:
            time.sleep(8)
            media_service("after %d starts" % (n + 1))
    check("every start played", failed == 0, failed)
    print("HUNG after Back or at a start:", len(seen("libVLC hangs")), "ended after all:", len(seen("ended after all")))
    if KIND == "tv":
        play("cdtj")
        time.sleep(8)
        media_service("while playing")
        for n in range(30):
            key, times = ("REWIND", 6) if n % 2 == 0 else ("FAST_FORWARD", 5)
            sh("input keyevent KEYCODE_DPAD_LEFT; sleep 1.6; input keyevent " + " ".join(["KEYCODE_MEDIA_" + key] * times))
            time.sleep(6)
        time.sleep(30)
        media_service("after 30 double jumps, still playing")
        sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK")
        time.sleep(15)
        media_service("after 30 double jumps and Back")
        print("HUNG in all:", len(seen("libVLC hangs")), "stopped after a jump:", len(seen("The player stopped")))
    stop()
    time.sleep(10)
    media_service("after Codio was closed")
    start()
    time.sleep(15)
    check("a video plays afterwards", play("cdtj", 120))
    stop()
if PART == "stuck" and KIND == "tv":
    # Android's media service doesn't answer: Codio opens all the same, says so once, and plays again when it's back.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000)))
    start("--es open_show cdtj --es open_type series --es open_name Film")
    time.sleep(15)
    keys("CENTER")
    wait("a video plays first", r"picture running.*", 300)
    stop()
    servers = sh("pidof mediaserver media.codec media.swcodec").split()
    print("stopping", servers, sh("kill -STOP " + " ".join(servers)))
    adb("logcat", "-c")
    t0 = time.time()
    start()
    print("opened in %.1f s" % (time.time() - t0))
    for n in range(12):
        shot("stuck-open-%02d" % n)
        time.sleep(1)
    a = shot("stuck-before-keys")
    keys("DOWN")
    for n in range(14):  # (it gets the half watched title's sources ready then, and says it for 3.5 s)
        shot("stuck-focus-%02d" % n)
    keys("RIGHT", "RIGHT")
    time.sleep(2)
    shot("stuck-after-keys")
    check("the process lives", bool(sh("pidof " + PKG).strip()))
    start("--es open_show cdtj --es open_type series --es open_name Film")
    for n in range(12):  # (it says so when it gets the page's sources ready)
        shot("stuck-page-%02d" % n)
        time.sleep(0.5)
    shot("stuck-page")
    keys("CENTER")
    for n in range(8):
        time.sleep(4)
        shot("stuck-play-%02d" % n)
    sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
    for n in range(4):
        time.sleep(3)
        shot("stuck-back-%02d" % n)
    show_lines("answer|libVLC|new player|starting source|did not start|capability|Dolby|loadfile|ANR|not responding|hangs")
    print("continuing", sh("kill -CONT " + " ".join(servers)))
    time.sleep(10)
    shot("stuck-continued")
    before = len(seen("picture running"))
    start("--es open_show cdtj --es open_type series --es open_name Film")
    time.sleep(10)
    keys("CENTER")
    end = time.time() + 90
    while time.time() < end and len(seen("picture running")) <= before:
        time.sleep(1)
    check("it plays again without closing Codio", len(seen("picture running")) > before)
    check("the picture moves", moves_again(20))
    shot("stuck-playing")
    print("said so:", len(seen("doesn't answer")), "times")
    show_lines("answer|libVLC|new player|starting source|did not start|picture running|loadfile|ANR|not responding|hangs")
    text += log()
    stop()
def threads(what):
    """Where every thread of the app is, the player's own included."""
    pid = sh("pidof " + PKG).split()[0]
    for part in sh("debuggerd -b %s 2>&1" % pid).split("\n\n"):
        if re.search(what, part) or "couldn't" in part or "rror" in part[:80]:
            print("THREAD\n" + "\n".join(part.strip().splitlines()[:22]))


if PART in ("kill", "kill-avc") and KIND == "tv":
    # A 4K HEVC video goes on for 7 s, Back, and Codio is closed by force 3 s later: 20 times. What does Android's media service keep?
    text += log()
    stop()
    trust()
    media_service("before Codio")
    put_library(half_watched(("cdtq", 60000, 300000), ("cdtj", 300000, 720000)))
    show = "cdtq" if PART == "kill" else "cdtj"  # (the emulator has no decoder of its own for HEVC)
    ran = 0
    for n in range(21):
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(9)
        keys("CENTER")
        end = time.time() + (300 if n == 0 else 40)
        while time.time() < end and not seen("picture running"):
            time.sleep(0.5)
        ran += bool(seen("picture running"))
        time.sleep(7)
        if n in (0, 10):
            shot("kill-%02d" % n)
            show_lines("playing |picture running|starting source|stats 10s|hangs")
            media_service("while playing, time %d" % (n + 1))
        sh("input keyevent KEYCODE_BACK; sleep 0.5; input keyevent KEYCODE_BACK")
        time.sleep(3)
        stop()
        time.sleep(2)
        if n % 5 == 0:
            media_service("after %d times" % (n + 1))
    check("the video ran every time", ran == 21, ran)
    time.sleep(20)
    media_service("at the end")
if PART == "backs" and KIND == "tv":
    # Back right after the picture is there: how often does VLC get stuck in its stop, and what does it hold on to?
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000), ("cdt6", 20000, 75000)))
    adb("logcat", "-G", "16M")
    adb("logcat", "-c")
    start()
    stuck, failed, dumped = 0, 0, False
    for n in range(71):
        show = ("cdtj", "cdt6")[n % 2]
        before = len(seen("picture running"))
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(5)
        keys("CENTER")
        end = time.time() + (300 if n == 0 else 30)
        while time.time() < end and len(seen("picture running")) <= before:
            time.sleep(0.2)
        played = len(seen("picture running")) > before
        if not played and n:
            failed += 1
            print("NOTHING PLAYED", n)
            shot("backs-nothing-%02d" % n)
        if n % 3 == 1:
            sh("input keyevent " + " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 3))
        time.sleep((0, 1, 2, 0.5)[n % 4])
        sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK")
        # (1.32.2 only notices when the next video is opened: the threads tell for both)
        time.sleep(6.5)
        hung = len(seen("libVLC hangs"))
        if n and (hung > stuck or n % 10 == 0):
            print("BACKS", n, "stuck so far:", hung, "ended after all:", len(seen("ended after all")), "nothing played:", failed)
            print("\n".join(l for l in sh("dumpsys media.resource_manager").splitlines() if re.search("Id:|codec|Pid|Name", l))[:1500])
        if n and hung > stuck and not dumped:
            dumped = True
            threads(r"(?i)vlc|codio-|decod|MediaCodec|AudioTrack|AWindow|thread_|input|avcodec")
        stuck = max(hung, stuck)
    print("SAVED: flushed just before waiting:", len(seen("flushed just before")))
    print("STOPS: stuck after Back or at the next start: %d in 70, ended after all: %d, videos that didn't play: %d" % (stuck, len(seen("ended after all")), failed))
    show_lines("libVLC|new player|ended after|a new player hangs|leaving the player|picture running|didn't answer")
    media_service("at the end")
    text += log()
    stop()
if PART == "cost" and KIND == "tv":
    # The same minute of video on the tested version and on the plain one (test-build), in turn: frames, processor time.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000)))
    for n in range(9):
        folder = "test-build" if n % 2 else None
        stop()
        install_from(folder)
        adb("logcat", "-c")
        start("--es open_show cdtj --es open_type series --es open_name Film")
        time.sleep(15)
        keys("CENTER")
        wait("its picture runs", r"picture running.*", 300)
        time.sleep(15)
        adb("logcat", "-c")
        pid = sh("pidof " + PKG).strip()

        def used():
            f = sh("cat /proc/%s/stat" % pid).rsplit(")", 1)[1].split()
            return int(f[11]) + int(f[12])
        a, t0 = used(), time.time()
        time.sleep(60)
        spent = (used() - a) / (time.time() - t0)  # (hundredths of a second for each second: per cent of one core)
        st = [list(map(int, re.findall(r"(?:shown|lost|decoded)=(\d+)", l)[:3])) for l in seen("stats 10s")]
        if n:  # (the first one warms the emulator up)
            print("COST", "plain" if folder else "tested", "cpu %.0f %%" % spent, "shown/lost/decoded", [sum(x) for x in zip(*st)], "in", len(st) * 10, "s")
        if not folder:
            sh("input keyevent KEYCODE_MEDIA_PLAY_PAUSE")
            time.sleep(70 if n == 2 else 5)
            check("paused", still())
            sh("input keyevent KEYCODE_MEDIA_PLAY_PAUSE")
            time.sleep(5)
            check("it goes on after the pause", moves_again(10))
    stop()
if PART == "route" and KIND == "tv":
    # Which of VLC's ways to Android's decoder is taken, and does it go through libcodioand.so?
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000)))
    adb("logcat", "-G", "16M")
    adb("logcat", "-c")
    start("--es open_show cdtj --es open_type series --es open_name Film --es vlc_opts --verbose=3")
    time.sleep(15)
    keys("CENTER")
    wait("its picture runs", r"picture running.*", 300)
    time.sleep(5)
    print("\n".join("ROUTE " + l[:200] for l in log().splitlines() if re.search(r"(?i)video decoder module|mediacodec_|MediaCodec NDK|MediaCodec JNI", l)))
    print("ROUTE", "\nROUTE ".join(sorted(set(re.findall(r"\S*(?:codioand|mediandk)\S*", sh("cat /proc/$(pidof %s)/maps" % PKG))))))
    stop()
if PART.startswith("ab-") and KIND == "tv":
    # Versions in turn on one machine (see TIMED in server.py). After each install one video that isn't counted, then
    # Play 15 s and 3 s after opening the title, twice each.
    text += log()
    stop()
    trust()
    show = "cdtr" + PART[3]
    offset, duration = {"g": (120000, 300000), "h": (300000, 720000), "i": (300000, 720000), "j": (300000, 720000)}.get(PART[3], (40000, 75000))
    versions = ["test-build/live", "test-build/c114", None]
    times = {}

    def play(show, pause, name):
        stop()
        put_library(half_watched((show, offset, duration) if show != "cdt6" else (show, 40000, 75000)))
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Spot" % show)
        time.sleep(pause)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        end, m = time.time() + (300 if show == "cdt6" else 90), None
        while time.time() < end and not m:
            time.sleep(0.3)
            m = re.search(r"picture running (\d+) ms after open", log())
        if show == "cdt6":
            time.sleep(5)
            return
        check("its picture runs", bool(m), "%s %s" % (name, m.group(1) if m else "not in 90 s"))
        if not m:
            shot("ab-nothing-played")
            print("\n".join("DUMP " + l for l in sh("debuggerd -j $(pidof %s)" % PKG).splitlines()))
            print("\n".join("LOST " + l[:260] for l in log().splitlines() if re.search(r"(?i)codio|WindowManager|InputDispatcher|ActivityTaskManager|input", l))[-40000:])
            print("LOST server:", "".join(open("addon.log").readlines()[-12:]))
            print("LOST focus:", sh("dumpsys window | grep -i mCurrentFocus"))
        kind = "Play after %2d s" % pause
        times.setdefault((kind, name), []).append(int(m.group(1)) if m else 90000)
        check("it starts at the right spot", "from %ds" % (offset // 1000) in log())
        if m and PART[3] in "hij":
            back = PART[3] == "h"
            sh("input keyevent " + " ".join(["KEYCODE_MEDIA_REWIND"] * 16 if back else ["KEYCODE_MEDIA_FAST_FORWARD"] * 10))
            end, j = time.time() + 60, None
            while time.time() < end and not j:
                time.sleep(0.5)
                j = re.search(r"jump by (-?\d+)s: going on after (\d+) ms", log())
            check("it goes on after the jump", bool(j), j.group(0) if j else "not in 60 s")
            times.setdefault((kind + ", then a jump", name), []).append(int(j.group(2)) if j else 60000)
        time.sleep(32 if PART[3] == "g" else 10)
        waits = [int(x) for x in re.findall(r"stutter: waited (\d+) ms", log())]
        times.setdefault((kind + ", waits for data afterwards", name), []).append(sum(waits))
        check("it plays on", "end-file" not in log() and len(re.findall("starting source", log())) == 1)
        print("\n".join("LINE " + l[:230] for l in log().splitlines() if re.search(r"starting source|end-file|a source|CodioTiming|CodioDV|CodioPlay|stats 10s", l)))
        print("CLOCK", "%.2f" % (time.time() % 3600), sh("date +%T.%N").strip()[:12])

    for n in range(3):
        for v in versions[n:] + versions[:n]:
            install_from(v)
            play("cdt6", 5, "warm-up")
            for pause in (15, 3, 15, 3):
                play(show, pause, {"test-build/live": "1.32.2", "test-build/c114": "724b40b"}.get(v, "new"))
    for (kind, name), t in sorted(times.items()):
        print("TIMES %s %-45s %-8s mean %6d  middle %6d  %s" % (PART, kind, name, sum(t) / len(t), sorted(t)[len(t) // 2], sorted(t)))
    adb("logcat", "-c")
    stop()
if PART.startswith("mkv") and KIND == "tv":
    # Which change made resuming an MKV slower? Several versions in turn on one machine, Play 15 s after the title opened.
    # ("mkv-c": the server limits each connection, "mkv-e": it doesn't, "mkv-d" and "mkv-f": the same with an MP4.)
    text += log()
    stop()
    trust()
    show = "cdtr" + PART[-1]
    versions = {"test-build/live": "1.32.2", "test-build/at-5f61f23": "5f61f23", "test-build/at-f0b6734": "f0b6734", "test-build/c114": "724b40b", "test-build/c119": "1.32.8", None: "new"}
    versions = {v: x for v, x in versions.items() if not v or os.path.isdir(v)}
    early = "-now-" in PART  # Play pressed while the file's start is still on its way: "mkv-now-a", "mkv-now-c"
    if early:
        versions = {v: x for v, x in {"test-build/live": "1.32.2", "test-build/c119": "1.32.8", None: "new"}.items()}
    elif len(PART.split("-")) > 2:  # "mkv-ab-c": only the live version and the tested one
        versions = {v: x for v, x in versions.items() if x in ("1.32.2", "1.32.8", "new")}
    times, began, n = {}, time.time(), 0
    MARKS = ("first data", "video output up", "buffer full", "picture running")
    while time.time() - began < 43 * 60:
        order = list(versions)
        order = order[n % len(order):] + order[:n % len(order)]
        n += 1
        for folder in order:
            stop()
            install_from(folder)
            for k in range(3 if n > 1 or folder != order[0] else 4):
                stop()
                put_library(half_watched((show, 40000, 75000)))
                fresh_log()
                asked = len(open("addon.log").read())
                start("--es open_show %s --es open_type series --es open_name Spot" % show)
                if early:
                    end = time.time() + 15
                    while time.time() < end and "/timed/%s" % show not in open("addon.log").read()[asked:]:
                        time.sleep(0.1)
                    time.sleep(0.5)
                else:
                    time.sleep(15)
                sh("input keyevent KEYCODE_DPAD_CENTER")
                end = time.time() + (300 if n == 1 and k == 0 else 40)
                while time.time() < end and "picture running" not in log():
                    time.sleep(0.5)
                l = log()
                got = {m: re.search(m + r" (\d+) ms", l) for m in MARKS}
                if k == 0:
                    continue  # (the first one after an install compiles the app's code)
                for m in MARKS:
                    times.setdefault((m, versions[folder]), []).append(int(got[m].group(1)) if got[m] else 40000)
                if n <= 2 or "-ab-" in PART:
                    print("RUN", versions[folder])
                    print("\n".join("LINE " + x[:190] for x in l.splitlines() if re.search(r"CodioTiming|CodioDV|starting source", x)))
    for m in MARKS:
        for v in versions.values():
            t = sorted(times.get((m, v), [0]))
            print("TIMES %s %-16s %-8s n %2d mean %6d  middle %6d  %s" % (PART, m, v, len(t), sum(t) / len(t), t[len(t) // 2], t))
    stop()
if PART.startswith("back10") and KIND == "tv":
    # Two versions in turn on one machine, a 16 Mbit/s film: two minutes forward, then 10 s back after a while, and how
    # smoothly it plays in the minute after the long jump. "back10-fast": the server gives what is asked for,
    # "back10-slow": 2.25 MB/s for each connection. "back10-mem": several long jumps, and the most memory it takes.
    text += log()
    stop()
    trust()
    # "back10-total": 3 MB/s for all of them. "back10-tv": a 36 Mbit/s film over 8.5 MB/s in all, "back10-long": long jumps
    # there, as MP4 and MKV, sorted by whether VLC steps back after them.
    show = "cdtr" + {"back10-slow": "g", "back10-total": "m", "back10-tv": "l", "back10-long": "l",
                      "back10-heavy": "o", "back10-heavy-slow": "p", "back10-heavy-mem": "l"}.get(PART, "k")
    slow, heavy = PART in ("back10-slow", "back10-total", "back10-heavy-slow"), PART in ("back10-tv", "back10-long") or "heavy" in PART
    # "back10-heavy": the same film from a server without a limit, "-slow": 5 MB/s in all (it needs 4.5), "-mem": memory.
    versions = {"test-build/c126": "1.32.15", None: "new"}
    times, began, n, warm = {}, time.time(), 0, set()

    def jumped(more, seconds=60):
        """Presses, and waits until it goes on: (seconds jumped, ms)."""
        had = len(re.findall(r"jump by -?\d+s: going on after \d+ ms", log()))
        sh(more)
        end = time.time() + seconds
        while time.time() < end:
            f = re.findall(r"jump by (-?\d+)s: going on after (\d+) ms", log())
            if len(f) > had:
                return int(f[-1][0]), int(f[-1][1])
            time.sleep(0.3)
        return None

    def note(kind, name, ms):
        times.setdefault((kind, name), []).append(ms)

    install, waits = [], (8, 12, 15) if heavy else (3, 8, 15)
    while time.time() - began < 40 * 60:
        folder = list(versions)[n // 3 % 2]
        name = versions[folder]
        if n % 3 == 0:
            stop()
            install_from(folder)
        wait_s = waits[n % 3]
        if PART == "back10-long":
            show = "cdtr" + "ln"[n // 6 % 2]
        n += 1
        stop()
        put_library(half_watched((show, 40000, 240000 if heavy else 300000)))
        fresh_log()
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(8)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        end = time.time() + (300 if n == 1 else 60)
        while time.time() < end and "picture running" not in log():
            time.sleep(0.3)
        time.sleep(6)
        if PART.endswith("-mem"):
            most, places = 0, []
            for key, times_ in (("FAST_FORWARD", 5), ("REWIND", 3), ("FAST_FORWARD", 4), ("REWIND", 6), ("FAST_FORWARD", 4)) if heavy else (
                    ("FAST_FORWARD", 6), ("REWIND", 4), ("FAST_FORWARD", 7), ("REWIND", 8), ("FAST_FORWARD", 6)):
                places.append(jumped("input keyevent " + " ".join(["KEYCODE_MEDIA_" + key] * times_)))
                end = time.time() + 14
                while time.time() < end:
                    m = re.search(r"TOTAL(?: PSS)?:\s+(\d+)", sh("dumpsys meminfo " + PKG))
                    most = max(most, int(m.group(1)) // 1024 if m else 0)
                    time.sleep(1)
            note("most memory, MB", name, most)
            for j in places:
                note("a long jump, ms", name, j[1] if j else 60000)
            print("RUN", n, name, "MB", most, places, "low memory lines:", len(re.findall("OutOfMemory|onTrimMemory|Low on memory", log())))
        elif PART == "back10-long":
            kind = "MKV" if show[-1] == "n" else "MP4"
            for key, times_ in (("FAST_FORWARD", 5), ("REWIND", 3), ("FAST_FORWARD", 6), ("REWIND", 7), ("FAST_FORWARD", 4)):
                had = len(log())
                j = jumped("input keyevent " + " ".join(["KEYCODE_MEDIA_" + key] * times_))
                new = log()[had:]
                steps = re.findall(r"a step back[^\n]*?(\(\d+ KB back\)|MB$)", new, re.M)
                if n > 1:
                    note("%s jump, %s, ms" % (kind, "step back" if steps else "no step back"), name, j[1] if j else 60000)
                print("RUN", n, name, kind, "jump", j, "steps back", steps, "new downloads", len(re.findall("feed: new download", new)))
                time.sleep(8)
            note("%s, waits for data, ms" % kind, name, sum(int(x) for x in re.findall(r"stutter: waited (\d+) ms", log())))
            if n in (1, 4, 7, 10):
                print("\n".join("LINE " + l[:200] for l in log().splitlines() if re.search(r"feed:|jump by|stutter|picture running", l)))
        else:
            far = jumped("input keyevent " + " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 6))
            t0 = time.time()
            time.sleep(wait_s)
            back = jumped("input keyevent KEYCODE_DPAD_LEFT")
            time.sleep(max(3, 60 - (time.time() - t0)) if slow else 6)
            stutter = [int(x) for x in re.findall(r"stutter: waited (\d+) ms", log())]
            if n > 1:
                note("the long jump, ms", name, far[1] if far else 60000)
                note("10 s back after %2d s, ms" % wait_s, name, back[1] if back else 60000)
                note("waits for data in the next %s, ms" % ("minute" if slow else "seconds"), name, sum(stutter))
            print("RUN", n, name, "jump", far, "back after", wait_s, "s:", back, "waits", stutter)
            if n <= 6:
                print("\n".join("LINE " + l[:200] for l in log().splitlines() if re.search(r"feed:|jump by|stutter|picture running", l)))
        if not check("it plays on", "end-file" not in log() and len(re.findall("loadfile #", log())) == 1):
            shot("back10-%d" % n)
        text += log()
    for (kind, name), t in sorted(times.items()):
        print("TIMES %s %-42s %-7s mean %6d  middle %6d  %s" % (PART, kind, name, sum(t) / len(t), sorted(t)[len(t) // 2], sorted(t)))
    stop()
if PART == "replay" and KIND == "tv":
    # A video is left and Play pressed again on its page, 10 s or 1.5 s later: two versions in turn, a 36 Mbit/s film as MP4
    # and MKV over 8.5 MB/s in all.
    text += log()
    stop()
    trust()
    versions = {"test-build/c126": "1.32.15", None: "new"}
    times, began, n = {}, time.time(), 0
    while time.time() - began < 40 * 60:
        folder = list(versions)[n // 4 % 2]
        name = versions[folder]
        if n % 4 == 0:
            stop()
            install_from(folder)
        show, pause = (("cdtrl", 10), ("cdtrn", 10), ("cdtrl", 1.5), ("cdtrn", 1.5))[n % 4]
        n += 1
        stop()
        put_library(half_watched((show, 40000, 240000)))
        fresh_log()
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(8)
        ran = []
        for go in (1, 2):
            sh("input keyevent KEYCODE_DPAD_CENTER")
            end = time.time() + (300 if n == 1 else 40)
            while time.time() < end and len(ran) < go:
                time.sleep(0.3)
                ran = re.findall(r"picture running (\d+) ms after open", log())
            if go == 1:
                time.sleep(15)
                sh("input keyevent KEYCODE_BACK")
                time.sleep(pause)
        l = log()
        starts = [m.start() for m in re.finditer("starting source", l)]
        second = l[starts[1]:] if len(starts) > 1 else ""
        between = l[starts[0]:starts[1]] if len(starts) > 1 else l
        at = re.search(r"starting source .* from (\d+)s", second)
        kept = re.findall(r"the file from (\d+)s kept: (\d+) KB", between)
        kind = "%s, %4.1f s, ms" % ("MKV" if show[-1] == "n" else "MP4", pause)
        check("it plays again", len(ran) == 2, (kind, name))
        if n > 1 and len(ran) == 2:
            times.setdefault((kind, name), []).append(int(ran[1]))
        print("RUN", n, name, kind, ran, "from", at and at.group(1), "kept before Play:", kept)
        if n <= 8 or len(ran) < 2:
            print("\n".join("LINE " + x[:190] for x in l.splitlines() if re.search(r"CodioTiming|feed:|starting source|end-file|standstill", x)))
        text += l
    for (kind, name), t in sorted(times.items()):
        print("TIMES %s %-42s %-7s mean %6d  middle %6d  %s" % ("back10-replay", kind, name, sum(t) / len(t), sorted(t)[len(t) // 2], sorted(t)))
    stop()
if PART == "replay-edge" and KIND == "tv":
    # Leaving a video at awkward moments: nothing may start by itself, and the next episode goes its own way.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtrl", 40000, 240000), ("cdtk", 60000, 300000)))

    def page(show):
        fresh_log()
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(8)

    def quiet(what, runs):
        time.sleep(8)
        now = (log().count("starting source"), log().count("picture running"))
        check(what, now == runs and bool(sh("pidof " + PKG).strip()), now)

    def plays(times_, seconds=60):
        end = time.time() + seconds
        while time.time() < end and log().count("picture running") < times_:
            time.sleep(0.3)
        return log().count("picture running") >= times_

    page("cdtrl")
    sh("input keyevent KEYCODE_DPAD_CENTER")
    check("the first video plays", plays(1, 300))
    for wait_s in (0.2, 0.5, 0.8, 1.1):
        stop()
        page("cdtrl")
        sh("input keyevent KEYCODE_DPAD_CENTER; sleep %s; input keyevent KEYCODE_BACK" % wait_s)
        time.sleep(1)
        now = (log().count("starting source"), log().count("picture running"))
        if now[1]:
            print("(the picture was there already: Back only took the controls away)")
            continue
        quiet("Back from the loading screen after %s s: nothing starts by itself" % wait_s, now)
        shot("replay-loading-%s" % wait_s)
        sh("input keyevent KEYCODE_DPAD_CENTER")
        check("Play works after that", plays(now[1] + 1))
    for pause in (0.3, 1, 3):
        stop()
        page("cdtrl")
        sh("input keyevent KEYCODE_DPAD_CENTER")
        check("it plays", plays(1))
        time.sleep(10)
        sh("input keyevent KEYCODE_BACK; sleep %s; input keyevent KEYCODE_BACK" % pause)
        quiet("Back to Home %s s after leaving: nothing starts by itself" % pause, (1, 1))
        memory("Home, %s s" % pause)
        shot("replay-home-%s" % pause)
        time.sleep(20)
        memory("20 s later")
    stop()
    page("cdtk")
    sh("input keyevent KEYCODE_DPAD_CENTER")
    check("an episode plays", plays(1))
    time.sleep(10)
    sh("input keyevent KEYCODE_BACK")
    time.sleep(3)
    keys("DOWN", "RIGHT")
    shot("replay-episodes")
    sh("input keyevent KEYCODE_DPAD_CENTER")
    check("the next episode plays", plays(2))
    time.sleep(8)
    shot("replay-next")
    sh("input keyevent KEYCODE_BACK")
    time.sleep(6)
    state = library().get("cdtk", {}).get("state", {})
    check("the next episode is the one kept", state.get("video_id") == "cdtk:1:2", state.get("video_id"))
    show_lines("starting source|picture running|kept|end-file|feed:")
    text += log()
    stop()
if PART == "details":
    # Play and Sources pressed before a show's episodes are here, and episodes that can't be loaded at first.
    text += log()
    stop()
    trust()
    log_lines = lambda: len(open("addon.log").readlines())

    def asked_since(n, what):
        return [l for l in open("addon.log").readlines()[n:] if l.startswith("at ") and what in l]

    def open_page(show):
        stop()
        put_library(half_watched((show, 40000, 75000)))
        fresh_log()
        n = log_lines()
        start("--es open_show %s --es open_type series --es open_name Spot" % show)
        return n

    def plays(name, seconds=60):
        ok = wait(name, r"picture running (\d+) ms after open", seconds)
        check("it goes on where it was", "from 40s" in log())
        return ok

    def places():
        sh("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml")
        ui = sh("cat /sdcard/ui.xml")
        return {t: ((int(a) + int(c)) // 2, (int(b) + int(d)) // 2) for t, a, b, c, d in
                re.findall(r'text="([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', ui)}

    open_page("cdt6")
    time.sleep(12)
    if KIND == "phone":
        at = places()
        print("on the page:", at)
        play_at = [p for t, p in at.items() if "Resume" in t or "Play" in t][0]
        press = lambda: sh("input tap %d %d" % play_at)
        hold = lambda: sh("input swipe %d %d %d %d 900" % (play_at + play_at))
    else:
        press = lambda: sh("input keyevent KEYCODE_DPAD_CENTER")
    press()
    plays("a normal start", 300)

    print("--- Play before the episodes")
    n = open_page("cdta")
    time.sleep(1.5)
    press()
    time.sleep(1)
    shot("details-play-waits")
    plays("an early Play starts")
    check("no sources asked for the show itself", not asked_since(n, "/stream/series/cdta.json"))

    print("--- Play, then Back")
    n = open_page("cdta")
    time.sleep(1)
    press()
    time.sleep(0.5)
    if KIND == "tv":
        sh("input keyevent KEYCODE_BACK")
        time.sleep(12)
        check("a cancelled Play stays cancelled", "starting source" not in log())
        shot("details-cancelled")

    print("--- Sources before the episodes")
    n = open_page("cdta")
    time.sleep(1.2)
    if KIND == "tv":
        sh("input keyevent KEYCODE_DPAD_RIGHT KEYCODE_DPAD_RIGHT KEYCODE_DPAD_RIGHT KEYCODE_DPAD_CENTER")
    else:
        hold()
    shot("details-sources-wait")
    time.sleep(9)
    shot("details-sources")
    check("the sources of the episode were asked for", bool(asked_since(n, "/stream/series/cdta:1:1")))
    check("no sources asked for the show itself", not asked_since(n, "/stream/series/cdta.json"))
    check("nothing plays by itself", "starting source" not in log())

    print("--- the episodes can't be loaded")
    open("broken", "w").close()
    n = open_page("cdtb")
    time.sleep(6)
    shot("details-broken")
    press()
    time.sleep(4)
    shot("details-broken-play")
    check("asked for again", len(asked_since(n, "/meta/series/cdtb")) >= 2, len(asked_since(n, "/meta/series/cdtb")))
    check("nothing plays", "starting source" not in log())
    os.remove("broken")
    time.sleep(4)
    press()
    plays("another try starts")
    shot("details-after")
    text += log()
    stop()
if PART == "outside" and KIND == "tv":
    # Everything but the test addon takes requests and never answers (Cinemeta, GitHub, ...): the title page still has to come.
    text += log()
    stop()
    trust()
    start()
    time.sleep(40)  # (Home's rows are known by then)
    print("RULES", sh("iptables -L OUTPUT -n | head -20"))
    for v in ("test-build/c114", None):
        for how in ("open", "open", "silent", "silent", "silent", "silent") if not v else ("open", "silent"):
            stop()
            install_from(v) if how == "open" else None
            rules = "iptables -F codioout; iptables -N codioout; iptables -A codioout -o lo -j RETURN; iptables -A codioout -d 10.0.2.2 -j RETURN; iptables -A codioout -p tcp -j DROP; iptables -D OUTPUT -j codioout; "
            sh(rules + ("iptables -I OUTPUT -j codioout" if how == "silent" else "true"))
            sh("rm -rf %s/cache/http" % DATA)
            put_library(half_watched(("cdt6", 40000, 75000)))
            fresh_log()
            began, lines = time.time(), len(open("addon.log").readlines())
            start("--es open_show cdt6 --es open_type series --es open_name Spot")
            time.sleep(3)
            shot("outside-at-the-press")
            sh("input keyevent KEYCODE_DPAD_CENTER")
            dumped, m = False, None
            while time.time() - began < 130 and not m:
                time.sleep(0.5)
                m = re.search(r"picture running (\d+) ms after open", log())
                if not dumped and not m and time.time() - began > 12:
                    dumped = True
                    shot("outside-" + how)
                    for part in sh("debuggerd -j $(pidof %s)" % PKG).split("\n\n"):
                        if "codio-io" in part[:40]:
                            print("DUMP " + "\nDUMP ".join(part.strip().splitlines()[:40]))
            if not v:
                check("it plays from a single press (%s)" % how, bool(m))
            asked = [l for l in open("addon.log").readlines()[lines:] if "/meta/series/cdt6" in l]
            at = float(re.search(r"at ([\d.]+)", asked[0]).group(1)) - began % 3600 if asked else -1
            print("OUTSIDE %-16s %-6s details asked for after %5.1f s, picture after %5.1f s" % (v or "new", how, at, time.time() - began if m else -1))
            print("\n".join("LOST " + l[:260] for l in log().splitlines() if re.search(r"Codio", l))[-9000:] if not m else "")
            time.sleep(5)
    sh("iptables -D OUTPUT -j codioout")
    stop()
if PART == "two-slow" and KIND == "tv":
    # Two jumps close together, on servers that take their time: that is not a player that stopped.
    for show in ("cdti", "cdtg", "cdth"):
        for apart in (0.5, 2, 4):
            print("---", show, "two jumps", apart, "s apart")
            stop()
            trust()
            put_library(half_watched((show, 40000, 720000)))
            adb("logcat", "-c")
            start("--es open_show %s --es open_type series --es open_name Film" % show)
            time.sleep(15)
            keys("CENTER")
            wait("its picture runs", r"picture running.*", 240)
            time.sleep(12)
            sh("input keyevent %s; sleep %s; input keyevent %s" % (" ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 15), apart, " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 6)))
            jumped = time.time()
            while time.time() < jumped + 120 and not seen("going on after|The player stopped"):
                time.sleep(1)
            time.sleep(10)
            print("about %d s after the jumps" % (time.time() - jumped - 10))
            check("it is not opened again", not seen("The player stopped"))
            show_lines()
    text += log()
    stop()
if PART in ("", "freeze"):
    # A player that gets nothing after a jump is opened again there, one that is loading slowly is left alone.
    text += log()
    stop()
    trust()
    for show, what in (("cdtf", "nothing comes"), ("cdtp", "nothing comes, picked by hand"), ("cdtg", "it comes slowly"), ("cdth", "it comes very slowly"), ("cdti", "it takes 10 s to begin")):
        if KIND == "phone" and show == "cdtp":
            continue
        print("---", show, what)
        stop()
        # (On the phone a swipe over the whole picture is three minutes.)
        put_library(half_watched((show, 100000 if KIND == "phone" else 40000, 720000)))
        adb("logcat", "-c")
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(15)
        if KIND == "phone":
            check("Play is on the page", tap("(?:Play|Resume|Continue)[^\"]*E1"))
        elif show == "cdtp":
            keys(*["RIGHT"] * 3, "CENTER")
            time.sleep(4)
            shot("sources-list")
            keys("CENTER")
        else:
            keys("CENTER")
        if not wait("the film starts", r"starting source 1/1.*", 30) or not wait("its picture runs", r"picture running.*", 240):
            shot(show + "-start")
            show_lines()
            continue
        time.sleep(12)
        if KIND == "phone":
            sh("input swipe 200 330 2150 330 700")
        else:
            sh("input keyevent " + " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 15))
        jumped = time.time()
        time.sleep(3)
        again = r"Opening it again at (\d+)s"
        if show in ("cdtf", "cdtp"):
            wait("the player is opened again", again, 45)
            print("after about %d s" % (time.time() - jumped))
            time.sleep(4)
            shot(show + "-opened-again")
            check("the picture moves again", moves_again(60))
            print("moving after about %d s" % (time.time() - jumped))
            check("once was enough", len(re.findall(again, log())) == 1)
        else:
            # (The loading circle moves too: the log says when the video goes on.)
            wait("the video goes on in the end", r"jump by \d+s: going on after \d+ ms", 150)
            print("about %d s after the jump" % (time.time() - jumped))
            check("the picture moves in the end", moves_again(30))
            check("it is not opened again", not re.search(again + "|libVLC hangs", log()))
            print("new players:", log().count("libVLC hangs"), "requests:", sum(1 for l in open("addon.log") if l.startswith("at ") and "/film/%s/" % show in l))
        time.sleep(15)
        shot(show + "-after")
        sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
        time.sleep(6)
        state = library().get(show, {}).get("state", {})
        low, high = (200000, 420000) if KIND == "phone" else (330000, 480000)
        check("the spot saved is where the jump went", low < (state.get("timeOffset") or 0) < high, state.get("timeOffset"))
        show_lines()
        text += log()
    stop()
if PART in ("", "again"):
    # Back out of a video and open another one right away, over and over.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000), ("cdt6", 20000, 75000)))
    adb("logcat", "-c")
    start()
    for n in range(-1, 8):  # (the emulator's first video ever can take minutes to begin)
        show = ("cdtj", "cdt6")[n % 2]
        opened = len(seen("picture running"))
        start("--es open_show %s --es open_type series --es open_name Film" % show)
        time.sleep(10 if n < 2 else 5)
        if KIND == "phone":
            check("Play is on the page", tap("(?:Play|Resume|Continue)[^\"]*E1"))
        else:
            keys("CENTER")
        end = time.time() + (60 if n >= 0 else 300)
        while time.time() < end and len(seen("picture running")) <= opened:
            time.sleep(0.5)
        check("video %d plays" % (n + 1), len(seen("picture running")) > opened)
        # (once a little later, once right away, once after a jump)
        if n % 3 == 0:
            time.sleep(6)
        elif n % 3 == 1 and KIND == "tv":
            sh("input keyevent " + " ".join(["KEYCODE_MEDIA_FAST_FORWARD"] * 3))
        sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK")
    time.sleep(10)
    check("libVLC never hangs", not seen("libVLC hangs|didn't answer a surface change"))
    print("a sound output still open:", sound())
    tracks = []
    for n in range(2):  # does it still get sound? (a stopped player leaves its output open)
        tracks.append([l for l in sh("dumpsys media.audio_flinger").splitlines() if re.search(r"^\s+\S*\s+(yes|no)\s+\d+", l)])
        time.sleep(3)
    print("sound outputs, 3 s apart:\n" + "\n".join("\n".join(t) + "\n--" for t in tracks))
    print("ended after all:", len(seen("ended after all")), "of", len(seen("libVLC hangs")))
    if seen("libVLC hangs"):
        shot("again-hung")
    shot("again-end")
    show_lines("starting source|picture running|libVLC|new player|loadfile")
    text += log()
    stop()
if PART in ("", "home"):
    # Home while a video plays, and while it is paused: picture, sound and spot are there again afterwards.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000)))
    adb("logcat", "-c")
    start("--es open_show cdtj --es open_type series --es open_name Film")
    time.sleep(15)
    if KIND == "phone":
        check("Play is on the page", tap("(?:Play|Resume|Continue)[^\"]*E1"))
    else:
        keys("CENTER")
    wait("its picture runs", r"picture running.*", 240)
    time.sleep(12)
    for paused in (False, True, False):
        print("---", "paused" if paused else "playing")
        if paused:
            sh("input keyevent KEYCODE_MEDIA_PLAY_PAUSE" if KIND == "tv" else "input tap 1140 700; sleep 1; input tap 1140 500")
            time.sleep(8)
            check("it is paused", still() and not sound())
        sh("input keyevent KEYCODE_HOME")
        time.sleep(10)
        shot("home-out")
        print("sound outside:", sound())
        t0 = time.time()
        start()
        print("back in %.1f s" % (time.time() - t0))
        time.sleep(8)
        shot("home-in")
        goes = moves_again(6)
        print("goes on by itself:", goes)
        if not goes:
            sh("input keyevent KEYCODE_MEDIA_PLAY_PAUSE" if KIND == "tv" else "input tap 1140 700; sleep 1; input tap 1140 500")
            time.sleep(8)
        check("the picture moves", moves_again(20))
        check("with sound", sound())
        shot("home-playing")
        time.sleep(4)
    check("it was never opened again", len(re.findall("starting source", log())) == 1)
    check("libVLC answered every surface change", "didn't answer a surface change" not in log())
    sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
    time.sleep(6)
    state = library().get("cdtj", {}).get("state", {})
    check("the spot is kept", 320000 < (state.get("timeOffset") or 0) < 480000, state.get("timeOffset"))
    show_lines()
    text += log()
    stop()
if PART in ("", "phone-jump") and KIND == "phone":
    # The phone's own ways to jump, and the spot it keeps.
    text += log()
    stop()
    trust()
    put_library(half_watched(("cdtj", 300000, 720000)))
    adb("logcat", "-c")
    start("--es open_show cdtj --es open_type series --es open_name Film")
    time.sleep(15)
    check("Play is on the page", tap("(?:Play|Resume|Continue)[^\"]*E1"))
    wait("it goes on from the saved spot", r"starting source 1/1 1080p from 300s", 30)
    wait("its picture runs", r"picture running.*", 240)
    time.sleep(15)
    for what, how, by in (("a swipe forward", "input swipe 200 330 2150 330 700", r"1[3-7]\d"), ("a swipe back", "input swipe 2150 330 200 330 700", r"-1[3-7]\d"),
                          ("10 s back", "input tap 300 300; sleep 1; input tap 815 500", r"-(?:9|1[01])"), ("10 s forward", "sleep 6; input tap 300 300; sleep 1; input tap 1465 500", r"(?:9|1[01])")):
        n = len(re.findall("jump by %ss" % by, log()))
        asked = open("addon.log").read().count("at ")
        sh(how)
        time.sleep(1)
        shot("phone-" + what.replace(" ", "-"))
        end, found = time.time() + 40, []
        while time.time() < end and len(found) <= n:
            time.sleep(1)
            found = re.findall(r"jump by %ss: going on after \d+ ms" % by, log())
        # (Versions before 1.32.2 don't write that: there the server is asked for another place.)
        more = open("addon.log").read().count("at ") - asked
        check(what, len(found) > n or "jump by" not in log() and more > 0, found[-1] if len(found) > n else "%d requests" % more)
        time.sleep(1 if what == "10 s back" else 8)
    check("the picture moves", moves_again(20))
    check("it was never opened again", len(re.findall("starting source", log())) == 1)
    sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK")
    time.sleep(6)
    state = library().get("cdtj", {}).get("state", {})
    check("the spot is kept", 300000 < (state.get("timeOffset") or 0) < 500000, state.get("timeOffset"))
    show_lines()
    text += log()
    stop()
if PART == "phone-hang" and KIND == "phone":
    # The phone's version of "hang": resumed over and over, with two swipes close together each time. How often does the
    # player stop for good?
    text += log()
    stop()
    trust()
    began, starts, jumps, stops, saved, first = time.time(), 0, 0, [], 0, True
    while time.time() - began < 38 * 60:
        starts += 1
        stop()
        put_library(half_watched(("cdtj", 300000, 720000)))
        fresh_log()
        start("--es open_show cdtj --es open_type series --es open_name Film")
        time.sleep(6)
        if not tap("(?:Play|Resume|Continue)[^\"]*E1"):
            continue
        end = time.time() + (300 if first else 25)
        while time.time() < end and not seen("picture running"):
            time.sleep(0.5)
        if not seen("picture running"):
            stops.append("start %d" % starts)
            print("STOPPED at the start", starts)
            shot("phone-hang-start-%d" % starts)
            show_lines("CodioTiming|CodioVlc|CodioPlay", 3000)
            text += log()
            continue
        first = False
        time.sleep(5)
        for n in range(8):
            went = len(seen("going on after"))
            sh("input swipe 200 330 1500 330 300; sleep 0.4; input swipe 1500 330 200 330 300" if n % 2 else "input swipe 1500 330 200 330 300; sleep 0.4; input swipe 200 330 1500 330 300")
            jumps += 1
            end = time.time() + 25
            while time.time() < end and len(seen("going on after")) == went:
                time.sleep(0.5)
            time.sleep(5)
            if len(seen("going on after")) == went or still() and still():
                stops.append("start %d jump %d" % (starts, n + 1))
                print("STOPPED", stops[-1])
                shot("phone-hang-%d-%d" % (starts, n + 1))
                show_lines("CodioTiming|CodioVlc|CodioPlay", 3000)
                break
        saved += len(seen("flushed just before"))
        sh("input keyevent KEYCODE_BACK; sleep 0.3; input keyevent KEYCODE_BACK; sleep 1")
        text += log()
    print("STOPS: %d in %d starts and %d double jumps, the library stepped in %d times: %s" % (len(stops), starts, jumps, saved, stops))
    check("it never stops for good", not stops and jumps > 20)
    stop()
if PART in ("", "pages"):
    # For You, Search and a title's page with its rating: they work in the background and draw when that is done.
    adb("logcat", "-c")
    start()
    time.sleep(12)
    if KIND == "tv":
        keys(*["UP"] * 6, "RIGHT", "CENTER")
    else:
        check("For You opens", tap("For You"))
    time.sleep(8)
    shot("for-you")
    check("still running after For You", bool(sh("pidof " + PKG).strip()))
    text += log()
    stop()
    adb("logcat", "-c")
    if KIND == "tv":
        start("-a android.intent.action.SEARCH --es query matrix")
        time.sleep(18)
    else:
        start()
        time.sleep(12)
        check("Search opens", tap("Search"))
        time.sleep(2)
        check("the search field is there", tap("Movies, shows or a topic"))
        time.sleep(1)
        sh("input text matrix")
        time.sleep(12)
    shot("search")
    check("still running after Search", bool(sh("pidof " + PKG).strip()))
    text += log()
    stop()
    adb("logcat", "-c")
    start("--es open_show cdt1 --es open_type series --es open_name Test")
    time.sleep(15)
    if KIND == "phone":
        check("Rate is on the page", tap("Rate"))
        time.sleep(3)
        shot("rate")
        check("a rating is saved", tap("Save"))
    else:
        keys("RIGHT", "RIGHT", "CENTER")
        time.sleep(3)
        shot("rate")
    time.sleep(2)
    shot("title")
    check("still running after rating", bool(sh("pidof " + PKG).strip()))
if PART in ("", "dead"):
    # An addon that never answers: noticed on Home (Cinemeta's rows show that the connection works), then not waited for.
    dead = json.loads(subprocess.run(["curl", "-s", "http://127.0.0.1:8000/dead/manifest.json"], capture_output=True, text=True).stdout)
    # First in the list: TV's Home only loads the rows near the screen.
    profile["addons"].insert(0, {"manifest": dead, "transportUrl": "http://10.0.2.2:8000/dead/manifest.json", "flags": {}})
    put(DATA + "/files/engine/profile.json", json.dumps(profile))
    adb("logcat", "-c")
    start()
    wait("it says that the addon is out", r"Codio dead isn't answering.*", 60)
    shot("dead-notice")
    if KIND == "phone":
        check("Settings opens", tap("Settings"))
        time.sleep(3)
        check("the Addons page opens", tap("Addons"))
        time.sleep(3)
        shot("dead-addons")
        sh("uiautomator dump /sdcard/ui.xml")
        check("the Addons page says so", "Codio isn't waiting for it" in sh("cat /sdcard/ui.xml").replace("&apos;", "'"))
    text += log()
    stop()
    adb("logcat", "-c")
    start("--es open_show cdt1 --es open_type series --es open_name Test")
    wait("its sources aren't waited for, after a restart too", r"waiting for 1 of 2 addons", 30)
    time.sleep(12)
    shot("before-play")
    print(sh("dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp'"))
    if KIND == "tv":
        sh("input keyevent KEYCODE_DPAD_CENTER")
        time.sleep(10)
        if "starting source" not in log():
            shot("after-ok")
            print("nothing started after OK: pressing it again")
            sh("input keyevent KEYCODE_DPAD_CENTER")
    else:
        check("Play is on the page", tap("Play  ?S1 E1"))
    if not wait("auto-play starts a source", r"starting source 1/\d.*", 20):
        shot("dead-play")
        print(sh("dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp'"))
    # (Only from the app that runs now: a line from before the restart can come after the log was emptied.)
    pid = sh("pidof " + PKG).strip()
    check("it is said only once", bool(pid) and not re.search(r"\( *%s\): Codio dead isn't answering" % pid, log()))
    text += log()
    stop()
text += log()
if PART in ("", "topic"):
    # The real movie data from the public release: it comes by itself, then "christmas movies" finds films by their topic.
    def memory():
        m = re.search(r"TOTAL(?: PSS)?:?\s+(\d+)", sh("dumpsys meminfo " + PKG))
        return int(m.group(1)) // 1024 if m else 0
    adb("logcat", "-c")
    start()
    end = time.time() + 240
    while time.time() < end and "titles.json" not in sh("ls %s/files/movie-data" % DATA):
        time.sleep(5)
    files = sh("ls -l %s/files/movie-data" % DATA)
    print(files)
    check("the movie data arrived", "titles.json" in files and ".part" not in files)
    print("memory with the data open: %d MB" % memory())
    if KIND == "tv":
        start("-a android.intent.action.SEARCH --es query 'christmas\\ movies'")
        time.sleep(15)
    else:
        check("Search opens", tap("Search"))
        time.sleep(2)
        check("the search field is there", tap("Movies, shows or a topic"))
        time.sleep(1)
        sh("input text christmas%smovies")
        time.sleep(15)
        sh("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml")
        ui = sh("cat /sdcard/ui.xml")
        print("on screen:", re.findall(r'(?:text|content-desc)="([^"]+)"', ui)[:40])
        check("films about Christmas are there", "Love Actually" in ui or "Wonderful Life" in ui)
    shot("topic")
    print("memory after the search: %d MB" % memory())
    check("still running after the topic search", bool(sh("pidof " + PKG).strip()))
    text += log()
    check("the topic search worked", "topic search failed" not in text and "movie data:" not in text)
    stop()
if PART in ("", "music"):
    # The real music data from the public release, with someone who plays jazz and French house.
    stop()
    played = {"985c709c-7771-4de3-9024-7bda29ebe3f9": "Norah Jones", "67d2cb7a-9ddb-4a7f-82bf-5a2d1a038e98": "Diana Krall",
              "056e4f3e-d505-4dad-8ec1-d04f521cbb56": "Daft Punk"}
    taste = {"plays": {i: {"name": n, "count": 20, "last": int(time.time() * 1000)} for i, n in played.items()}}
    put(DATA + "/shared_prefs/codio_music.xml", '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n<map><string name="codioMusicTaste">%s</string>'
        '<string name="tvMusicSearches">rainy day jazz</string></map>\n' % json.dumps(taste))
    adb("logcat", "-c")
    start()
    end = time.time() + 240
    while time.time() < end and not re.search(r"tunes-\w+\.bin\s*$", sh("ls %s/files/movie-data" % DATA), re.M):
        time.sleep(5)
    print(sh("ls -l %s/files/movie-data" % DATA))
    check("the music data arrived", re.search(r"tunes-\w+\.bin\s*$", sh("ls %s/files/movie-data" % DATA), re.M) is not None)
    time.sleep(10)

    def seen(name, *words):
        sh("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml")
        ui = sh("cat /sdcard/ui.xml")
        print("on screen:", re.findall(r'(?:text|content-desc)="([^"]+)"', ui)[:40])
        check(name, all(w in ui for w in words))

    if KIND == "tv":
        keys(*["UP"] * 6, *["RIGHT"] * 4, "CENTER")
        time.sleep(15)
        shot("music-picks")
        # Search is the fifth button; Back leaves its keyboard, and the last search is next to "Type a search".
        keys(*["RIGHT"] * 4, "CENTER")
        time.sleep(2)
        shot("music-search")
        sh("input keyevent KEYCODE_BACK")
        time.sleep(1)
        keys("RIGHT", "CENTER")
        time.sleep(10)
    else:
        check("Music opens", tap("Music"))
        time.sleep(15)
        seen("picks from what was played", "Artists for you", "Albums for you")
        shot("music-picks")
        check("the search field is there", tap("songs or a mood"))
        time.sleep(1)
        sh("input text rainy%sday%sjazz")
        sh("input keyevent KEYCODE_ENTER")
        began = time.time()
        while time.time() - began < 60 and "rainy day jazz\u201d" not in sh("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml >/dev/null; cat /sdcard/ui.xml"):
            time.sleep(1)
        print("mood rows after %d s" % (time.time() - began))
        seen("music by mood", "rainy day jazz\u201d")
    shot("music-mood")
    check("still running after the music", bool(sh("pidof " + PKG).strip()))
    text += log()
    check("music by mood worked", "picks: " not in text and "mood: " not in text)
    stop()
if KIND == "tv" and not PART.startswith("still"):
    # (Not wrong by itself: it is what helps a start that hangs. But every one of them is worth a look.)
    check("no start came to a standstill", not re.search(STILL, text + log()), re.findall(STILL, text + log()))
# (Other apps crash on the emulator too, YouTube Music for one: only Codio's own count, but all are named.)
crashes = re.findall(r"(?:FATAL EXCEPTION.*\n.*Process: \S+|Fatal signal.*)", text)
check("no crash", not any(PKG in c for c in crashes), sorted(set(c[-150:].replace("\n", " ") for c in crashes)) or "")
check("no freeze", "ANR in " + PKG not in text)
print("--- app log ---")
print(sh("tail -120 /sdcard/Android/data/%s/files/codio-log.txt" % PKG))
if failures:
    print("--- system log ---")
    print("\n".join(l for l in text.splitlines() if re.search(r"Codio|codio|AndroidRuntime|FATAL|libc |DEBUG", l))[-30000:])
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)
