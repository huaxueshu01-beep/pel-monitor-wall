#!/usr/bin/env python3
"""PEL监控室后端：静态托管 + 直播流解析 (/api/resolve)。

基于 streamget 以游客身份解析抖音/快手/斗鱼/虎牙的公开直播流，
返回 FLV/HLS 地址给前端用 mpegts.js 播放。
"""
import asyncio
import json
import os
import re
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import requests

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from streamget import DouyinLiveStream, DouyuLiveStream, HuyaLiveStream, KwaiLiveStream
from streamget.requests.async_http import async_req

PLATFORMS = {
    "douyin": DouyinLiveStream,
    "douyu": DouyuLiveStream,
    "huya": HuyaLiveStream,
    "kuaishou": KwaiLiveStream,
}

# 简单内存缓存：key -> (expire_ts, payload)
CACHE = {}
# 部分平台(如斗鱼)的流地址 token 单次有效，缓存时间过长会导致复用到已失效地址
CACHE_TTL = 5  # 秒
CACHE_LOCK = threading.Lock()
# 全局并发闸，避免多路同时解析导致限流。
# 注意：每个请求都在独立线程 + 独立 asyncio 事件循环里运行，
# 不能跨事件循环复用 asyncio.Semaphore（唤醒会丢失导致请求永久挂起），这里用线程级信号量。
RESOLVE_SEM = threading.BoundedSemaphore(4)

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
}


def official_url(platform, room):
    return {
        "douyin": f"https://live.douyin.com/{room}",
        "douyu": f"https://www.douyu.com/{room}",
        "huya": f"https://www.huya.com/{room}",
        "kuaishou": f"https://live.kuaishou.com/u/{room}",
    }.get(platform, "")


async def _fetch_douyin(live, url, room):
    """抖音解析：web 接口优先，失败时尝试 app 接口（分享短链展开后的地址）。"""
    errors = []
    if "reflow/" in url:
        try:
            data = await live.fetch_app_stream_data(url)
            if data:
                return data
        except Exception as e:
            errors.append(str(e))
    web_url = url if "live.douyin.com" in url else f"https://live.douyin.com/{room}"
    try:
        data = await live.fetch_web_stream_data(web_url)
        if data:
            return data
    except Exception as e:
        errors.append(str(e))
    try:
        share_url = url if "share/live" in url else f"https://www.iesdouyin.com/share/live/{room}"
        data = await live.fetch_app_stream_data(share_url)
        if data:
            return data
    except Exception as e:
        errors.append(str(e))
    if errors:
        raise RuntimeError(errors[0])
    return None


async def resolve_one(platform, room, session="", refresh=False, custom_url=""):
    """解析单个直播间，返回前端所需结构。"""
    key = f"{platform}:{room}"
    now = time.time()
    if not refresh:
        with CACHE_LOCK:
            hit = CACHE.get(key)
            if hit and hit[0] > now:
                return hit[1]

    await asyncio.to_thread(RESOLVE_SEM.acquire)
    try:
        cls = PLATFORMS.get(platform)
        if not cls:
            return {"error": "不支持的平台", "platform": platform, "room": room}
        # 抖音的 session(room_id) 用于风控恢复，web 接口主要用 web_rid
        live = cls()
        try:
            url = custom_url or official_url(platform, room)
            if platform == "douyin":
                data = await _fetch_douyin(live, url, room)
            else:
                data = await live.fetch_web_stream_data(url)
            if not data:
                raise RuntimeError("直播间数据为空")
            if isinstance(data, dict) and data.get("status") == 4:
                return {"error": "直播未开播", "platform": platform, "room": room, "is_live": False}
            if isinstance(data, dict) and data.get("is_live") is False:
                return {"error": "直播未开播", "platform": platform, "room": room, "is_live": False}

            s = await live.fetch_stream_url(data)
            streams = []

            def add_stream(stype, url):
                if not url:
                    return
                streams.append({
                    "type": stype,
                    "url": url,
                    "quality": s.quality or "OD",
                    "host": "CDN",
                    "proxy": "/api/proxy?url=" + urllib.parse.quote(url, safe=""),
                })

            add_stream("flv", s.flv_url)
            add_stream("hls", s.m3u8_url)
            if not streams:
                return {"error": "没有可用播放源", "platform": platform, "room": room}

            live_url = ""
            if isinstance(data, dict):
                live_url = data.get("live_url") or ""
            payload = {
                "platform": platform,
                "room": room,
                "anchor_name": s.anchor_name or "",
                "title": s.title or "",
                "is_live": True,
                "streams": streams,
                "official_url": live_url or url,
            }
            with CACHE_LOCK:
                CACHE[key] = (time.time() + CACHE_TTL, payload)
            return payload
        except Exception as e:
            msg = str(e) or type(e).__name__
            return {"error": msg[:200], "platform": platform, "room": room}
    finally:
        RESOLVE_SEM.release()


def _extract_room_from_url(url):
    """从直播链接中提取平台与房间号，无法识别返回 None。"""
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    path = parsed.path.rstrip("/")

    if "douyin.com" in host or "iesdouyin.com" in host or "amemv.com" in host:
        m = re.search(r"/(?:share/live|follow/live|reflow|live)/(\d{5,20})(?:/|$)", path)
        if not m and "live.douyin.com" in host:
            m = re.match(r"^/(\d{5,20})$", path)
        if m:
            return {"platform": "douyin", "room": m.group(1), "final_url": url}

    if "kuaishou" in host or "chenzhongtech" in host or "gifshow" in host:
        m = re.search(r"/(?:fw/live|u|profile)/([A-Za-z0-9_-]{2,80})(?:/|$)", path)
        if m:
            return {"platform": "kuaishou", "room": m.group(1), "final_url": url}
    return None


def expand_short(url):
    """跟随短链跳转，尝试提取房间号与平台。"""
    headers = {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Accept": "*/*",
    }
    session = requests.Session()
    session.trust_env = False
    current = url
    final = url
    try:
        for _ in range(6):
            resp = session.get(current, headers=headers, allow_redirects=False, timeout=15)
            loc = resp.headers.get("Location")
            if not loc:
                break
            current = urllib.parse.urljoin(current, loc)
            final = current
            found = _extract_room_from_url(current)
            if found:
                return found
    except Exception as e:
        return {"error": f"短链展开失败: {str(e)[:120]}"}
    finally:
        session.close()

    found = _extract_room_from_url(final)
    if found:
        return found
    host = (urllib.parse.urlparse(final).hostname or "").lower()
    if "douyin.com" in host or "iesdouyin.com" in host:
        return {"error": "抖音短链已失效或无法展开，请打开直播间后复制地址栏链接（live.douyin.com/房间号）"}
    if "kuaishou" in host or "chenzhongtech" in host:
        return {"error": "快手短链已失效或无法展开，请复制直播间页面地址"}
    return {"error": "无法从短链中提取房间号", "final_url": final}


class Handler(BaseHTTPRequestHandler):
    server_version = "PelWall/2.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path):
        if not os.path.isfile(path):
            self.send_error(404, "Not Found")
            return
        ext = os.path.splitext(path)[1].lower()
        ctype = STATIC_TYPES.get(ext, "application/octet-stream")
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        cache = "no-cache" if ext in (".html", ".js", ".css") else "public, max-age=86400"
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def _proxy_stream(self, url):
        """把直播流经后端转发，解决 CORS / HTTP 混合内容 / 个别 CDN 直连不稳定的问题。"""
        parsed = urllib.parse.urlparse(url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in ("http", "https") or not host:
            return self._send_json({"error": "无效的流地址"}, 400)
        if host in ("localhost", "0.0.0.0", "::1") or host.startswith(("127.", "10.", "192.168.", "169.254.")) or host.endswith(".local"):
            return self._send_json({"error": "不允许的地址"}, 400)
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept": "*/*",
            "Accept-Encoding": "identity",
        }
        upstream = None
        started = False
        # 不经过环境变量里的 HTTP_PROXY，直连 CDN，避免内部代理拒绝直播流
        session = requests.Session()
        session.trust_env = False
        try:
            upstream = session.get(url, headers=headers, stream=True, timeout=(10, 60))
            if upstream.status_code >= 400:
                return self._send_json({"error": f"上游返回 {upstream.status_code}"}, 502)
            self.send_response(200)
            self.send_header("Content-Type", upstream.headers.get("Content-Type", "video/x-flv"))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            # 分块流式转发，兼容 Render 等反向代理，避免代理缓冲整个直播流
            self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            started = True
            for chunk in upstream.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                try:
                    self.wfile.write(("%X\r\n" % len(chunk)).encode("ascii"))
                    self.wfile.write(chunk)
                    self.wfile.write(b"\r\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    break
            else:
                try:
                    self.wfile.write(b"0\r\n\r\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
        except Exception as e:
            if not started:
                try:
                    self._send_json({"error": f"上游连接失败: {str(e)[:120]}"}, 502)
                except Exception:
                    pass
        finally:
            if upstream is not None:
                upstream.close()
            session.close()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(parsed.query)
        path = parsed.path

        if path == "/api/health":
            return self._send_json({"ok": True, "ts": int(time.time())})

        if path == "/api/proxy":
            url = (q.get("url") or [""])[0].strip()
            if not url:
                return self._send_json({"error": "缺少 url 参数"}, 400)
            return self._proxy_stream(url)

        if path == "/api/resolve":
            platform = (q.get("platform") or [""])[0].lower()
            room = (q.get("room") or [""])[0].strip()
            session = (q.get("session") or [""])[0].strip()
            custom_url = (q.get("url") or [""])[0].strip()
            refresh = (q.get("refresh") or ["0"])[0] == "1"
            if platform not in PLATFORMS or not room:
                return self._send_json({"error": "缺少 platform 或 room 参数"}, 400)
            try:
                result = asyncio.run(resolve_one(platform, room, session, refresh, custom_url))
            except Exception as e:
                result = {"error": str(e)[:200], "platform": platform, "room": room}
            return self._send_json(result)

        if path == "/api/expand":
            url = (q.get("url") or [""])[0].strip()
            if not url.startswith("http"):
                return self._send_json({"error": "缺少 url 参数"}, 400)
            try:
                result = expand_short(url)
            except Exception as e:
                result = {"error": str(e)[:200]}
            return self._send_json(result)

        # 静态文件
        rel = path.lstrip("/") or "index.html"
        rel = os.path.normpath(rel).replace("\\", "/")
        if rel.startswith("..") or rel.startswith("streamget/"):
            self.send_error(403)
            return
        full = os.path.join(ROOT, rel)
        self._send_file(full)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()


def main():
    port = int(os.environ.get("PORT", "3000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"PEL监控室后端已启动: http://0.0.0.0:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
