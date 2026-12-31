import JSZip from "jszip";
import { scanBatchAds } from "./ads.js";
import { downloadName } from "./convert.js";
import { epubToEpubWithInfo, txtToEpubWithInfo } from "./epub.js";
import { decodeTextWithInfo } from "./text-decode.js";

const STORAGE_KEY = "epubcc:prefs";
const LIBRARY_STORAGE_KEY = "epubcc:ads-library";
const SUPPORTED_RE = /\.(txt|epub)$/i;

const fileInput = document.querySelector("#files");
const modeSelect = document.querySelector("#mode");
const filenameCheckbox = document.querySelector("#convert-filenames");
const contextualCheckbox = document.querySelector("#contextual-conversion");
const chaptersSelect = document.querySelector("#chapters");
const punctSelect = document.querySelector("#punct");
const drop = document.querySelector("#drop");
const count = document.querySelector("#count");
const shield = document.querySelector("#drop-shield");
const queueSection = document.querySelector("#queue-section");
const queueTitle = document.querySelector("#queue-title");
const queueList = document.querySelector("#queue-list");
const clearQueueBtn = document.querySelector("#clear-queue");
const goBtn = document.querySelector("#go");
const scanAdsBtn = document.querySelector("#scan-repeats");
const adsPanel = document.querySelector("#scan-results");
const scanHeading = document.querySelector("#scan-heading");
const adsEmpty = document.querySelector("#scan-empty");
const adsHighList = document.querySelector("#likely-matches");
const adsReviewDetails = document.querySelector("#review-matches");
const adsReviewSummary = document.querySelector("#review-summary");
const adsReviewList = document.querySelector("#review-list");
const selectHighAdsBtn = document.querySelector("#select-likely");
const saveAdsToLibraryBtn = document.querySelector("#save-to-library");
const clearAdsBtn = document.querySelector("#clear-selection");
const customAdInput = document.querySelector("#custom-phrase");
const addCustomAdBtn = document.querySelector("#add-custom-phrase");
const librarySummary = document.querySelector("#library-summary");
const useLibraryCheckbox = document.querySelector("#use-library");
const adsLibraryInput = document.querySelector("#library-input");
const statusEl = document.querySelector("#status");
const resultList = document.querySelector("#list");
const zipButton = document.querySelector("#zip");

/** @type {File[]} */
let queue = [];
/** @type {Array<{ name: string, blob: Blob, url: string }>} */
let results = [];
/** @type {Array<{ text: string, kind: string, confidence: string, totalCount: number, fileCount: number, snippet: string }>} */
let detectedAds = [];
/** @type {Set<string>} */
let selectedAds = new Set();
let dragDepth = 0;
let worker = null;
let workerSeq = 0;
const pendingWorkerCalls = new Map();

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const prefs = JSON.parse(raw);
    filenameCheckbox.checked = prefs.convertFilenames === true;
    contextualCheckbox.checked = prefs.contextualConversion !== false;
    if (prefs.mode && modeSelect.querySelector(`option[value="${prefs.mode}"]`)) modeSelect.value = prefs.mode;
    if (prefs.chapters && chaptersSelect.querySelector(`option[value="${prefs.chapters}"]`)) {
      chaptersSelect.value = prefs.chapters;
    }
    if (prefs.punct && punctSelect.querySelector(`option[value="${prefs.punct}"]`)) punctSelect.value = prefs.punct;
  } catch {
    // ignore storage errors
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mode: modeSelect.value,
        contextualConversion: contextualCheckbox.checked,
        convertFilenames: filenameCheckbox.checked,
        chapters: chaptersSelect.value,
        punct: punctSelect.value,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

filenameCheckbox.addEventListener("change", savePrefs);
contextualCheckbox.addEventListener("change", savePrefs);
modeSelect.addEventListener("change", savePrefs);
chaptersSelect.addEventListener("change", savePrefs);
punctSelect.addEventListener("change", savePrefs);
loadPrefs();

function parseLibraryLines(raw) {
  return [...new Set(raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
}

function updateLibrarySummary() {
  const count = parseLibraryLines(adsLibraryInput.value).length;
  librarySummary.textContent = `常用廣告／浮水印字詞庫（${count} 項）`;
}

function loadAdsLibrary() {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.phrases)) adsLibraryInput.value = saved.phrases.join("\n");
    if (typeof saved.enabled === "boolean") useLibraryCheckbox.checked = saved.enabled;
  } catch {
    // ignore storage errors
  }
  updateLibrarySummary();
}

function saveAdsLibrary() {
  const phrases = parseLibraryLines(adsLibraryInput.value);
  updateLibrarySummary();
  try {
    localStorage.setItem(
      LIBRARY_STORAGE_KEY,
      JSON.stringify({ phrases, enabled: useLibraryCheckbox.checked }),
    );
  } catch {
    // ignore storage errors
  }
}

adsLibraryInput.addEventListener("input", saveAdsLibrary);
useLibraryCheckbox.addEventListener("change", saveAdsLibrary);
loadAdsLibrary();

function getWorker() {
  if (worker) return worker;
  if (typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event) => {
      const { id, type, ok, error, ...payload } = event.data;
      const pending = pendingWorkerCalls.get(id);
      if (!pending) return;
      if (type === "progress") {
        pending.onProgress?.(payload);
        return;
      }
      pendingWorkerCalls.delete(id);
      if (ok) pending.resolve(payload);
      else pending.reject(new Error(error || "Worker error"));
    });
    worker.addEventListener("error", (err) => {
      for (const pending of pendingWorkerCalls.values()) pending.reject(err);
      pendingWorkerCalls.clear();
      worker = null;
    });
    return worker;
  } catch {
    return null;
  }
}

function runWorker(message, transfer = [], onProgress = null) {
  const w = getWorker();
  if (!w) return Promise.reject(new Error("NO_WORKER"));
  const id = ++workerSeq;
  return new Promise((resolve, reject) => {
    pendingWorkerCalls.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, ...message }, transfer);
  });
}

function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function fileKey(file) {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

function addFilesToQueue(incoming) {
  const existingKeys = new Set(queue.map(fileKey));
  let skipped = 0;
  let added = 0;
  for (const file of incoming) {
    if (!file || !file.name) continue;
    if (!SUPPORTED_RE.test(file.name)) {
      skipped++;
      continue;
    }
    const key = fileKey(file);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    queue.push(file);
    added++;
  }
  if (added > 0) {
    // Reset stale ad scan results when file list changes
    adsPanel.hidden = true;
    detectedAds = [];
    selectedAds.clear();
  }
  renderQueue();
  if (skipped > 0) {
    setStatus(`已略過 ${skipped} 個非 TXT／EPUB 檔案。`);
  } else if (added > 0) {
    setStatus("");
  }
}

function renderQueue() {
  const total = queue.length;
  const txtCount = queue.filter((f) => f.name.toLowerCase().endsWith(".txt")).length;
  goBtn.disabled = total === 0;
  scanAdsBtn.disabled = txtCount === 0;
  count.hidden = total === 0;
  count.textContent = total === 0 ? "" : `已加入 ${total} 個檔案`;
  queueSection.hidden = total === 0;
  queueTitle.textContent = `待轉換清單（${total} 個）`;

  queueList.replaceChildren();
  queue.forEach((file, index) => {
    const li = document.createElement("li");
    li.className = "queue-item";

    const nameWrap = document.createElement("span");
    nameWrap.className = "queue-name";
    nameWrap.textContent = file.name;

    const meta = document.createElement("span");
    meta.className = "queue-meta";
    meta.textContent = formatBytes(file.size);
    nameWrap.append(meta);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "queue-remove";
    removeBtn.setAttribute("aria-label", `移除 ${file.name}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      queue.splice(index, 1);
      adsPanel.hidden = true;
      detectedAds = [];
      selectedAds.clear();
      setStatus("");
      renderQueue();
    });

    li.append(nameWrap, removeBtn);
    queueList.append(li);
  });
}

function setStatus(message) {
  statusEl.hidden = !message;
  statusEl.textContent = message;
}

function revokeResults() {
  for (const r of results) {
    if (r.url) URL.revokeObjectURL(r.url);
  }
  results = [];
}

fileInput.addEventListener("change", () => {
  if (fileInput.files?.length) addFilesToQueue(fileInput.files);
  fileInput.value = "";
});

clearQueueBtn.addEventListener("click", () => {
  queue = [];
  adsPanel.hidden = true;
  detectedAds = [];
  selectedAds.clear();
  renderQueue();
  setStatus("");
});

function draggingFiles(event) {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function showDropTarget() {
  drop.classList.add("hot");
  shield.hidden = false;
}

function hideDropTarget() {
  dragDepth = 0;
  drop.classList.remove("hot");
  shield.hidden = true;
}

async function readEntryFiles(entry) {
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file(
        (file) => resolve([file]),
        () => resolve([]),
      );
    });
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const collected = [];
    while (true) {
      const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
      if (!batch.length) break;
      for (const child of batch) {
        collected.push(...(await readEntryFiles(child)));
      }
    }
    return collected;
  }
  return [];
}

async function extractDroppedFiles(dataTransfer) {
  const items = dataTransfer?.items;
  if (items && items.length > 0 && typeof items[0].webkitGetAsEntry === "function") {
    const entries = [];
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
    if (entries.length > 0) {
      const files = [];
      for (const entry of entries) {
        files.push(...(await readEntryFiles(entry)));
      }
      return files;
    }
  }
  return Array.from(dataTransfer?.files || []);
}

window.addEventListener(
  "dragenter",
  (event) => {
    if (!draggingFiles(event)) return;
    event.preventDefault();
    dragDepth++;
    showDropTarget();
  },
  true,
);

window.addEventListener(
  "dragover",
  (event) => {
    event.preventDefault();
    if (!draggingFiles(event)) return;
    event.dataTransfer.dropEffect = "copy";
  },
  true,
);

window.addEventListener(
  "dragleave",
  (event) => {
    if (!draggingFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || event.relatedTarget === null) hideDropTarget();
  },
  true,
);

window.addEventListener(
  "drop",
  async (event) => {
    event.preventDefault();
    const hasFiles = draggingFiles(event);
    hideDropTarget();
    if (!hasFiles) return;
    const dropped = await extractDroppedFiles(event.dataTransfer);
    if (dropped.length) addFilesToQueue(dropped);
  },
  true,
);

window.addEventListener("dragend", hideDropTarget);

async function loadSharedFiles() {
  if (!window.caches) return;
  const cache = await caches.open("epubcc-share");
  const keys = (await cache.keys())
    .filter((request) => new URL(request.url).pathname.includes("/shared-file/"))
    .sort((a, b) => sharedIndex(a.url) - sharedIndex(b.url));
  const chosen = [];
  for (const request of keys) {
    const response = await cache.match(request);
    await cache.delete(request);
    if (!response) continue;
    const name = decodeURIComponent(new URL(request.url).pathname.split("/").pop() || "shared.txt");
    chosen.push(
      new File([await response.blob()], name, {
        type: response.headers.get("Content-Type") || "application/octet-stream",
      }),
    );
  }
  if (chosen.length) addFilesToQueue(chosen);
}

function sharedIndex(url) {
  const match = new URL(url).pathname.match(/\/shared-file\/(\d+)\//);
  return match ? Number(match[1]) : 0;
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}
loadSharedFiles();

// Opt-in Ad Scanning
function renderAdsPanel() {
  const high = detectedAds.filter((c) => c.confidence === "high");
  const review = detectedAds.filter((c) => c.confidence !== "high");

  scanHeading.textContent = `重複廣告／浮水印清單（${detectedAds.length} 項）`;
  adsPanel.hidden = false;
  adsEmpty.hidden = detectedAds.length > 0;
  selectHighAdsBtn.hidden = high.length === 0;

  const renderList = (container, items) => {
    container.replaceChildren();
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "match-item";

      const label = document.createElement("label");
      label.className = "match-label";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = selectedAds.has(item.text);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedAds.add(item.text);
        else selectedAds.delete(item.text);
      });

      const body = document.createElement("span");
      body.className = "match-body";

      const textEl = document.createElement("span");
      textEl.className = "match-text";
      textEl.textContent = item.text;

      const metaEl = document.createElement("span");
      metaEl.className = "match-meta";
      const scopeLabel = item.fileCount > 1 ? `跨 ${item.fileCount} 個檔案 · 共 ${item.totalCount} 次` : `單檔 ${item.totalCount} 次`;
      const kindLabel = item.kind === "custom" ? "自訂移除" : item.kind === "line" ? "整行" : "行內片段";
      metaEl.textContent = item.kind === "custom" ? kindLabel : `${scopeLabel}（${kindLabel}）`;

      body.append(textEl, metaEl);
      if (item.snippet && item.snippet !== item.text) {
        const snippetEl = document.createElement("span");
        snippetEl.className = "match-snippet";
        snippetEl.textContent = `上下文：${item.snippet}`;
        body.append(snippetEl);
      }

      label.append(checkbox, body);
      li.append(label);
      container.append(li);
    }
  };

  renderList(adsHighList, high);
  adsReviewDetails.hidden = review.length === 0;
  adsReviewSummary.textContent = `其他重複片段（${review.length} 項，請先確認非正文）`;
  renderList(adsReviewList, review);
}

scanAdsBtn.addEventListener("click", async () => {
  const txtFiles = queue.filter((f) => f.name.toLowerCase().endsWith(".txt"));
  if (!txtFiles.length) return;
  scanAdsBtn.disabled = true;
  goBtn.disabled = true;
  setStatus(`正在掃描 ${txtFiles.length} 個 TXT 檔案的重複廣告／浮水印…`);

  try {
    const buffers = await Promise.all(
      txtFiles.map(async (file) => ({ name: file.name, bytes: await file.arrayBuffer() })),
    );
    let candidates;
    try {
      const res = await runWorker(
        { type: "scan-ads", files: buffers },
        buffers.map((b) => b.bytes),
        ({ current, total, name }) => {
          setStatus(`正在掃描重複廣告 (${current}/${total})：${name}`);
        },
      );
      candidates = res.candidates;
    } catch {
      const decoded = buffers.map((b) => ({
        name: b.name,
        text: decodeTextWithInfo(new Uint8Array(b.bytes)).text,
      }));
      candidates = scanBatchAds(decoded);
    }
    detectedAds = candidates;
    adsReviewDetails.open = true;
    selectedAds.clear(); // Never auto-select; require explicit user choice
    renderAdsPanel();
    setStatus(
      candidates.length
        ? `掃描完成：找到 ${candidates.length} 個候選項目，請勾選要移除的項目後再按「轉換」。`
        : "掃描完成：未偵測到重複廣告或網址浮水印。",
    );
  } catch (error) {
    setStatus(`掃描失敗：${error.message || error}`);
  } finally {
    scanAdsBtn.disabled = false;
    goBtn.disabled = queue.length === 0;
  }
});

selectHighAdsBtn.addEventListener("click", () => {
  for (const item of detectedAds) {
    if (item.confidence === "high") selectedAds.add(item.text);
  }
  renderAdsPanel();
});

clearAdsBtn.addEventListener("click", () => {
  selectedAds.clear();
  renderAdsPanel();
});

saveAdsToLibraryBtn.addEventListener("click", () => {
  if (selectedAds.size === 0) {
    setStatus("請先勾選要存入字詞庫的項目。");
    return;
  }
  const existing = parseLibraryLines(adsLibraryInput.value);
  const merged = [...new Set([...existing, ...selectedAds])];
  adsLibraryInput.value = merged.join("\n");
  useLibraryCheckbox.checked = true;
  saveAdsLibrary();
  setStatus(`已將 ${selectedAds.size} 項存入常用廣告／浮水印字詞庫（目前共 ${merged.length} 項）。`);
});

addCustomAdBtn.addEventListener("click", () => {
  const value = customAdInput.value.trim();
  if (!value) return;
  if (!detectedAds.some((item) => item.text === value)) {
    detectedAds.unshift({
      text: value,
      kind: "custom",
      confidence: "high",
      totalCount: 0,
      fileCount: 0,
      snippet: "",
    });
  }
  selectedAds.add(value);
  customAdInput.value = "";
  renderAdsPanel();
});

customAdInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addCustomAdBtn.click();
  }
});

// Conversion Flow
goBtn.addEventListener("click", async () => {
  if (queue.length === 0) return;
  goBtn.disabled = true;
  scanAdsBtn.disabled = true;
  clearQueueBtn.disabled = true;
  revokeResults();
  resultList.replaceChildren();
  zipButton.hidden = true;

  const libraryPhrases = useLibraryCheckbox.checked ? parseLibraryLines(adsLibraryInput.value) : [];
  const options = {
    mode: modeSelect.value,
    contextualConversion: contextualCheckbox.checked,
    convertFilenames: filenameCheckbox.checked,
    punct: punctSelect.value,
    chapters: chaptersSelect.value,
    removeAds: [...new Set([...libraryPhrases, ...selectedAds])],
  };

  let doneCount = 0;
  for (const file of queue) {
    setStatus(`轉換中 (${doneCount + 1}/${queue.length})：${file.name}`);
    const item = document.createElement("li");
    item.textContent = `${file.name} …`;
    resultList.append(item);

    try {
      const arrayBuffer = await file.arrayBuffer();
      let converted;
      try {
        converted = await runWorker(
          { type: "convert", filename: file.name, bytes: arrayBuffer, options },
          [arrayBuffer],
        );
      } catch {
        const bytes = new Uint8Array(arrayBuffer);
        const isTxt = file.name.toLowerCase().endsWith(".txt");
        const res = isTxt
          ? await txtToEpubWithInfo(file.name, bytes, options)
          : await epubToEpubWithInfo(bytes, options);
        converted = {
          name: downloadName(file.name, options),
          bytes: res.bytes,
          info: {
            encoding: res.encoding || "EPUB",
            chapters: res.chapters,
            title: res.title,
            author: res.author || "",
          },
        };
      }

      const blob = new Blob([converted.bytes], { type: "application/epub+zip" });
      const url = URL.createObjectURL(blob);
      results.push({ name: converted.name, blob, url });

      const link = document.createElement("a");
      link.href = url;
      link.download = converted.name;
      link.textContent = converted.name;

      const meta = document.createElement("span");
      meta.className = "result-meta";
      const parts = [converted.info.encoding, `${converted.info.chapters} 章`, formatBytes(blob.size)];
      if (converted.info.author) parts.unshift(converted.info.author);
      meta.textContent = parts.join(" · ");

      item.replaceChildren(link, meta);
    } catch (error) {
      item.textContent = `${file.name}：${error.message || error}`;
      item.className = "error";
    }
    doneCount++;
  }

  zipButton.hidden = results.length === 0;
  setStatus(`完成：共處理 ${queue.length} 個檔案，成功 ${results.length} 個。`);
  clearQueueBtn.disabled = false;
  renderQueue();
});

function uniqueZipName(name, used) {
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  const stem = name.replace(/\.epub$/i, "");
  let n = 2;
  while (used.has(`${stem} (${n}).epub`.toLowerCase())) n++;
  const candidate = `${stem} (${n}).epub`;
  used.add(candidate.toLowerCase());
  return candidate;
}

zipButton.addEventListener("click", async () => {
  if (!results.length) return;
  zipButton.disabled = true;
  const originalText = zipButton.textContent;
  zipButton.textContent = "正在打包 zip…";
  try {
    const zip = new JSZip();
    const used = new Set();
    for (const result of results) {
      zip.file(uniqueZipName(result.name, used), result.blob, { compression: "STORE" });
    }
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "epubcc.zip";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  } finally {
    zipButton.disabled = false;
    zipButton.textContent = originalText;
  }
});
