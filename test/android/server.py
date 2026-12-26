"""A tiny Stremio addon for the emulator check, played from this machine: one show of two short episodes, and a longer
one (cdt2) whose 1080p source turns up on a second addon (/late) while the 720p one plays, and stops sending half way."""
import http.server
import json
import os
import re
import ssl
import sys
import threading
import time
import urllib.parse

ROOT = "http://10.0.2.2:8000"
# The read-ahead is for https sources only: "long-http" goes the other way.
LONG = ROOT if os.environ.get("PART") == "long-http" else "https://10.0.2.2:8443"
MANIFEST = {"id": "codio.test", "version": "1.0.0", "name": "Codio test", "description": "Emulator check", "types": ["series"],
            "catalogs": [], "idPrefixes": ["cdt"], "resources": ["meta", "stream", "subtitles"]}
META = {"meta": {"id": "cdt1", "type": "series", "name": "Test show", "videos": [
    {"id": "cdt1:1:%d" % n, "season": 1, "episode": n, "title": "Part %d" % n, "released": "2020-01-0%dT00:00:00.000Z" % n} for n in (1, 2)]
    + [{"id": "cdt1:1:3", "season": 1, "episode": 3, "title": "Not out yet", "released": "2099-01-01T00:00:00.000Z"}]}}
SUBTITLES = {"subtitles": [{"id": "1", "url": ROOT + "/subtitle/spa", "lang": "spa"}, {"id": "2", "url": ROOT + "/subtitle/eng", "lang": "eng"}]}
STREAMS = {"streams": [
    {"name": "Broken 1080p", "title": "Test.Show.S01.1080p.WEB.mkv", "url": ROOT + "/missing-1080p.mkv"},
    {"name": "Test 720p", "title": "Test.Show.S01.720p.WEB.mkv", "url": ROOT + "/clip-720p.mkv"}]}
LATE = {"id": "codio.late", "version": "1.0.0", "name": "Codio late", "description": "Emulator check", "types": ["series"],
        "catalogs": [], "idPrefixes": ["cdt2"], "resources": ["stream"]}
# Takes every request and never answers.
DEAD = {"id": "codio.dead", "version": "1.0.0", "name": "Codio dead", "description": "Emulator check", "types": ["series", "movie"],
        "catalogs": [{"type": "movie", "id": "dead", "name": "Dead"}], "idPrefixes": ["cdt"], "resources": ["catalog", "stream", "subtitles"]}
META2 = {"meta": {"id": "cdt2", "type": "series", "name": "Long show", "videos": [
    {"id": "cdt2:1:1", "season": 1, "episode": 1, "title": "Part 1", "released": "2020-01-01T00:00:00.000Z"}]}}
STREAMS2 = {"streams": [{"name": "Test 720p", "title": "Long.Show.S01E01.720p.WEB.mp4", "url": LONG + "/long-720p.mp4"}]}
# "hang-http": the films over plain http too.
FILMS = ROOT if os.environ.get("PART", "").endswith("-http") else "https://10.0.2.2:8443"
STREAMS_LATE = {"streams": [{"name": "Late 1080p", "title": "Long.Show.S01E01.1080p.WEB.mp4", "url": LONG + "/long-1080p.mp4"}]}
DEAD_FROM = 0.55  # the part of the 1080p file that still arrives
# Three episodes over https. The best source of the first two is a stand-in clip, and the first one's takes its time: Codio
# only finds out after Play was pressed. The addon is slow for the third one: its sources have to be collected ahead of time.
META3 = {"meta": {"id": "cdt3", "type": "series", "name": "Ahead show", "videos": [
    {"id": "cdt3:1:%d" % n, "season": 1, "episode": n, "title": "Part %d" % n, "released": "2020-01-0%dT00:00:00.000Z" % n} for n in (1, 2, 3)]}}


# One episode each, for spots saved with another file: cdt4's file answers at once, cdt5's only after Play was pressed,
# cdt6's spot is a good one, cdt7 is watched to its end and has an episode after it.
def meta4(show):
    return {"meta": {"id": show, "type": "series", "name": "Spot show", "videos": [
        {"id": "%s:1:%d" % (show, n), "season": 1, "episode": n, "title": "Part %d" % n, "released": "2020-01-0%dT00:00:00.000Z" % n}
        for n in ((1, 2) if show in ("cdt7", "cdte", "cdtk") else (1,))]}}


def streams4(show):
    return {"streams": [{"name": "⚡ Instant 1080p", "title": "Spot.Show.S01E01.1080p.WEB." + ("mkv" if show[:4] in ("cdt0", "cdt8") else "mp4"),
                         "url": FILMS + "/spot/%s/1080p.%s" % (show.replace(":", "-"), "mkv" if show[:4] in ("cdt0", "cdt8") else "mp4")}]}


# Half watched, and Play is pressed while the file's start is still coming from a slow server: cdt8 is an MKV with its index
# at the end, cdt9 an MP4 whose connection breaks off once in the part it goes on from.
# cdt0 is that MKV on a server that is far away: it takes its time before every answer, sends the start of the file
# quickly and the rest slowly. The player reads far ahead from the start then, before it goes to its place.
SLOW = 1500000  # bytes a second, for each connection
broken = []
silent = []


def streams3(n):
    return {"streams": [{"name": "⚡ Instant %s" % q, "title": "Ahead.Show.S01E0%d.%s.WEB.mp4" % (n, q),
                         "url": "https://10.0.2.2:8443/ahead/%d/%s.mp4" % (n, q)} for q in ("1080p", "720p")]}


# cdtj is a long film of a normal bitrate, for jumps. cdte is an episode like that with a short one after it, cdtk one of a high bitrate. cdtx's best source always breaks off at the same place.
def streams5(show):
    return {"streams": [{"name": "⚡ Instant %s" % q, "title": "Film.Show.S01E01.%s.WEB.mp4" % q, "url": FILMS + "/film/%s/%s.mp4" % (show, q)}
                        for q in (("1080p", "720p") if show == "cdtx" else ("2160p",) if show == "cdtq" else ("1080p",))]}


# For timing versions against each other ("ab-..."): the letter after cdtr says which file and what the server gives:
# all connections together (total) or each one (rate) so many bytes a second.
TIMED = {"a": ("ahead-1080p.mkv", {"total": SLOW}), "b": ("ahead-1080p.mp4", {"total": SLOW}),
         "c": ("ahead-1080p.mkv", {"rate": SLOW}), "d": ("ahead-1080p.mp4", {"rate": SLOW}),
         "e": ("ahead-1080p.mkv", {}), "f": ("ahead-1080p.mp4", {}),
         "g": ("dense.mp4", {"rate": 2250000}),  # hardly more than it needs
         "h": ("film.mkv", {"total": SLOW}), "i": ("film.mkv", {"total": SLOW}), "j": ("film.mkv", {"rate": SLOW}),
         "k": ("dense.mp4", {}),
         # A 4K film's bitrate over about what Cody's TV gets, as MP4 and MKV; and hardly more than it needs in all.
         "l": ("heavy.mp4", {"total": 8500000}), "n": ("heavy.mkv", {"total": 8500000}), "m": ("dense.mp4", {"total": 3000000}),
         "o": ("heavy.mp4", {}), "p": ("heavy.mp4", {"total": 5000000})}
free_at = [0.0]
free_lock = threading.Lock()


def share(n, total):
    """Waits until the server may send n bytes more, over all its connections."""
    with free_lock:
        free_at[0] = max(free_at[0], time.time() - 0.05) + n / total
        until = free_at[0]
    time.sleep(max(0, until - time.time()))


first_asked = []


first_time = {}


def held(path):
    """When this was asked for first."""
    return first_time.setdefault(path, time.time())


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        path = urllib.parse.unquote(self.path.split("?")[0])
        sys.stderr.write("at %.2f %s %s\n" % (time.time() % 3600, path, self.headers.get("Range", "")))
        if path == "/manifest.json":
            return self.json(MANIFEST)
        if path == "/dead/manifest.json":
            return self.json(DEAD)
        if path.startswith("/dead/"):
            time.sleep(30)
            self.close_connection = True
            return None
        if path == "/late/manifest.json":
            return self.json(LATE)
        if path.startswith("/late/stream/"):
            first_asked.append(time.time())
            return self.json(STREAMS_LATE if time.time() - first_asked[0] > 90 else {"streams": []})
        if path.startswith("/stream/") and re.search("cdt[ek]", path):
            n = re.search(r"(\d)\.json", path).group(1)
            return self.json({"streams": [{"name": "⚡ Instant 1080p", "title": "Last.Minutes.S01E0%s.1080p.WEB.mp4" % n,
                                           "url": FILMS + "/film/%s/%s.mp4" % (re.search("cdt[ek]", path).group(0), n)}]})
        if path == "/film/cdte/1.mp4":
            return self.clip("film.mp4", rate=6000000)
        if path == "/film/cdtk/1.mp4":
            return self.clip("dense.mp4", rate=8000000)
        if path in ("/film/cdte/2.mp4", "/film/cdtk/2.mp4"):
            return self.clip("ahead-1080p.mp4")
        # "details": cdta's come after 4 s; cdtb's are an error for as long as the file "broken" is there.
        late = re.search(r"cdt[ab]", path)
        if late and path.startswith("/meta/"):
            if late.group(0) == "cdtb" and os.path.exists("broken"):
                self.send_response(503)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
            time.sleep(4 if late.group(0) == "cdta" else 0)
            return self.json(meta4(late.group(0)))
        if late and path.startswith("/stream/"):
            return self.json({"streams": [{"name": "⚡ Instant 1080p", "title": "Spot.Show.S01E01.1080p.WEB.mp4", "url": FILMS + "/spot/cdt6-late/1080p.mp4"}]})
        timed = re.search(r"cdtr([a-p])", path)
        if timed:
            show, (name, limits) = timed.group(0), TIMED[timed.group(1)]
            if path.startswith("/meta/"):
                return self.json(meta4(show))
            if path.startswith("/stream/"):
                return self.json({"streams": [{"name": "⚡ Instant 1080p", "title": "Timed.Show.S01E01.1080p.WEB." + name[-3:],
                                               "url": FILMS + "/timed/%s/1080p.%s" % (show, name[-3:])}]})
            if path.startswith("/timed/"):
                return self.clip(name, **limits)
        # "still": the part it goes on from. cdtu: the first who asks after Play gets an answer and then nothing. cdtv: it
        # trickles at first. cdtw: the server thinks for 10 s first.
        still = re.search(r"cdt[uvw]", path)
        if still:
            show = still.group(0)
            if path.startswith("/meta/"):
                return self.json(meta4(show))
            if path.startswith("/stream/"):
                silent.append(show)
                return self.json({"streams": [{"name": "⚡ Instant 1080p", "title": "Still.Show.S01E01.1080p.WEB.mp4", "url": FILMS + "/still/%s/1080p.mp4" % show}]})
            if path.startswith("/still/"):
                m = re.match(r"bytes=(\d+)-", self.headers.get("Range", ""))
                middle = m and 5000000 < int(m.group(1)) < 20000000
                if middle and show == "cdtw":
                    time.sleep(10)
                quiet = bool(middle and show == "cdtu" and silent)
                if quiet:
                    silent.clear()
                return self.clip("ahead-1080p.mp4", trickle=32000 if middle and show == "cdtv" else 0, silent=quiet)
        if "cdtl" in path and path.startswith("/meta/"):
            return self.json(meta4("cdtl"))
        if "cdtl" in path and path.startswith("/stream/"):
            return self.json({"streams": [{"name": "Test %s" % q, "title": "Switch.Show.S01E01.%s.WEB.mp4" % q, "url": FILMS + "/switch/%s.mp4" % q}
                                          for q in ("1080p", "720p")]})
        if path.startswith("/switch/"):
            # (The 1080p one stops for good after some twelve seconds of film.)
            m = re.match(r"bytes=(\d+)-", self.headers.get("Range", ""))
            return self.clip("long-%s" % path[8:], stops=1000000 if "1080p" in path and m and int(m.group(1)) > 5000000 else 0)
        film = re.search(r"cdt[e-kpqx]", path)
        if film and path.startswith("/meta/"):
            return self.json(meta4(film.group(0)))
        if film and path.startswith("/stream/"):
            return self.json(streams5(film.group(0)))
        if path == "/film/cdtq/2160p.mp4":
            return self.clip("film4k.mp4", rate=12000000)
        if path == "/film/cdtj/1080p.mp4":
            return self.clip("film.mp4", rate=6000000)
        # After a jump into the middle of it: cdtf and cdtp (picked by hand) take the request and never send anything, to
        # whoever asks in the first 19 s. cdtg fills the player's buffer slowly, cdth even more so, cdti thinks for 10 s first.
        if path in ("/film/cdtf/1080p.mp4", "/film/cdtp/1080p.mp4", "/film/cdtg/1080p.mp4", "/film/cdth/1080p.mp4", "/film/cdti/1080p.mp4"):
            m = re.match(r"bytes=(\d+)-", self.headers.get("Range", ""))
            middle = m and 60000000 < int(m.group(1)) < 250000000
            if middle and path[9] in "fp" and time.time() - held(path + " middle") < 19:
                time.sleep(150)
                self.close_connection = True
                return None
            if middle and path[9] == "i":
                time.sleep(10)
            return self.clip("film.mp4", rate=6000000, trickle={"g": 32000, "h": 20000}.get(path[9], 0) if middle else 0)
        if path == "/film/cdtx/1080p.mp4":
            return self.clip("ahead-1080p.mp4", ends=15000000)
        if path == "/film/cdtx/720p.mp4":
            return self.clip("ahead.mp4")
        spot = re.search(r"cdt[04-9]", path)
        if spot and path.startswith("/meta/"):
            return self.json(meta4(spot.group(0)))
        if spot and path.startswith("/stream/"):
            return self.json(streams4(re.search(r"cdt\d(:\d+)*", path).group(0)))
        if path.startswith("/spot/"):
            if "cdt5" in path:
                time.sleep(max(0, held(path) + 27 - time.time()))
            if "cdt0" in path:
                time.sleep(1.2)
                begins = re.match(r"bytes=(\d+)-", self.headers.get("Range", ""))
                return self.clip("ahead-1080p.mkv", rate=SLOW if begins and int(begins.group(1)) > 4000000 else 12000000)
            if "cdt8" in path:
                return self.clip("ahead-1080p.mkv", rate=SLOW)
            return self.clip("ahead-1080p.mp4", rate=SLOW if "cdt9" in path else 0, breaks="cdt9" in path)
        if path.startswith("/meta/"):
            return self.json(META3 if "cdt3" in path else META2 if "cdt2" in path else META)
        if path.startswith("/stream/") and "cdt3" in path:
            n = int(re.search(r"(\d)\.json", path).group(1))
            if n == 3:
                time.sleep(4)
            return self.json(streams3(n))
        if path in ("/ahead/1/1080p.mp4", "/ahead/2/1080p.mp4"):
            if "/1/" in path:
                time.sleep(max(0, held(path) + 27 - time.time()))
            return self.clip("standin.mp4")
        if path.startswith("/ahead/"):
            return self.clip("ahead-1080p.mp4" if "1080p" in path else "ahead.mp4")
        if path.startswith("/stream/"):
            return self.json(STREAMS2 if "cdt2" in path else STREAMS)
        if path == "/long-720p.mp4":
            return self.clip("long-720p.mp4")
        if path == "/long-1080p.mp4":
            return self.clip("long-1080p.mp4", DEAD_FROM)
        if path == "/clip-720p.mkv":
            return self.clip("clip.mkv")
        if path.startswith("/subtitles/"):
            return self.json(SUBTITLES)
        if path.startswith("/subtitle/"):
            return self.reply("text/plain", "".join("%d\n00:0%d:%02d,000 --> 00:0%d:%02d,500\nADDON SUBTITLES %s %d\n\n" % (
                n + 1, n * 2 // 60, n * 2 % 60, (n * 2 + 1) // 60, (n * 2 + 1) % 60, path[-3:], n) for n in range(45)).encode())
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_HEAD = do_GET

    def json(self, o):
        self.reply("application/json", json.dumps(o).encode())

    def reply(self, kind, body):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def clip(self, name, alive=1.0, rate=0, breaks=False, ends=0, trickle=0, total=0, silent=False, stops=0):
        size = os.path.getsize(name)
        m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        a = int(m.group(1)) if m else 0
        b = min(int(m.group(2)), size - 1) if m and m.group(2) else size - 1
        self.send_response(206 if m else 200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(b - a + 1))
        if m:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (a, b, size))
        self.end_headers()
        if self.command == "HEAD":
            return
        if silent:
            sys.stderr.write("at %.2f silent from %d\n" % (time.time() % 3600, a))
            self.wfile.flush()
            time.sleep(150)
            self.close_connection = True
            return
        breaks = breaks and not broken and 5000000 < a < size - 5000000
        with open(name, "rb") as f:
            f.seek(a)
            left = b - a + 1
            while left > 0:
                if stops and f.tell() - a >= stops:
                    time.sleep(150)
                    self.close_connection = True
                    return
                if ends and f.tell() >= ends:
                    self.close_connection = True
                    return
                if f.tell() > size * alive:
                    time.sleep(120)
                    self.close_connection = True
                    return
                slow = trickle and f.tell() - a < 1000000
                d = f.read(min(8192 if slow else 16384 if total else 65536, left))
                if total:
                    share(len(d), total)
                self.wfile.write(d)
                left -= len(d)
                if slow or rate:
                    time.sleep(len(d) / (trickle if slow else rate))
                if breaks and f.tell() - a > 1500000:
                    broken.append(a)
                    sys.stderr.write("at %.2f broken off %s at %d\n" % (time.time() % 3600, name, f.tell()))
                    self.close_connection = True
                    return

    def log_message(self, fmt, *args):
        sys.stderr.write("addon: " + fmt % args + "\n")


if os.path.exists("server.pem"):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("server.pem")
    secure = http.server.ThreadingHTTPServer(("", 8443), Handler)
    # The handshake belongs to the connection's own thread, or one slow connection holds up the rest.
    secure.socket = context.wrap_socket(secure.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=secure.serve_forever, daemon=True).start()
http.server.ThreadingHTTPServer(("", 8000), Handler).serve_forever()
