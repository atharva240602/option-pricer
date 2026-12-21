#!/usr/bin/env python3
"""Serve the site locally, after checking that it fits every laptop and desktop screen.

    python scripts/serve.py                 # check, then serve on http://localhost:8080
    python scripts/serve.py --port 9000
    python scripts/serve.py --check-only    # check and exit (used by the deploy workflow)
    python scripts/serve.py --skip-check    # serve straight away

The check opens the site in headless Chrome or Edge at each size in SIZES with
?layoutcheck, which runs web/layoutcheck.js: every view is rendered and tested
for sideways scrolling, elements outside the window or their card, clipped
content, and a broken desktop layout. Any problem at any size fails the check
and nothing is served.

Standard library only. Set CHROME=/path/to/browser to choose the browser.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"

# (label, CSS width, CSS height, device pixel ratio). Laptop screens are listed
# by their physical resolution and Windows/macOS display scaling, since the
# browser sees the scaled size.
SIZES = [
    ("1024x768 small laptop",          1024,  768, 1.0),
    ("1366x768 laptop @125%",          1093,  615, 1.25),
    ("1280x800 13in MacBook",          1280,  800, 2.0),
    ("1920x1080 laptop @150%",         1280,  720, 1.5),
    ("1366x768 laptop",                1366,  768, 1.0),
    ("1440x900 MacBook Air",           1440,  900, 2.0),
    ("1920x1080 laptop @125%",         1536,  864, 1.25),
    ("1920x1080 monitor",              1920, 1080, 1.0),
    ("2560x1440 monitor",              2560, 1440, 1.0),
    ("3840x2160 4K monitor",           3840, 2160, 1.0),
]
TIMEOUT_S = 180

reports: dict[str, dict] = {}
reports_lock = threading.Condition()


class Handler(SimpleHTTPRequestHandler):
    """Static files with caching off (so an edit always shows), plus the report endpoint."""

    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        if self.path != "/__layout_report":
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            rep = json.loads(body)
            with reports_lock:
                reports[str(rep.get("tag"))] = rep
                reports_lock.notify_all()
        except ValueError:
            pass
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):  # keep the console readable
        pass


def find_browser() -> str | None:
    if os.environ.get("CHROME"):
        return os.environ["CHROME"]
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "msedge"):
        if shutil.which(name):
            return shutil.which(name)
    for p in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ):
        if Path(p).exists():
            return p
    return None


def check_size(browser: str, port: int, size) -> tuple:
    label, w, h, dpr = size
    tag = f"{w}x{h}@{dpr}"
    profile = tempfile.mkdtemp(prefix="layoutcheck-")
    cmd = [
        browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--hide-scrollbars", f"--user-data-dir={profile}",
        "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        f"--window-size={w},{h}", f"--force-device-scale-factor={dpr}",
        f"http://127.0.0.1:{port}/?layoutcheck&tag={tag}#price",
    ]
    if sys.platform.startswith("linux"):
        cmd.insert(1, "--no-sandbox")
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.time() + TIMEOUT_S
        with reports_lock:
            while tag not in reports and time.time() < deadline:
                reports_lock.wait(timeout=1)
            rep = reports.get(tag)
    finally:
        proc.kill()
        proc.wait()
        shutil.rmtree(profile, ignore_errors=True)
    return label, tag, rep


LOAD_ERRORS = ("did not load", "did not produce results")


def check_size_retry(browser: str, port: int, size) -> tuple:
    """A page that did not finish loading (a busy machine) gets one more try;
    a layout problem does not."""
    label, tag, rep = check_size(browser, port, size)
    if rep is None or any(e in m for ms in rep["views"].values() for m in ms for e in LOAD_ERRORS):
        with reports_lock:
            reports.pop(tag, None)
        label, tag, rep = check_size(browser, port, size)
    return label, tag, rep


def run_check(port: int) -> bool:
    browser = find_browser()
    if not browser:
        print("Layout check: no Chrome, Chromium or Edge found. Set CHROME=/path/to/browser, "
              "or run with --skip-check.")
        return False
    print(f"Layout check with {Path(browser).name} at {len(SIZES)} screen sizes ...")
    ok = True
    with ThreadPoolExecutor(max_workers=3) as pool:
        for label, tag, rep in pool.map(partial(check_size_retry, browser, port), SIZES):
            if rep is None:
                ok = False
                print(f"  FAIL  {label:<28} no report within {TIMEOUT_S}s (page did not finish loading)")
                continue
            issues = [f"{view}: {msg}" for view, msgs in rep["views"].items() for msg in msgs]
            win = "x".join(map(str, rep["window"]))
            detail = f"window {win} css px, zoom {rep['zoom']:.3f}, lays out at {rep['layoutWidth']} px"
            print(f"  {'pass' if rep['pass'] else 'FAIL'}  {label:<28} {detail}")
            for i in issues:
                print(f"          - {i}")
            ok &= bool(rep["pass"])
    print("Layout check passed: the app fits every size." if ok else "Layout check FAILED.")
    return ok


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--check-only", action="store_true", help="run the layout check and exit")
    ap.add_argument("--skip-check", action="store_true", help="serve without checking")
    args = ap.parse_args()

    if not (WEB / "wasm" / "pricer.js").exists():
        print("web/wasm/pricer.js is missing: build the WebAssembly module first "
              "(emcmake cmake -S . -B build-wasm && cmake --build build-wasm).")
        return 1

    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory=str(WEB)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]

    try:
        if not args.skip_check and not run_check(port):
            if not args.check_only:
                print("Not serving. Fix the layout, or run with --skip-check to serve anyway.")
            return 1
        if args.check_only:
            return 0
        print(f"\nServing web/ at http://localhost:{port}  (Ctrl+C to stop)")
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        return 0
    finally:
        server.shutdown()


if __name__ == "__main__":
    sys.exit(main())
