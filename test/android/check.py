"""Runs the Codio APK in an emulator: takes over from the old version (or starts fresh), plays an episode from the
test addon, lets it run into the next one and to the end, and prints what happened. Needs adb root (google_apis image).

python3 test/android/check.py tv|phone new.apk [old.apk]"""
import base64
import json
import re
import subprocess
import sys
import time

KIND, NEW = sys.argv[1], sys.argv[2]
OLD = sys.argv[3] if len(sys.argv) > 3 else None
PKG = "com.codio.tv" if KIND == "tv" else "com.codio.phone"
ACT = PKG + "/com.codio.tv.MainActivity"
DATA = "/data/data/" + PKG
failures = []


def adb(*a, **k):
    return subprocess.run(["adb", *a], capture_output=True, text=True, timeout=180, input=k.get("input")).stdout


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


def stop():
    sh("am force-stop " + PKG)


def log():
    return adb("logcat", "-d", "-v", "time")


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
    sh("uiautomator dump /sdcard/ui.xml")
    ui = sh("cat /sdcard/ui.xml")
    m = re.search(r'(?:text|content-desc)="[^"]*%s[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"' % text, ui)
    if not m:
        print("on screen:", re.findall(r'text="([^"]+)"', ui))
        return False
    a, b, c, d = map(int, m.groups())
    sh("input tap %d %d" % ((a + c) // 2, (b + d) // 2))
    return True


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
print("abis", sh("getprop ro.product.cpu.abilist").strip())
lock = json.load(open("lock/access-lock.json"))["hash"]


def unlock():
    put(DATA + "/shared_prefs/codio.xml", '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n<map><string name="access_unlocked">%s</string>'
        '<string name="ask_profile">off</string></map>\n' % lock)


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
time.sleep(12)
shot("playing")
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
end = time.time() + 150
while time.time() < end and len(re.findall(r"end-file: eof", log())) < 2:
    time.sleep(3)
check("the last episode plays to its end", len(re.findall(r"end-file: eof", log())) >= 2)
time.sleep(5)
shot("after")
state = library().get("cdt1", {}).get("state", {})
check("both episodes count as watched", state.get("timesWatched") == 2, state)
print("library", json.dumps(library().get("cdt1")))

# A longer video: a better source turns up while it plays, takes over, stops answering, and the first one goes on.
text = log()
stop()
profile["addons"].append({"manifest": dict(manifest, id="codio.late", name="Codio late", idPrefixes=["cdt2"], resources=["stream"]),
                          "transportUrl": "http://10.0.2.2:8000/late/manifest.json", "flags": {}})
put(DATA + "/files/engine/profile.json", json.dumps(profile))
put(DATA + "/files/engine/autoplay.json", json.dumps({"enabled": True, "hideSources": True, "preferredQuality": "1080p", "maxBitrateMbps": 70, "startupTimeoutSeconds": 120, "addonWaitSeconds": 1, "fasterStartV1": True}))
adb("logcat", "-c")
start("--es open_show cdt2 --es open_type series --es open_name Long")
time.sleep(10)
if KIND == "tv":
    sh("input keyevent KEYCODE_DPAD_CENTER")
else:
    check("Play is on the long show's page", tap("Play  ?S1 E1"))
wait("the long video starts", r"starting source 1/1 720p.*", 60)
wait("a better source takes over", r"better source: moving to 1080p", 150)
wait("at the same spot", r"starting source 1/\d 1080p from \d+s", 10)
time.sleep(12)
shot("better")
wait("a source that stops is noticed", r"At \d+s, \d to try", 240)
wait("the other source goes on from there", r"starting source \d/\d 720p from \d+s", 60)
time.sleep(12)
shot("went-on")
print("\n".join(re.findall(r"(?:starting source|better source|lighter source|a source didn't).*|.*to try\.", log())))

# The menus come from the shared core: Music, its podcasts, and Settings have to open with something in them.
text += log()
stop()
adb("logcat", "-c")
start()
time.sleep(12)


def keys(*names):
    for n in names:
        sh("input keyevent KEYCODE_DPAD_" + n)
        time.sleep(0.4)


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
text += log()
check("no crash", "FATAL EXCEPTION" not in text and "Fatal signal" not in text)
print("--- app log ---")
print(sh("tail -120 /sdcard/Android/data/%s/files/codio-log.txt" % PKG))
if failures:
    print("--- system log ---")
    print("\n".join(l for l in text.splitlines() if re.search(r"Codio|codio|AndroidRuntime|FATAL|libc |DEBUG", l))[-30000:])
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)
