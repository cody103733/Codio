"""A tiny Stremio addon for the emulator check: one show of two short episodes, played from this machine."""
import http.server
import json
import os
import re
import sys

ROOT = "http://10.0.2.2:8000"
MANIFEST = {"id": "codio.test", "version": "1.0.0", "name": "Codio test", "description": "Emulator check", "types": ["series"],
            "catalogs": [], "idPrefixes": ["cdt"], "resources": ["meta", "stream"]}
META = {"meta": {"id": "cdt1", "type": "series", "name": "Test show", "videos": [
    {"id": "cdt1:1:%d" % n, "season": 1, "episode": n, "title": "Part %d" % n, "released": "2020-01-0%dT00:00:00.000Z" % n} for n in (1, 2)]}}
STREAMS = {"streams": [
    {"name": "Broken 1080p", "title": "Test.Show.S01.1080p.WEB.mkv", "url": ROOT + "/missing-1080p.mkv"},
    {"name": "Test 720p", "title": "Test.Show.S01.720p.WEB.mp4", "url": ROOT + "/clip-720p.mp4"}]}


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/manifest.json":
            return self.json(MANIFEST)
        if path.startswith("/meta/"):
            return self.json(META)
        if path.startswith("/stream/"):
            return self.json(STREAMS)
        if path == "/clip-720p.mp4":
            return self.clip()
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_HEAD = do_GET

    def json(self, o):
        body = json.dumps(o).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def clip(self):
        size = os.path.getsize("clip.mp4")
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
        with open("clip.mp4", "rb") as f:
            f.seek(a)
            left = b - a + 1
            while left > 0:
                d = f.read(min(65536, left))
                self.wfile.write(d)
                left -= len(d)

    def log_message(self, fmt, *args):
        sys.stderr.write("addon: " + fmt % args + "\n")


http.server.ThreadingHTTPServer(("", 8000), Handler).serve_forever()
