import collections
import http.server
import json
import os
import random
import shutil
import socketserver
import subprocess
import tempfile
import threading
import urllib.parse

HOST = "127.0.0.1"
PORT = 8765
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

LOCK = threading.Lock()
# slot_id -> {"proc": Popen, "tmp_dir": str, "proxy": str, "video_id": str, "rotations": int}
ACTIVE_SLOTS: dict[int, dict] = {}
PROXY_QUEUE: collections.deque[str] = collections.deque()
SESSION_CONFIG: dict = {}
TOTAL_ROTATIONS = 0
CANCEL_LAUNCH = threading.Event()


def find_browser(choice: str) -> str | None:
    chrome_paths = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    edge_paths = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]

    if choice == "chrome":
        candidates = chrome_paths
    elif choice == "msedge":
        candidates = edge_paths
    else:
        candidates = chrome_paths + edge_paths

    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def next_proxy_fifo() -> str | None:
    """Pop unused/oldest proxy from front and push it to back so it cycles oldest -> newest."""
    with LOCK:
        if not PROXY_QUEUE:
            return None
        proxy = PROXY_QUEUE.popleft()
        PROXY_QUEUE.append(proxy)
        return proxy


def terminate_proc_and_cleanup(proc: subprocess.Popen, tmp_dir: str):
    try:
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
    except Exception:
        pass
    if tmp_dir:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def stop_all_proxy_procs() -> int:
    global TOTAL_ROTATIONS
    CANCEL_LAUNCH.set()
    with LOCK:
        items = [(slot["proc"], slot["tmp_dir"]) for slot in ACTIVE_SLOTS.values()]
        ACTIVE_SLOTS.clear()
        PROXY_QUEUE.clear()
        TOTAL_ROTATIONS = 0

    for proc, tmp_dir in items:
        terminate_proc_and_cleanup(proc, tmp_dir)
    return len(items)


def spawn_slot(slot_id: int, video_id: str, proxy: str, cfg: dict, rotations: int = 0):
    browser_exe = cfg["browser_exe"]
    headless = cfg["headless"]
    tmp_dir = tempfile.mkdtemp(prefix=f"ytvt_slot{slot_id}_")

    qs = urllib.parse.urlencode(
        {
            "v": video_id,
            "mute": "1" if cfg["mute"] else "0",
            "start": cfg["start_pos"],
            "loop": "1" if cfg["loop"] else "0",
            "hide": "1" if cfg["hide_preview"] else "0",
            "idx": str(slot_id + 1),
            "slot": str(slot_id),
            "proxy": proxy,
            "rotateOnEnd": "1" if cfg["loop"] else "0",
        }
    )
    url = f"http://{HOST}:{PORT}/viewer.html?{qs}"

    args = [
        browser_exe,
        f"--user-data-dir={tmp_dir}",
        f"--proxy-server={proxy}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--autoplay-policy=no-user-gesture-required",
    ]
    if headless:
        args.extend(["--headless=new", "--mute-audio", url])
    else:
        args.extend([f"--app={url}", "--window-size=440,320"])

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if headless else 0
    proc = subprocess.Popen(
        args,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creation_flags,
    )

    with LOCK:
        old = ACTIVE_SLOTS.get(slot_id)
        ACTIVE_SLOTS[slot_id] = {
            "proc": proc,
            "tmp_dir": tmp_dir,
            "proxy": proxy,
            "video_id": video_id,
            "rotations": rotations,
        }

    if old:
        threading.Thread(
            target=terminate_proc_and_cleanup,
            args=(old["proc"], old["tmp_dir"]),
            daemon=True,
        ).start()


def get_proxy_status() -> dict:
    dead_cleanups = []
    slots_info = []
    with LOCK:
        for slot_id in list(ACTIVE_SLOTS.keys()):
            slot = ACTIVE_SLOTS[slot_id]
            if slot["proc"].poll() is not None:
                dead_cleanups.append((slot["proc"], slot["tmp_dir"]))
                del ACTIVE_SLOTS[slot_id]
            else:
                slots_info.append(
                    {
                        "slot": slot_id + 1,
                        "proxy": slot["proxy"],
                        "videoId": slot["video_id"],
                        "rotations": slot["rotations"],
                    }
                )
        total_rotations = TOTAL_ROTATIONS

    for proc, tmp_dir in dead_cleanups:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    return {
        "running": len(slots_info),
        "totalRotations": total_rotations,
        "slots": slots_info,
    }


def launch_worker(tasks: list[dict], cfg: dict):
    for item in tasks:
        if CANCEL_LAUNCH.is_set():
            break
        if item["delay"] > 0 and CANCEL_LAUNCH.wait(item["delay"]):
            break
        proxy = next_proxy_fifo()
        if not proxy or CANCEL_LAUNCH.is_set():
            break
        spawn_slot(item["slot_id"], item["video_id"], proxy, cfg, rotations=0)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def log_message(self, format, *args):
        # Keep console clean during background operation
        pass

    def _send_json(self, code: int, data: dict):
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/proxy-status":
            self._send_json(200, get_proxy_status())
            return
        super().do_GET()

    def do_POST(self):
        global TOTAL_ROTATIONS
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"

        if self.path == "/api/stop-proxy":
            stopped = stop_all_proxy_procs()
            self._send_json(200, {"stopped": stopped, "running": 0, "totalRotations": 0})
            return

        if self.path == "/api/rotate-proxy":
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "Invalid JSON"})
                return

            slot_id = int(payload.get("slot", -1))
            if slot_id < 0 or CANCEL_LAUNCH.is_set():
                self._send_json(200, {"rotated": False})
                return

            with LOCK:
                cfg = dict(SESSION_CONFIG)
                slot = ACTIVE_SLOTS.get(slot_id)
                if not slot or not cfg:
                    self._send_json(200, {"rotated": False})
                    return
                prev_rotations = slot["rotations"]
                video_ids = cfg.get("video_ids") or [slot["video_id"]]
                next_vid = (
                    random.choice(video_ids)
                    if cfg.get("launch_mode") == "random"
                    else slot["video_id"]
                )
                TOTAL_ROTATIONS += 1

            new_proxy = next_proxy_fifo()
            if not new_proxy:
                self._send_json(200, {"rotated": False})
                return

            # Spawn replacement process with fresh profile & unused/oldest proxy in background
            threading.Thread(
                target=spawn_slot,
                args=(slot_id, next_vid, new_proxy, cfg, prev_rotations + 1),
                daemon=True,
            ).start()
            self._send_json(200, {"rotated": True, "proxy": new_proxy})
            return

        if self.path == "/api/launch-proxy":
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "Invalid JSON payload"})
                return

            video_ids = payload.get("videoIds") or []
            proxies = payload.get("proxies") or []
            count = max(1, int(payload.get("count") or 1))
            launch_mode = payload.get("launchMode") or "sequential"
            delay_sec = max(0.0, float(payload.get("delaySec") or 0.0))
            start_pos = payload.get("startPosMode") or "beginning"
            mute = bool(payload.get("mute", True))
            hide_preview = bool(payload.get("hidePreview", False))
            loop = bool(payload.get("loop", True))
            proxy_mode = payload.get("proxyAssignMode") or "sequential"
            browser_choice = payload.get("browser") or "auto"
            headless = bool(payload.get("headless", True))

            if not video_ids or not proxies:
                self._send_json(400, {"error": "Нужны ссылки на видео и список прокси."})
                return

            browser_exe = find_browser(browser_choice)
            if not browser_exe:
                self._send_json(500, {"error": "Не найден Chrome или Microsoft Edge."})
                return

            stop_all_proxy_procs()
            CANCEL_LAUNCH.clear()

            proxy_list = list(proxies)
            if proxy_mode == "random":
                random.shuffle(proxy_list)

            cfg = {
                "browser_exe": browser_exe,
                "headless": headless,
                "mute": mute,
                "start_pos": start_pos,
                "loop": loop,
                "hide_preview": hide_preview,
                "launch_mode": launch_mode,
                "video_ids": video_ids,
            }

            with LOCK:
                PROXY_QUEUE.clear()
                PROXY_QUEUE.extend(proxy_list)
                SESSION_CONFIG.clear()
                SESSION_CONFIG.update(cfg)
                TOTAL_ROTATIONS = 0

            indices = list(range(count))
            if launch_mode == "random":
                random.shuffle(indices)

            tasks = []
            for step, idx in enumerate(indices):
                vid = (
                    random.choice(video_ids)
                    if launch_mode == "random"
                    else video_ids[idx % len(video_ids)]
                )
                if launch_mode == "simultaneous" or step == 0:
                    step_delay = 0.0
                elif launch_mode == "sequential":
                    step_delay = delay_sec
                else:
                    step_delay = delay_sec * random.uniform(0.3, 1.7)

                tasks.append(
                    {
                        "slot_id": idx,
                        "video_id": vid,
                        "delay": step_delay,
                    }
                )

            threading.Thread(
                target=launch_worker,
                args=(tasks, cfg),
                daemon=True,
            ).start()
            self._send_json(200, {"launched": count, "browser": os.path.basename(browser_exe)})
            return

        self._send_json(404, {"error": "Not found"})


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    print(f"YouTube View Tools server running at http://{HOST}:{PORT}")
    with ReusableTCPServer((HOST, PORT), Handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stop_all_proxy_procs()
