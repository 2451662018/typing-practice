#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打字练习:本地中文打字练习工具。

仅监听 127.0.0.1。除了抓取用户主动提供的 URL(以及用户主动点击的
DeepSeek 清洗,需设置 DEEPSEEK_API_KEY)之外,没有任何网络请求。
素材以明文 .txt 存放在项目目录下的 materials/ 文件夹。
"""

import gzip
import json
import os
import re
import sys
import threading
import time
import uuid
import webbrowser
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

BASE = Path(__file__).resolve().parent
STATIC_DIR = BASE / "static"
MATERIALS_DIR = BASE / "materials"
RECORDS_FILE = BASE / "records.json"
PROGRESS_FILE = BASE / "progress.json"

_DATA_LOCK = threading.Lock()


def load_json_file(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json_file(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")

SAMPLE_TITLE = "第一次热身"
SAMPLE_TEXT = (
    "打字这件小事,练的其实是手指的记忆。每天跟打十分钟,变化不在当天,"
    "而在两周后的某个清晨:你会忽然发现,想到哪里,字就到了哪里。\n"
    "这段文字是工具自带的热身素材,你可以随时删除它,再从一篇喜欢的技术博客开始,"
    "积累属于自己的题库。记下每次练习后的字每分与正确率,进步会自己浮出水面。"
)

# 整块跳过的标签(head/nav/footer/aside/script/style/pre/code 等页面杂质)
SKIP_TAGS = {
    "head", "script", "style", "nav", "footer", "aside", "header", "form",
    "noscript", "svg", "iframe", "pre", "code", "template", "button",
    "select", "option", "figure", "figcaption", "video", "audio", "canvas",
    "object", "picture", "dialog", "menu",
}
# 视为换行边界的块级标签
BLOCK_TAGS = {
    "p", "div", "section", "article", "main", "li", "ul", "ol",
    "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "table", "tr",
    "dl", "dt", "dd", "hr", "details", "summary",
}


class TextExtractor(HTMLParser):
    """把 HTML 提取为按行分块的纯文本;优先取 <article>/<main> 内的正文。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip_depth = 0
        self.article_depth = 0
        self.in_title = False
        self.title = ""
        self.parts = []  # (text, in_article)

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self.in_title = True
            return
        if tag in SKIP_TAGS:
            self.skip_depth += 1
            return
        if tag in ("article", "main"):
            self.article_depth += 1
        if tag in BLOCK_TAGS or tag == "br":
            self.parts.append(("\n", self.article_depth > 0))

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False
            return
        if tag in SKIP_TAGS:
            self.skip_depth = max(0, self.skip_depth - 1)
            return
        if tag in ("article", "main"):
            self.article_depth = max(0, self.article_depth - 1)
        if tag in BLOCK_TAGS:
            self.parts.append(("\n", self.article_depth > 0))

    def handle_data(self, data):
        if self.in_title:
            self.title += data
            return
        if self.skip_depth > 0:
            return
        if data.strip():
            self.parts.append((data, self.article_depth > 0))


def extract_article(html_text):
    parser = TextExtractor()
    try:
        parser.feed(html_text)
        parser.close()
    except Exception:
        pass

    def build(only_article):
        buf = []
        for text, in_art in parser.parts:
            if only_article and not in_art:
                continue
            buf.append(text)
        lines = ["".join(buf)]
        lines = lines[0].split("\n")
        lines = [re.sub(r"\s+", " ", ln).strip() for ln in lines]
        return "\n".join(ln for ln in lines if ln)

    article_text = build(True)
    full_text = build(False)
    body = article_text if len(re.sub(r"\s", "", article_text)) >= 150 else full_text
    title = (parser.title or "").strip()
    title = re.split(r"\s*[|·»]\s*|\s+[-_]\s+", title)[0].strip()
    return title, body


def decode_html(raw, content_type):
    encodings = []
    m = re.search(r"charset=[\"']?([\w.-]+)", content_type or "", re.I)
    if m:
        encodings.append(m.group(1))
    head = raw[:4096].decode("ascii", "ignore")
    m = re.search(r"charset=[\"']?([\w.-]+)", head, re.I)
    if m:
        encodings.append(m.group(1))
    encodings += ["utf-8", "gb18030", "big5"]
    for enc in encodings:
        try:
            return raw.decode(enc)
        except (LookupError, UnicodeDecodeError):
            continue
    return raw.decode("utf-8", "replace")


def fetch_url(url):
    parsed = urlparse.urlsplit(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("只支持 http/https 链接")
    req = urlrequest.Request(url, headers={
        "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                       "AppleWebKit/537.36 (KHTML, like Gecko) "
                       "Chrome/126.0 Safari/537.36"),
        "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
        "Accept-Encoding": "gzip, identity",
    })
    with urlrequest.urlopen(req, timeout=25) as resp:
        raw = resp.read(8_000_000)
        if (resp.headers.get("Content-Encoding") or "").lower() == "gzip" or raw[:2] == b"\x1f\x8b":
            try:
                raw = gzip.decompress(raw)
            except OSError:
                pass
        return decode_html(raw, resp.headers.get("Content-Type", ""))


def ensure_materials():
    if not MATERIALS_DIR.exists():
        MATERIALS_DIR.mkdir(parents=True)
        (MATERIALS_DIR / (SAMPLE_TITLE + ".txt")).write_text(SAMPLE_TEXT, encoding="utf-8")


CJK_CHAR_RE = re.compile(
    "[㐀-䶿一-鿿豈-﫿　-〿＀-￯]")


def detect_lang(compact):
    """中文字符占比 >= 30% 视为中文素材,否则视为英文(或其它拉丁文)素材。"""
    if not compact:
        return "zh"
    cjk = len(CJK_CHAR_RE.findall(compact))
    return "zh" if cjk / len(compact) >= 0.3 else "en"


def list_materials():
    ensure_materials()
    progress = load_json_file(PROGRESS_FILE, {})
    items = []
    for p in MATERIALS_DIR.glob("*.txt"):
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
            mtime = p.stat().st_mtime
        except OSError:
            continue
        compact = re.sub(r"\s+", "", text)
        items.append({
            "id": p.name,
            "title": p.stem,
            "chars": len(compact),
            "preview": compact[:80],
            "mtime": mtime,
            "lang": detect_lang(compact),
            "progress": progress.get(p.name),
        })
    items.sort(key=lambda x: x["mtime"], reverse=True)
    return items


# ---------- 练习进度(接续长文) ----------

def set_progress(mat_id, pos, total):
    with _DATA_LOCK:
        progress = load_json_file(PROGRESS_FILE, {})
        progress[mat_id] = {"pos": int(pos), "total": int(total),
                            "ts": int(time.time() * 1000)}
        save_json_file(PROGRESS_FILE, progress)


def clear_progress(mat_id):
    with _DATA_LOCK:
        progress = load_json_file(PROGRESS_FILE, {})
        if mat_id in progress:
            progress.pop(mat_id)
            save_json_file(PROGRESS_FILE, progress)


# ---------- 历史成绩 ----------

RECORD_FIELDS = {
    "title": str, "matId": (str, type(None)), "scheme": (str, type(None)),
    "unit": (str, type(None)), "mode": str, "planned": (int, float, type(None)),
    "elapsedMs": (int, float), "speed": (int, float), "acc": (int, float),
    "correct": (int, float), "everTyped": (int, float), "typed": (int, float),
    "sessionTotal": (int, float), "startPos": (int, float), "fullLen": (int, float),
    "finished": bool,
}


def add_record(body):
    rec = {"id": uuid.uuid4().hex[:12], "ts": int(time.time() * 1000)}
    for key, types in RECORD_FIELDS.items():
        val = body.get(key)
        if val is not None and not isinstance(val, types):
            raise ValueError("字段 %s 类型不正确" % key)
        rec[key] = val
    with _DATA_LOCK:
        records = load_json_file(RECORDS_FILE, [])
        records.append(rec)
        save_json_file(RECORDS_FILE, records)
    return rec


def delete_record(rec_id):
    with _DATA_LOCK:
        records = load_json_file(RECORDS_FILE, [])
        kept = [r for r in records if r.get("id") != rec_id]
        if len(kept) == len(records):
            return False
        save_json_file(RECORDS_FILE, kept)
        return True


def material_path(name):
    if not name or "/" in name or "\\" in name or ".." in name or not name.endswith(".txt"):
        return None
    p = MATERIALS_DIR / name
    return p if p.is_file() else None


def save_material(title, text):
    ensure_materials()
    name = re.sub(r"[\\/:*?\"<>|\r\n\t]+", "", title).strip()[:60] or "未命名素材"
    path = MATERIALS_DIR / (name + ".txt")
    i = 2
    while path.exists():
        path = MATERIALS_DIR / ("%s-%d.txt" % (name, i))
        i += 1
    path.write_text(text, encoding="utf-8")
    return path.name


def deepseek_clean(text):
    key = os.environ.get("DEEPSEEK_API_KEY")
    if not key:
        raise RuntimeError("未设置 DEEPSEEK_API_KEY")
    payload = {
        "model": "deepseek-chat",
        "messages": [
            {"role": "system", "content": (
                "你是一个文本清洗工具。用户会给你一段从网页或 Markdown 提取的文章文本,"
                "里面可能混有导航、广告、代码、元信息、URL、残留符号。"
                "请输出清洗后的正文纯文本:只保留适合中文打字练习的正文段落,"
                "段落之间用空行分隔,不要输出任何解释、标题标记或多余内容。")},
            {"role": "user", "content": text[:12000]},
        ],
        "temperature": 0.1,
        "stream": False,
    }
    req = urlrequest.Request(
        "https://api.deepseek.com/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + key,
        },
    )
    with urlrequest.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data["choices"][0]["message"]["content"].strip()


CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "ZiLiu/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    # ---------- helpers ----------
    def _send(self, status, body, ctype):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, status=200):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _error(self, msg, status=400):
        self._json({"error": msg}, status)

    def _read_body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return {}
        if n <= 0 or n > 20_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def _clean_path(self):
        return urlparse.unquote(self.path.split("?", 1)[0].split("#", 1)[0])

    # ---------- routes ----------
    def do_GET(self):
        path = self._clean_path()
        if path == "/api/config":
            return self._json({"ai": bool(os.environ.get("DEEPSEEK_API_KEY"))})
        if path == "/api/materials":
            return self._json({"items": list_materials()})
        if path == "/api/records":
            return self._json({"items": load_json_file(RECORDS_FILE, [])})
        if path.startswith("/api/materials/"):
            p = material_path(path[len("/api/materials/"):])
            if not p:
                return self._error("素材不存在", 404)
            return self._json({"id": p.name, "title": p.stem,
                               "text": p.read_text(encoding="utf-8", errors="replace")})
        return self._static(path)

    def do_POST(self):
        path = self._clean_path()
        body = self._read_body()
        if path == "/api/fetch":
            url = (body.get("url") or "").strip()
            if not url:
                return self._error("请填写链接")
            if not re.match(r"https?://", url):
                url = "https://" + url
            try:
                html_text = fetch_url(url)
            except (urlerror.URLError, urlerror.HTTPError, ValueError, OSError) as e:
                return self._error("抓取失败:%s" % getattr(e, "reason", e))
            title, text = extract_article(html_text)
            if not text.strip():
                return self._error("没有从该页面提取到正文,可以试试直接粘贴文本")
            return self._json({"title": title, "text": text})
        if path == "/api/materials":
            title = (body.get("title") or "").strip() or "未命名素材"
            text = (body.get("text") or "").strip()
            if not text:
                return self._error("素材内容为空")
            name = save_material(title, text)
            return self._json({"id": name, "title": Path(name).stem})
        if path == "/api/records":
            try:
                return self._json(add_record(body))
            except ValueError as e:
                return self._error(str(e))
        if path == "/api/progress":
            mat_id = body.get("id")
            if not material_path(mat_id or ""):
                return self._error("素材不存在", 404)
            try:
                pos, total = int(body.get("pos")), int(body.get("total"))
            except (TypeError, ValueError):
                return self._error("进度参数不正确")
            if pos <= 0 or pos >= total:
                clear_progress(mat_id)
            else:
                set_progress(mat_id, pos, total)
            return self._json({"ok": True})
        if path == "/api/ai-clean":
            text = (body.get("text") or "").strip()
            if not text:
                return self._error("文本为空")
            try:
                return self._json({"text": deepseek_clean(text)})
            except Exception as e:
                return self._error("AI 清洗失败:%s" % e)
        return self._error("未知接口", 404)

    def do_DELETE(self):
        path = self._clean_path()
        if path.startswith("/api/materials/"):
            p = material_path(path[len("/api/materials/"):])
            if not p:
                return self._error("素材不存在", 404)
            try:
                p.unlink()
            except OSError as e:
                return self._error("删除失败:%s" % e)
            clear_progress(p.name)
            return self._json({"ok": True})
        if path.startswith("/api/records/"):
            if not delete_record(path[len("/api/records/"):]):
                return self._error("记录不存在", 404)
            return self._json({"ok": True})
        if path.startswith("/api/progress/"):
            clear_progress(path[len("/api/progress/"):])
            return self._json({"ok": True})
        return self._error("未知接口", 404)

    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        target = (STATIC_DIR / rel).resolve()
        try:
            target.relative_to(STATIC_DIR.resolve())
        except ValueError:
            return self._error("不允许的路径", 403)
        if not target.is_file():
            return self._error("文件不存在", 404)
        ctype = CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
        self._send(200, target.read_bytes(), ctype)


def main():
    port = 8765
    argv = sys.argv[1:]
    if "--port" in argv:
        try:
            port = int(argv[argv.index("--port") + 1])
        except (IndexError, ValueError):
            pass
    ensure_materials()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = "http://127.0.0.1:%d" % port
    print("打字练习已启动: %s  (Ctrl+C 退出)" % url)
    if "--no-browser" not in argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    main()
