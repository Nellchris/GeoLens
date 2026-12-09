#!/usr/bin/env python3
"""Static dev server for GeoLens.

Identical to `python -m http.server` apart from one thing that matters when
editing ES modules: it forbids caching. Without Cache-Control the browser is
free to serve a heuristically-fresh copy of a module it already has, so edits
appear not to take effect.

    python tools/devserver.py [port]
"""
import functools
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
    handler = functools.partial(NoCacheHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"GeoLens dev server on http://localhost:{port}/src/index.html (no-store)", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
