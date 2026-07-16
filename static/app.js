"use strict";

const $ = (s) => document.querySelector(s);

// 旧版 localStorage 键名迁移(2026-07 改名前为 ziliu-*)
for (const key of ["theme", "durations", "duration-sel"]) {
  const oldVal = localStorage.getItem("ziliu-" + key);
  if (oldVal !== null && localStorage.getItem("tp-" + key) === null) {
    localStorage.setItem("tp-" + key, oldVal);
  }
  if (oldVal !== null) localStorage.removeItem("ziliu-" + key);
}

async function api(path, opt) {
  const r = await fetch(path, opt);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
  return d;
}

function postJSON(path, obj) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(obj),
  });
}

/* ================= 主题 ================= */

const themeBtn = $("#themeBtn");
const darkMedia = matchMedia("(prefers-color-scheme: dark)");

function effectiveTheme() {
  const saved = localStorage.getItem("tp-theme");
  if (saved) return saved;
  return darkMedia.matches ? "dark" : "light";
}

function renderTheme() {
  const saved = localStorage.getItem("tp-theme");
  if (saved) document.documentElement.dataset.theme = saved;
  else delete document.documentElement.dataset.theme;
  themeBtn.textContent = effectiveTheme() === "dark" ? "浅色" : "深色";
}

themeBtn.addEventListener("click", () => {
  localStorage.setItem("tp-theme", effectiveTheme() === "dark" ? "light" : "dark");
  renderTheme();
});
darkMedia.addEventListener("change", renderTheme);
renderTheme();

/* ================= 视图切换 ================= */

const VIEWS = ["home", "preview", "practice", "history"];
function show(name) {
  for (const v of VIEWS) $("#view-" + v).classList.toggle("hidden", v !== name);
  $("#navHome").classList.toggle("active", name === "home" || name === "preview");
  $("#navHistory").classList.toggle("active", name === "history");
  window.scrollTo(0, 0);
}

$("#navHome").addEventListener("click", () => { loadMaterials(); show("home"); });
$("#navHistory").addEventListener("click", () => { loadHistory(); show("history"); });

/* ================= 文本清洗(本地确定性规则) ================= */

const CJK_RE = /[㐀-䶿一-鿿豈-﫿　-〿＀-￯]/;

function isChineseLine(s) {
  const chars = Array.from(s.replace(/\s/g, ""));
  if (!chars.length) return false;
  let z = 0;
  for (const c of chars) if (CJK_RE.test(c)) z++;
  // 技术文章里中文行常夹带英文术语,占比阈值放宽;纯代码/纯英文行仍会被滤掉
  return (z >= 4 && z / chars.length >= 0.25) || z >= 15;
}

/* ---------- 半角/全角标点转换 ---------- */

const H2F_MAP = { ",": ",", ".": "。", "?": "?", "!": "!", ";": ";", ":": ":", "(": "(", ")": ")" };
const F2H_MAP = {
  ",": ",", "。": ".", "?": "?", "!": "!", ";": ";", ":": ":", "(": "(", ")": ")",
  "、": ",", "“": '"', "”": '"', "‘": "'", "’": "'", "　": " ",
};

// 中文模式:与中文相邻的半角标点转为全角。数字里的小数点/千分位、
// 纯英文片段内部的标点(前后都不是中文)保持原样。
function toFullWidth(s) {
  const arr = Array.from(s);
  const nonSpace = (i, step) => {
    let k = i + step;
    while (k >= 0 && k < arr.length && arr[k] === " ") k += step;
    return arr[k];
  };
  for (let i = 0; i < arr.length; i++) {
    const full = H2F_MAP[arr[i]];
    if (!full) continue;
    const prev = nonSpace(i, -1), next = nonSpace(i, 1);
    if ((prev && CJK_RE.test(prev)) || (next && CJK_RE.test(next))) arr[i] = full;
  }
  return arr.join("").replace(/ +([,。?!;:)])/g, "$1");
}

// 英文模式:全角标点转半角;被转换的标点若后面紧跟字母数字,按英文习惯补空格。
// 原本就是半角的内容一律不动,避免误伤 3.14、U.S. 之类。
function toHalfWidth(s) {
  const arr = Array.from(s);
  const out = [];
  for (const [i, ch] of arr.entries()) {
    const h = F2H_MAP[ch];
    if (!h) { out.push(ch); continue; }
    const prev = out.length ? out[out.length - 1] : "";
    const next = arr[i + 1] || "";
    if (h === "(") {
      if (/[A-Za-z0-9]/.test(prev)) out.push(" "); // 左括号前补空格
      out.push(h);
      continue;
    }
    if (!"\"'".includes(h)) {
      while (out.length && out[out.length - 1] === " ") out.pop(); // 标点前去空格
    }
    out.push(h);
    // 标点后按英文习惯补空格;数字之间的逗号/句点(如 1,000、3.14)除外
    const between = /[0-9]/.test(prev) && /[0-9]/.test(next) && (h === "," || h === ".");
    if (/[A-Za-z0-9]/.test(next) && !between && !"\"'".includes(h)) out.push(" ");
  }
  return out.join("").replace(/ {2,}/g, " ");
}

function smartJoin(parts) {
  let out = "";
  for (const p of parts) {
    if (!out) { out = p; continue; }
    const a = out[out.length - 1];
    const b = p[0];
    out += (CJK_RE.test(a) || CJK_RE.test(b)) ? p : " " + p;
  }
  return out;
}

function cleanText(raw, opts) {
  const { lang = "zh", only = false } = opts || {};
  let t = String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[​‌‍﻿]/g, "");

  // 围栏代码块、残留 HTML
  t = t.replace(/```[\s\S]*?(```|$)/g, "\n");
  t = t.replace(/~~~[\s\S]*?(~~~|$)/g, "\n");
  t = t.replace(/<style[\s\S]*?<\/style>/gi, "\n");
  t = t.replace(/<script[\s\S]*?<\/script>/gi, "\n");
  t = t.replace(/<[^>\n]{0,300}>/g, "");

  // Markdown 图片 / 链接
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");

  const lines = t.split("\n").map((line) => {
    let s = line.trim();
    s = s.replace(/^#{1,6}\s+/, "");            // 标题
    s = s.replace(/^>+\s?/, "");                 // 引用
    s = s.replace(/^([-*+]|\d{1,3}[.、)])\s+/, ""); // 列表
    s = s.replace(/\*\*([^*]+)\*\*/g, "$1");
    s = s.replace(/__([^_]+)__/g, "$1");
    s = s.replace(/\*([^*]+)\*/g, "$1");
    s = s.replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1$2");
    s = s.replace(/`([^`]*)`/g, "$1");
    s = s.replace(/https?:\/\/[^\s)>\]},。;、"']+/g, ""); // 裸 URL
    s = s.replace(/\|/g, " ");                   // 表格竖线
    s = s.replace(/[ \t]{2,}/g, " ").trim();
    return s;
  });

  const kept = [];
  for (const s of lines) {
    if (!s) { kept.push(""); continue; }
    if (/^[-=_*·•~+:\s]{3,}$/.test(s)) continue; // 分隔线 / 表格分隔行
    if (only && lang === "zh" && !isChineseLine(s)) continue;
    if (only && lang === "en" && isChineseLine(s)) continue;
    kept.push(only ? (lang === "zh" ? toFullWidth(s) : toHalfWidth(s)) : s);
  }

  // 组段:连续非空行合为一段
  const paras = [];
  let cur = [];
  for (const s of kept) {
    if (s) cur.push(s);
    else if (cur.length) { paras.push(smartJoin(cur)); cur = []; }
  }
  if (cur.length) paras.push(smartJoin(cur));
  return paras.join("\n");
}

function charCount(s) {
  return Array.from(String(s).replace(/\s/g, "")).length;
}

/* ================= 首页:新建素材 ================= */

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    $("#pane-url").classList.toggle("hidden", tab.dataset.tab !== "url");
    $("#pane-paste").classList.toggle("hidden", tab.dataset.tab !== "paste");
    $("#intakeError").classList.add("hidden");
  });
});

function intakeError(msg) {
  const el = $("#intakeError");
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
}

$("#fetchBtn").addEventListener("click", async () => {
  const url = $("#urlInput").value.trim();
  if (!url) { intakeError("请先粘贴文章链接"); return; }
  const btn = $("#fetchBtn");
  btn.disabled = true;
  btn.textContent = "抓取中…";
  intakeError("");
  try {
    const d = await postJSON("/api/fetch", { url });
    openPreview(d.title || "未命名素材", d.text);
  } catch (e) {
    intakeError(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "抓取正文";
  }
});

$("#cleanBtn").addEventListener("click", () => {
  const raw = $("#pasteInput").value;
  if (!raw.trim()) { intakeError("请先粘贴文本"); return; }
  intakeError("");
  const firstLine = (cleanText(raw).split("\n")[0] || "").slice(0, 20);
  openPreview(firstLine || "粘贴素材", raw);
});

/* ================= 预览与清洗 ================= */

let previewState = { raw: "", title: "", lang: "zh" };

// 中文字符占比 >= 30% 视为中文文本(中文里夹英文术语仍算中文)
function detectTextLang(str) {
  let cjk = 0, tot = 0;
  for (const c of str) {
    if (/\s/.test(c)) continue;
    tot++;
    if (CJK_RE.test(c)) cjk++;
    if (tot >= 4000) break; // 采样前 4000 个字符足够判定
  }
  return tot && cjk / tot >= 0.3 ? "zh" : "en";
}

function openPreview(title, raw) {
  previewState = { raw, title, lang: detectTextLang(raw) };
  $("#titleInput").value = title;
  $("#prevError").classList.add("hidden");
  renderPrevLang();
  runClean();
  show("preview");
}

function renderPrevLang() {
  const box = $("#prevLangChips");
  box.innerHTML = "";
  for (const [val, label] of [["zh", "中文"], ["en", "英文"]]) {
    const c = document.createElement("span");
    c.className = "chip" + (previewState.lang === val ? " active" : "");
    c.textContent = label;
    c.addEventListener("click", () => {
      if (previewState.lang === val) return;
      previewState.lang = val;
      renderPrevLang();
      runClean();
    });
    box.appendChild(c);
  }
  $("#onlyLangLabel").textContent =
    previewState.lang === "zh" ? "只保留中文段落" : "只保留英文段落";
}

function runClean() {
  $("#previewText").value = cleanText(previewState.raw, {
    lang: previewState.lang,
    only: $("#onlyLang").checked,
  });
  updatePrevCount();
}

function updatePrevCount() {
  $("#prevCount").textContent = "共 " + charCount($("#previewText").value) + " 字";
}

$("#onlyLang").addEventListener("change", runClean);
$("#previewText").addEventListener("input", updatePrevCount);
$("#prevBack").addEventListener("click", () => show("home"));

function prevError(msg) {
  const el = $("#prevError");
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
}

$("#aiBtn").addEventListener("click", async () => {
  const btn = $("#aiBtn");
  btn.disabled = true;
  btn.textContent = "清洗中…";
  prevError("");
  try {
    const d = await postJSON("/api/ai-clean", { text: $("#previewText").value });
    $("#previewText").value = d.text;
    updatePrevCount();
  } catch (e) {
    prevError(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "AI 深度清洗";
  }
});

$("#saveBtn").addEventListener("click", async () => {
  const title = $("#titleInput").value.trim() || "未命名素材";
  const text = $("#previewText").value.trim();
  if (!text) { prevError("素材内容为空"); return; }
  prevError("");
  try {
    await postJSON("/api/materials", { title, text });
    await loadMaterials();
    show("home");
  } catch (e) {
    prevError(e.message);
  }
});

$("#practiceNowBtn").addEventListener("click", () => {
  const text = $("#previewText").value.trim();
  if (!text) { prevError("素材内容为空"); return; }
  openStartDialog({
    title: $("#titleInput").value.trim() || "未命名素材",
    text,
    matId: null,
    progress: null,
  });
});

/* ================= 素材库 ================= */

let libItems = [];

async function loadMaterials() {
  try {
    libItems = (await api("/api/materials")).items;
  } catch (e) {
    $("#libCount").textContent = "加载失败:" + e.message;
    return;
  }
  renderLib();
}

// 素材库按语言标签页切换展示,记住上次选中的标签
function renderLib() {
  const items = libItems;
  const zh = items.filter((it) => it.lang !== "en");
  const en = items.filter((it) => it.lang === "en");
  let sel = localStorage.getItem("tp-lib-lang");
  if (sel !== "zh" && sel !== "en") sel = null;
  if (!sel) sel = (zh.length || !en.length) ? "zh" : "en";

  const tabs = $("#libLangChips");
  tabs.innerHTML = "";
  if (items.length) {
    for (const [val, label, arr] of [["zh", "中文", zh], ["en", "英文", en]]) {
      const c = document.createElement("span");
      c.className = "chip" + (sel === val ? " active" : "");
      c.textContent = label + " " + arr.length;
      c.addEventListener("click", () => {
        localStorage.setItem("tp-lib-lang", val);
        renderLib();
      });
      tabs.appendChild(c);
    }
  }

  const shown = sel === "en" ? en : zh;
  $("#libCount").textContent = items.length ? items.length + " 篇" : "";
  const list = $("#matList");
  list.innerHTML = "";
  for (const it of shown) list.appendChild(makeMatRow(it));
  const empty = $("#matEmpty");
  empty.classList.toggle("hidden", shown.length > 0);
  empty.textContent = items.length
    ? (sel === "en" ? "还没有英文素材。" : "还没有中文素材。")
    : "素材库还是空的。抓取一篇文章,或粘贴一段文本开始。";
}

function makeMatRow(it) {
    const row = document.createElement("div");
    row.className = "mat-item";

    const info = document.createElement("div");
    info.className = "mat-info";
    const h = document.createElement("h3");
    h.textContent = it.title;
    const p = document.createElement("p");
    p.textContent = it.chars + " 字 · " + it.preview;
    info.append(h, p);

    const prog = it.progress && it.progress.pos > 0 && it.progress.pos < it.progress.total
      ? it.progress : null;
    if (prog) {
      const pct = Math.round((prog.pos / prog.total) * 100);
      const wrap = document.createElement("div");
      wrap.className = "mat-progress";
      wrap.innerHTML = '<span class="bar"><i style="width:' + pct + '%"></i></span>' +
        "<em>已练至 " + pct + "%(第 " + prog.pos + " 字)</em>";
      info.appendChild(wrap);
    }

    const actions = document.createElement("div");
    actions.className = "mat-actions";
    const goBtn = document.createElement("button");
    goBtn.className = "btn primary small";
    goBtn.textContent = prog ? "继续练" : "开练";
    goBtn.addEventListener("click", async () => {
      try {
        const d = await api("/api/materials/" + encodeURIComponent(it.id));
        openStartDialog({ title: d.title, text: d.text, matId: it.id, progress: prog });
      } catch (e) {
        alert(e.message);
      }
    });
    const delBtn = document.createElement("button");
    delBtn.className = "btn small danger";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async () => {
      if (!confirm("删除「" + it.title + "」?素材文件将被移除。")) return;
      try {
        await api("/api/materials/" + encodeURIComponent(it.id), { method: "DELETE" });
        await loadMaterials();
      } catch (e) {
        alert(e.message);
      }
    });
    actions.append(goBtn, delBtn);

    row.append(info, actions);
    return row;
}

/* ================= 开练设置(计时 + 接续进度) ================= */

const DEFAULT_DURATIONS = [2, 5, 10, 15];
const DEFAULT_SCHEMES = ["全拼", "双拼"]; // 英文素材自动标注「英文」,不在此列
let pendingStart = null; // {title, text, matId, progress, flatLen, resume, lang}

/* ---------- 输入方式标签(全拼/双拼/英文…,仅用于区分成绩) ---------- */

function getSchemes() {
  try {
    const arr = JSON.parse(localStorage.getItem("tp-schemes"));
    if (Array.isArray(arr)) {
      const clean = arr.map((s) => String(s).trim())
        .filter((s) => s && s.length <= 8 && s !== "英文"); // 旧版曾有「英文」选项,现为自动
      return [...new Set(clean)];
    }
  } catch (e) { /* 忽略,回落默认 */ }
  return DEFAULT_SCHEMES.slice();
}

function setSchemes(arr) {
  localStorage.setItem("tp-schemes", JSON.stringify(arr));
}

function getSelectedScheme() {
  const list = getSchemes();
  const v = localStorage.getItem("tp-scheme-sel");
  if (v && list.includes(v)) return v;
  return list[0] || null; // 列表被删空时不打标签
}

function selectScheme(v) {
  localStorage.setItem("tp-scheme-sel", v);
  renderSchemeChips();
}

function renderSchemeChips() {
  const box = $("#schemeChips");
  box.innerHTML = "";
  const sel = getSelectedScheme();

  for (const name of getSchemes()) {
    const chip = document.createElement("span");
    chip.className = "chip" + (sel === name ? " active" : "");
    chip.append(document.createTextNode(name));
    const x = document.createElement("span");
    x.className = "chip-x";
    x.textContent = "×";
    x.title = "删除该选项";
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      setSchemes(getSchemes().filter((s) => s !== name));
      renderSchemeChips();
    });
    chip.appendChild(x);
    chip.addEventListener("click", () => selectScheme(name));
    box.appendChild(chip);
  }

  const add = document.createElement("span");
  add.className = "chip chip-add-btn";
  add.textContent = "+ 自定义";
  add.addEventListener("click", () => {
    $("#schemeAddRow").classList.toggle("hidden");
    $("#schemeAddInput").focus();
  });
  box.appendChild(add);
}

$("#schemeAddOk").addEventListener("click", () => {
  const v = $("#schemeAddInput").value.trim();
  if (!v || v.length > 8) return;
  setSchemes([...new Set([...getSchemes(), v])]);
  $("#schemeAddInput").value = "";
  $("#schemeAddRow").classList.add("hidden");
  selectScheme(v);
});

$("#schemeAddInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("#schemeAddOk").click();
});

function getDurations() {
  try {
    const arr = JSON.parse(localStorage.getItem("tp-durations"));
    if (Array.isArray(arr)) {
      const clean = arr.map(Number).filter((n) => n >= 1 && n <= 120);
      return [...new Set(clean)].sort((a, b) => a - b);
    }
  } catch (e) { /* 忽略,回落默认 */ }
  return DEFAULT_DURATIONS.slice();
}

function setDurations(arr) {
  localStorage.setItem("tp-durations", JSON.stringify(arr));
}

function getSelectedDuration() {
  const v = Number(localStorage.getItem("tp-duration-sel") || 0);
  return v > 0 && getDurations().includes(v) ? v : 0; // 0 = 不限时
}

function selectDuration(v) {
  localStorage.setItem("tp-duration-sel", String(v));
  renderDurChips();
}

function renderDurChips() {
  const box = $("#durChips");
  box.innerHTML = "";
  const sel = getSelectedDuration();

  const free = document.createElement("span");
  free.className = "chip" + (sel === 0 ? " active" : "");
  free.textContent = "不限时";
  free.addEventListener("click", () => selectDuration(0));
  box.appendChild(free);

  for (const m of getDurations()) {
    const chip = document.createElement("span");
    chip.className = "chip" + (sel === m ? " active" : "");
    chip.append(document.createTextNode(m + " 分钟"));
    const x = document.createElement("span");
    x.className = "chip-x";
    x.textContent = "×";
    x.title = "删除该选项";
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      setDurations(getDurations().filter((n) => n !== m));
      if (getSelectedDuration() === m) localStorage.setItem("tp-duration-sel", "0");
      renderDurChips();
    });
    chip.appendChild(x);
    chip.addEventListener("click", () => selectDuration(m));
    box.appendChild(chip);
  }

  const add = document.createElement("span");
  add.className = "chip chip-add-btn";
  add.textContent = "+ 自定义";
  add.addEventListener("click", () => {
    $("#durAddRow").classList.toggle("hidden");
    $("#durAddInput").focus();
  });
  box.appendChild(add);
}

$("#durAddOk").addEventListener("click", () => {
  const v = Math.round(Number($("#durAddInput").value));
  if (!(v >= 1 && v <= 120)) return;
  setDurations([...new Set([...getDurations(), v])].sort((a, b) => a - b));
  $("#durAddInput").value = "";
  $("#durAddRow").classList.add("hidden");
  selectDuration(v);
});

$("#durAddInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("#durAddOk").click();
});

function flatLenOf(text) {
  return Array.from(
    text.split(/\n+/).map((s) => s.trim()).filter(Boolean).join("")
  ).length;
}

function renderResumeChips() {
  const box = $("#resumeChips");
  box.innerHTML = "";
  if (!pendingStart || !pendingStart.progress) return;
  const prog = pendingStart.progress;
  const mk = (label, val) => {
    const c = document.createElement("span");
    c.className = "chip" + (pendingStart.resume === val ? " active" : "");
    c.textContent = label;
    c.addEventListener("click", () => {
      pendingStart.resume = val;
      renderResumeChips();
    });
    box.appendChild(c);
  };
  mk("接续上次(第 " + (prog.pos + 1) + " 字起,剩余 " + (pendingStart.flatLen - prog.pos) + " 字)", true);
  mk("从头开始", false);
}

function openStartDialog({ title, text, matId, progress }) {
  const flatLen = flatLenOf(text);
  if (!flatLen) { alert("素材内容为空"); return; }
  // 进度必须和当前文本吻合才可接续
  const prog = progress && progress.total === flatLen &&
    progress.pos > 0 && progress.pos < flatLen ? progress : null;
  const lang = detectTextLang(text);
  pendingStart = { title, text, matId, progress: prog, flatLen, resume: !!prog, lang };

  $("#sdTitle").textContent = title;
  $("#sdMeta").textContent = "共 " + flatLen + " 字 · " +
    (lang === "en" ? "英文素材,按 WPM 计速,自动标注为「英文」" : "中文素材,按字/分计速");
  $("#schemeBlock").classList.toggle("hidden", lang === "en");
  $("#sdResumeBlock").classList.toggle("hidden", !prog);
  renderResumeChips();
  $("#sdHint").textContent = matId
    ? "计时从第一个字上屏开始;未打完时进度会自动保留,下次可接续。"
    : "计时从第一个字上屏开始;未保存到素材库的文本不会保留进度。";
  $("#durAddRow").classList.add("hidden");
  $("#schemeAddRow").classList.add("hidden");
  renderSchemeChips();
  renderDurChips();
  $("#startDlg").classList.remove("hidden");
}

$("#sdCancel").addEventListener("click", () => {
  $("#startDlg").classList.add("hidden");
  pendingStart = null;
  // 从结算面板的「再练一遍」进来又取消:回素材库,不留在已结束的练习页
  if (P && P.done) {
    loadMaterials();
    show("home");
  }
});

$("#sdStart").addEventListener("click", () => {
  if (!pendingStart) return;
  const ps = pendingStart;
  const startPos = ps.progress && ps.resume ? ps.progress.pos : 0;
  const limitMin = getSelectedDuration();
  $("#startDlg").classList.add("hidden");
  startPractice(ps.title, ps.text, {
    matId: ps.matId,
    startPos,
    limitMin: limitMin > 0 ? limitMin : null,
    scheme: ps.lang === "en" ? "英文" : getSelectedScheme(),
  });
});

/* ================= 打字练习引擎 =================

   核心原则:
   - 隐藏 textarea 持有整段持久输入缓冲,从不在练习中清空,退格天然可用;
   - 拼音 composition 过程中(compositionstart 到 compositionend)不做任何
     比对与统计,只处理最终上屏文本;
   - 每次同步与目标文本按位置(码点)对照,错字在目标字下方回显。      */

const ta = $("#hidta");
const ptext = $("#ptext");
const pbox = $("#pbox");

let P = null; // 当前练习状态

// 长文分屏渲染:一屏约多少字符。整篇渲染上万个格子会让每次按键的
// 重排耗时暴涨(实测万字素材下打字明显卡顿),故只渲染光标所在屏。
const PAGE_CHARS = 700;

// 从整篇段落中切出 startPos(按码点)之后的剩余段落
function sliceParas(paragraphs, startPos) {
  const out = [];
  let remain = startPos;
  for (const para of paragraphs) {
    const arr = Array.from(para);
    if (remain >= arr.length) { remain -= arr.length; continue; }
    out.push(remain > 0 ? arr.slice(remain).join("") : para);
    remain = 0;
  }
  return out;
}

// 中文字符占比 >= 30% 计字/分,否则按英文惯例计 WPM(5 字符 = 1 词)
function detectUnit(FLAT) {
  let cjk = 0, tot = 0;
  for (const c of FLAT) {
    if (/\s/.test(c)) continue;
    tot++;
    if (CJK_RE.test(c)) cjk++;
  }
  return tot && cjk / tot >= 0.3 ? "cpm" : "wpm";
}

function unitName(unit) {
  return unit === "wpm" ? "WPM" : "字/分";
}

// 把每个段落切成 token:CJK 字符与空格各自成组,拉丁字母/数字/标点
// 连成"词"。词在行尾不拆开换行,分屏也不会从词中间切开。
function tokenizeParas(paragraphs) {
  let idx = 0;
  return paragraphs.map((para) => {
    const toks = [];
    let cur = null;
    for (const ch of para) {
      if (CJK_RE.test(ch) || ch === " ") {
        toks.push({ chars: [ch], start: idx, word: false });
        cur = null;
      } else {
        if (!cur) { cur = { chars: [], start: idx, word: true }; toks.push(cur); }
        cur.chars.push(ch);
      }
      idx++;
    }
    return toks;
  });
}

function paginate(paraToks, size, total) {
  const pages = [];
  let pageStart = 0, count = 0;
  for (const para of paraToks) {
    for (const tok of para) {
      if (count >= size) {
        pages.push({ start: pageStart, end: tok.start });
        pageStart = tok.start;
        count = 0;
      }
      count += tok.chars.length;
    }
  }
  pages.push({ start: pageStart, end: total });
  return pages;
}

function pageIndexFor(idx) {
  for (let k = 0; k < P.pages.length; k++) {
    if (idx < P.pages[k].end) return k;
  }
  return P.pages.length - 1;
}

function startPractice(title, text, opts) {
  const { matId = null, startPos = 0, limitMin = null, scheme = null } = opts || {};
  const allParas = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const fullLen = Array.from(allParas.join("")).length;
  const pos = startPos > 0 && startPos < fullLen ? startPos : 0;
  const paragraphs = sliceParas(allParas, pos);
  const FLAT = Array.from(paragraphs.join(""));
  if (!FLAT.length) { alert("素材内容为空"); return; }

  if (P && P.timer) clearInterval(P.timer);
  P = {
    title, text, paragraphs, FLAT,
    matId, startPos: pos, fullLen, scheme,
    unit: detectUnit(FLAT),
    limitMs: limitMin ? limitMin * 60000 : null,
    planned: limitMin || null,
    paraToks: null, pages: null, pageIdx: -1,
    winStart: 0, winEnd: 0,
    cells: [],
    states: new Array(FLAT.length).fill("p"), // p 未打 / o 正确 / b 错误
    prevArr: [],
    correct: 0,
    everTyped: 0,
    start: null,
    timer: null,
    done: false,
    composing: false,
    cursor: -1,
    recordSaved: false,
    result: null,
    endPos: pos,
  };
  P.paraToks = tokenizeParas(paragraphs);
  P.pages = paginate(P.paraToks, PAGE_CHARS, FLAT.length);

  $("#pTitle").textContent = title;
  const modeParts = [];
  if (scheme) modeParts.push(scheme);
  if (P.limitMs) modeParts.push("定时 " + limitMin + " 分钟");
  if (pos > 0) modeParts.push("从第 " + (pos + 1) + " 字继续");
  $("#pMode").textContent = modeParts.join(" · ");
  $("#stTimeLabel").textContent = P.limitMs ? "剩余" : "用时";
  $("#stSpeedLabel").textContent = unitName(P.unit);
  buildWindow(0);
  ta.value = "";
  $("#stSpeed").textContent = "0";
  $("#stAcc").textContent = "100%";
  $("#stTime").textContent = P.limitMs ? fmtTime(P.limitMs) : "0:00";
  $("#stProg").textContent = pos + "/" + fullLen;
  $("#settle").classList.add("hidden");
  hideEcho();
  show("practice");
  setCursor(0);
  pbox.scrollTop = 0;
  ta.focus();
}

// 渲染第 pageIdx 屏(只建当前屏的格子),并重绘屏内已打过的部分
function buildWindow(pageIdx) {
  const pg = P.pages[pageIdx];
  P.pageIdx = pageIdx;
  P.winStart = pg.start;
  P.winEnd = pg.end;
  P.cells = [];
  P.cursor = -1;
  ptext.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const para of P.paraToks) {
    const toks = para.filter((t) => t.start >= pg.start && t.start < pg.end);
    if (!toks.length) continue;
    const pEl = document.createElement("p");
    pEl.className = "line";
    for (const tok of toks) {
      let parent = pEl;
      if (tok.word && tok.chars.length > 1) {
        parent = document.createElement("span");
        parent.className = "word";
        pEl.appendChild(parent);
      }
      for (const ch of tok.chars) {
        const cell = document.createElement("span");
        cell.className = "cell";
        const t = document.createElement("span");
        t.className = "t";
        t.textContent = ch;
        const u = document.createElement("span");
        u.className = "u";
        cell.append(t, u);
        parent.appendChild(cell);
        P.cells.push({ cell, u });
      }
    }
    frag.appendChild(pEl);
  }
  ptext.appendChild(frag);
  const painted = Math.min(P.prevArr.length, pg.end);
  for (let i = pg.start; i < painted; i++) {
    paint(i, P.states[i], P.states[i] === "b" ? P.prevArr[i] : "");
  }
  pbox.scrollTop = 0;
}

function paint(i, state, uChar) {
  if (i < P.winStart || i >= P.winEnd) return; // 不在当前屏,翻屏时会重绘
  const c = P.cells[i - P.winStart];
  if (!c) return;
  c.cell.classList.toggle("ok", state === "o");
  c.cell.classList.toggle("bad", state === "b");
  c.u.textContent = uChar || "";
}

function setCursor(idx) {
  const pi = pageIndexFor(idx);
  if (pi !== P.pageIdx) buildWindow(pi);
  if (P.cursor >= 0) {
    const prev = P.cells[P.cursor - P.winStart];
    if (prev) prev.cell.classList.remove("cursor");
  }
  P.cursor = idx;
  const cur = P.cells[idx - P.winStart];
  if (cur) cur.cell.classList.add("cursor");
  // 让隐藏输入框跟随光标,使输入法候选窗出现在正在打的位置附近
  const ref = P.cells[Math.max(0, Math.min(idx - P.winStart, P.cells.length - 1))];
  if (ref) {
    ta.style.left = ref.cell.offsetLeft + "px";
    ta.style.top = ref.cell.offsetTop + "px";
    ref.cell.scrollIntoView({ block: "nearest" });
  }
}

function sync() {
  if (!P || P.done) return;
  let raw = ta.value;
  if (/[\r\n]/.test(raw)) {
    raw = raw.replace(/[\r\n]+/g, "");
    ta.value = raw;
  }
  let VAL = Array.from(raw);
  if (VAL.length > P.FLAT.length) {
    VAL = VAL.slice(0, P.FLAT.length);
    ta.value = VAL.join("");
  }

  const prev = P.prevArr;
  let pre = 0;
  while (pre < prev.length && pre < VAL.length && prev[pre] === VAL[pre]) pre++;

  // 上屏过的字符数:每次新增(含改错后重打)都累计,退格不回退
  P.everTyped += Math.max(0, VAL.length - pre);

  if (P.start === null && VAL.length > 0) {
    P.start = performance.now();
    P.timer = setInterval(updateStats, 250);
  }

  const to = Math.max(prev.length, VAL.length);
  for (let i = pre; i < to && i < P.FLAT.length; i++) {
    const ns = i < VAL.length ? (VAL[i] === P.FLAT[i] ? "o" : "b") : "p";
    if (P.states[i] !== ns) {
      if (P.states[i] === "o") P.correct--;
      if (ns === "o") P.correct++;
      P.states[i] = ns;
      paint(i, ns, ns === "b" ? VAL[i] : "");
    } else if (ns === "b") {
      paint(i, ns, VAL[i]); // 错字换成了另一个错字,更新回显
    }
  }

  P.prevArr = VAL;
  setCursor(VAL.length);
  updateStats();

  if (VAL.length === P.FLAT.length && P.states[P.FLAT.length - 1] === "o") {
    endPractice("finished");
  }
}

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function fmtSpeed(v) {
  if (!isFinite(v) || v <= 0) return "0";
  return v < 10 ? v.toFixed(1) : String(Math.round(v));
}

function updateStats() {
  if (!P) return;
  const elapsed = P.start === null ? 0 : performance.now() - P.start;
  if (P.limitMs && !P.done && elapsed >= P.limitMs) { endPractice("timeout"); return; }
  const minutes = Math.max(elapsed, 3000) / 60000; // 前 3 秒钳制,避免瞬时数值爆表
  const div = P.unit === "wpm" ? 5 : 1;
  $("#stSpeed").textContent = P.start === null ? "0" : fmtSpeed(P.correct / div / minutes);
  $("#stAcc").textContent =
    (P.everTyped ? Math.round((P.correct / P.everTyped) * 100) : 100) + "%";
  $("#stTime").textContent =
    fmtTime(P.limitMs ? Math.max(0, P.limitMs - elapsed) : elapsed);
  $("#stProg").textContent = (P.startPos + P.prevArr.length) + "/" + P.fullLen;
}

function endPractice(reason) {
  if (!P || P.done) return;
  P.done = true;
  if (P.timer) { clearInterval(P.timer); P.timer = null; }
  hideEcho();
  pbox.classList.remove("blurred");

  let elapsed = P.start === null ? 0 : performance.now() - P.start;
  if (reason === "timeout" && P.limitMs) elapsed = P.limitMs;
  // 与实时显示同口径:不足 3 秒按 3 秒算,避免极短练习出现无意义的天文数字
  const minutes = elapsed > 0 ? Math.max(elapsed, 3000) / 60000 : 0;
  const speed = minutes > 0 ? P.correct / (P.unit === "wpm" ? 5 : 1) / minutes : 0;
  const acc = P.everTyped ? P.correct / P.everTyped : 0;
  const typed = P.prevArr.length;
  const endPos = P.startPos + typed;
  const finished = reason === "finished";
  P.endPos = endPos;

  P.result = {
    title: P.title, matId: P.matId, scheme: P.scheme, unit: P.unit,
    mode: P.limitMs ? "timed" : "free", planned: P.planned,
    elapsedMs: Math.round(elapsed),
    speed: Math.round(speed * 10) / 10,
    acc: Math.round(acc * 1000) / 1000,
    correct: P.correct, everTyped: P.everTyped, typed,
    sessionTotal: P.FLAT.length, startPos: P.startPos, fullLen: P.fullLen,
    finished,
  };

  $("#settleTitle").textContent =
    finished ? "练习完成" : reason === "timeout" ? "时间到" : "练习结束";
  const modeTxt = P.limitMs ? "定时 " + P.planned + " 分钟" : "不限时";
  $("#settleMeta").textContent =
    "《" + P.title + "》 · " + (P.scheme ? P.scheme + " · " : "") + modeTxt +
    " · 全文 " + P.fullLen + " 字 · 本次打了 " + typed + " 字";
  $("#rsSpeed").textContent = fmtSpeed(speed);
  $("#rsSpeedLabel").textContent = unitName(P.unit);
  $("#rsAcc").textContent = Math.round(acc * 100) + "%";
  $("#rsTime").textContent = fmtTime(elapsed);
  $("#rsChars").textContent = String(P.correct);

  // 进度保留:保存过的素材自动记录断点,打完全文则清除
  const note = $("#settleProgressNote");
  note.classList.add("hidden");
  if (P.matId) {
    if (finished) {
      postJSON("/api/progress", { id: P.matId, pos: P.fullLen, total: P.fullLen })
        .catch(() => {});
    } else if (endPos > P.startPos) {
      postJSON("/api/progress", { id: P.matId, pos: endPos, total: P.fullLen })
        .then(() => {
          note.textContent = "进度已保存到第 " + endPos + " 字(" +
            Math.round((endPos / P.fullLen) * 100) + "%),下次可从素材库接续。";
          note.classList.remove("hidden");
        })
        .catch(() => {});
    }
  } else if (!finished && endPos > P.startPos) {
    note.textContent = "该文本未保存到素材库,进度不会保留。";
    note.classList.remove("hidden");
  }

  $("#saveRecord").checked = true;
  $("#settle").classList.remove("hidden");
}

async function maybeSaveRecord() {
  if (!P || !P.result || P.recordSaved) return;
  if (!$("#saveRecord").checked || !P.result.everTyped) return;
  P.recordSaved = true;
  try {
    await postJSON("/api/records", P.result);
  } catch (e) { /* 保存失败不阻塞返回 */ }
}

/* ---------- 输入事件:composition 正确处理 ---------- */

ta.addEventListener("compositionstart", () => {
  if (!P || P.done) return;
  P.composing = true;
});

ta.addEventListener("compositionupdate", (e) => {
  if (!P || P.done) return;
  showEcho(e.data);
});

ta.addEventListener("compositionend", () => {
  if (!P || P.done) return;
  P.composing = false;
  hideEcho();
  sync();
});

ta.addEventListener("input", (e) => {
  if (!P || P.done) return;
  // 组合过程中的中间输入(拼音字母)不比对、不统计
  if (e.isComposing || P.composing) return;
  sync();
});

ta.addEventListener("paste", (e) => e.preventDefault());

ta.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    if (P && !P.done) endPractice("manual");
    return;
  }
  if (!P || P.done) return;
  if (e.key === "Enter" && !P.composing) e.preventDefault();
  if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "y")) e.preventDefault();
});

ta.addEventListener("blur", () => {
  if (P && !P.done) pbox.classList.add("blurred");
});

ta.addEventListener("focus", () => pbox.classList.remove("blurred"));

pbox.addEventListener("mousedown", (e) => {
  if (e.target !== ta) {
    e.preventDefault();
    ta.focus();
  }
});

/* 组合中的拼音回显,跟随光标 */
function showEcho(s) {
  const el = $("#imeEcho");
  if (!s) { hideEcho(); return; }
  el.textContent = s;
  el.classList.remove("hidden");
  const ref = P && P.cells[
    Math.max(0, Math.min((P.cursor < 0 ? 0 : P.cursor) - P.winStart, P.cells.length - 1))];
  if (ref) {
    el.style.left = ref.cell.offsetLeft + "px";
    el.style.top = ref.cell.offsetTop + ref.cell.offsetHeight + 2 + "px";
  }
}

function hideEcho() {
  $("#imeEcho").classList.add("hidden");
}

$("#endBtn").addEventListener("click", () => endPractice("manual"));

$("#againBtn").addEventListener("click", async () => {
  await maybeSaveRecord();
  $("#settle").classList.add("hidden");
  const prog = P.endPos > 0 && P.endPos < P.fullLen
    ? { pos: P.endPos, total: P.fullLen } : null;
  openStartDialog({ title: P.title, text: P.text, matId: P.matId, progress: prog });
});

$("#settleHomeBtn").addEventListener("click", async () => {
  await maybeSaveRecord();
  $("#settle").classList.add("hidden");
  if (P && P.timer) clearInterval(P.timer);
  P = null;
  ta.value = "";
  await loadMaterials();
  show("home");
});

/* ================= 历史成绩 ================= */

let chartRecs = [];

function fmtDateShort(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + "/" + d.getDate();
}

function fmtDateFull(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate() + " " +
    d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
}

function esc(s) {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

// y 轴上限取「好看的整数」:步长为 1/2/2.5/5 × 10^n,共 4 格
function niceMax(v) {
  if (v <= 0) return 10;
  const raw = v / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  let step = 10 * pow;
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * pow >= raw) { step = m * pow; break; }
  }
  return step * 4;
}

let histItems = [];   // 全部记录,按时间升序
let histFilter = null; // 具体标签 / __none__(未标注)。中英文口径不同,必须按标签分开看

async function loadHistory() {
  try {
    histItems = (await api("/api/records")).items;
  } catch (e) {
    $("#chartHint").textContent = "加载失败:" + e.message;
    return;
  }
  histItems.sort((a, b) => a.ts - b.ts);
  renderHistFilters();
  applyHistFilter();
}

function renderHistFilters() {
  const box = $("#histFilters");
  box.innerHTML = "";
  const schemes = [];
  let hasNone = false;
  for (const r of histItems) {
    if (r.scheme) { if (!schemes.includes(r.scheme)) schemes.push(r.scheme); }
    else hasNone = true;
  }
  const avail = hasNone ? [...schemes, "__none__"] : schemes;
  if (!avail.length) { histFilter = null; return; }
  // 优先沿用当前/上次的选择,失效则回落到第一个标签
  const saved = localStorage.getItem("tp-hist-filter");
  if (!avail.includes(histFilter)) histFilter = avail.includes(saved) ? saved : avail[0];
  const mk = (label, val) => {
    const c = document.createElement("span");
    c.className = "chip" + (histFilter === val ? " active" : "");
    c.textContent = label;
    c.addEventListener("click", () => {
      histFilter = val;
      localStorage.setItem("tp-hist-filter", val);
      renderHistFilters();
      applyHistFilter();
    });
    box.appendChild(c);
  };
  for (const s of schemes) mk(s, s);
  if (hasNone) mk("未标注", "__none__");
}

function applyHistFilter() {
  const items = !histFilter ? [] : histItems.filter((r) =>
    histFilter === "__none__" ? !r.scheme : r.scheme === histFilter);

  const n = items.length;
  const units = new Set(items.map((r) => unitName(r.unit)));
  const uLabel = units.size === 1 ? [...units][0] : units.size ? "字/分·WPM" : "字/分";
  $("#hsBestLabel").textContent = "最佳" + uLabel;
  $("#hsAvgLabel").textContent = "近 10 次平均" + uLabel;
  $("#chartTitle").textContent = "速度趋势(" + uLabel + ")";
  $("#hsCount").textContent = String(n);
  $("#hsBest").textContent = n ? fmtSpeed(Math.max(...items.map((r) => r.speed || 0))) : "0";
  const last10 = items.slice(-10);
  const avgSpeed = last10.length
    ? last10.reduce((s, r) => s + (r.speed || 0), 0) / last10.length : 0;
  const avgAcc = last10.length
    ? last10.reduce((s, r) => s + (r.acc || 0), 0) / last10.length : 0;
  $("#hsAvg").textContent = fmtSpeed(avgSpeed);
  $("#hsAcc").textContent = Math.round(avgAcc * 100) + "%";

  renderChart(items);
  renderRecList(items.slice().reverse());
  $("#recEmpty").classList.toggle("hidden", n > 0);
}

function renderChart(items) {
  const box = $("#chartBox");
  if (!items.length) {
    box.innerHTML = "";
    $("#chartHint").textContent = "";
    return;
  }
  $("#chartHint").textContent =
    items.length < 3 ? "多练几次,趋势会更明显" : "最近 " + Math.min(items.length, 60) + " 次";

  const recs = items.slice(-60);
  chartRecs = recs;
  const W = 720, H = 220, L = 44, R = 16, T = 14, B = 26;
  const pw = W - L - R, ph = H - T - B;
  const top = niceMax(Math.max(...recs.map((r) => r.speed || 0), 10));
  const x = (i) => (recs.length === 1 ? L + pw / 2 : L + (i / (recs.length - 1)) * pw);
  const y = (v) => T + ph - (v / top) * ph;

  let s = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="速度趋势(字/分)">';
  for (let k = 0; k <= 4; k++) {
    const v = (top * k) / 4, yy = y(v);
    s += '<line class="grid-line" x1="' + L + '" y1="' + yy + '" x2="' + (W - R) + '" y2="' + yy + '"/>';
    s += '<text class="axis-label" x="' + (L - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + Math.round(v) + "</text>";
  }
  const lb = Math.max(1, Math.ceil(recs.length / 6));
  recs.forEach((r, i) => {
    if (i % lb === 0 || i === recs.length - 1) {
      s += '<text class="axis-label" x="' + x(i).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + fmtDateShort(r.ts) + "</text>";
    }
  });

  const pts = recs.map((r, i) => [x(i), y(r.speed || 0)]);
  if (pts.length > 1) {
    const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
    s += '<path class="trend-area" d="' + line +
      " L" + pts[pts.length - 1][0].toFixed(1) + " " + (T + ph) +
      " L" + pts[0][0].toFixed(1) + " " + (T + ph) + ' Z"/>';
    s += '<path class="trend-line" d="' + line + '"/>';
  }
  pts.forEach((p, i) => {
    s += '<circle class="dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.5"/>';
    s += '<circle class="hit" data-i="' + i + '" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="12"/>';
  });
  s += "</svg>";
  box.innerHTML = s;
}

$("#chartBox").addEventListener("mouseover", (e) => {
  const t = e.target.closest(".hit");
  if (!t) return;
  const r = chartRecs[Number(t.dataset.i)];
  if (!r) return;
  const tip = $("#chartTip");
  tip.innerHTML = "<b>" + fmtSpeed(r.speed || 0) + " " + unitName(r.unit) + "</b> · " +
    Math.round((r.acc || 0) * 100) + "%" +
    (r.scheme ? " · " + esc(r.scheme) : "") + "<br>" +
    esc(r.title || "未命名素材") + "<br>" + fmtDateFull(r.ts);
  tip.classList.remove("hidden");
  const rect = t.getBoundingClientRect();
  tip.style.left = rect.left + rect.width / 2 + "px";
  tip.style.top = rect.top - 6 + "px";
});

$("#chartBox").addEventListener("mouseout", (e) => {
  if (e.target.closest(".hit")) $("#chartTip").classList.add("hidden");
});

function renderRecList(items) {
  const list = $("#recList");
  list.innerHTML = "";
  for (const r of items) {
    const row = document.createElement("div");
    row.className = "mat-item";

    const info = document.createElement("div");
    info.className = "mat-info";
    const h = document.createElement("h3");
    h.textContent = r.title || "未命名素材";
    const p = document.createElement("p");
    const modeTxt = r.mode === "timed" ? "定时 " + r.planned + " 分钟" : "不限时";
    const scope = r.finished ? "打完全文" : "打了 " + (r.typed || 0) + " 字";
    p.textContent = (r.scheme || "未标注") + " · " + fmtDateFull(r.ts) + " · " +
      modeTxt + " · " + scope + " · 用时 " + fmtTime(r.elapsedMs || 0);
    info.append(h, p);

    const actions = document.createElement("div");
    actions.className = "mat-actions";
    const nums = document.createElement("div");
    nums.className = "rec-nums";
    nums.innerHTML = "<span><b>" + fmtSpeed(r.speed || 0) + "</b><small>" + unitName(r.unit) + "</small></span>" +
      "<span><b>" + Math.round((r.acc || 0) * 100) + "%</b><small>正确率</small></span>";
    const del = document.createElement("button");
    del.className = "btn small danger";
    del.textContent = "删除";
    del.addEventListener("click", async () => {
      if (!confirm("删除这条练习记录?")) return;
      try {
        await api("/api/records/" + encodeURIComponent(r.id), { method: "DELETE" });
        await loadHistory();
      } catch (e) {
        alert(e.message);
      }
    });
    actions.append(nums, del);

    row.append(info, actions);
    list.appendChild(row);
  }
}

/* ================= 初始化 ================= */

api("/api/config")
  .then((c) => $("#aiBtn").classList.toggle("hidden", !c.ai))
  .catch(() => {});

loadMaterials();
show("home");
