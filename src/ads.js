import { CHAPTER_SEPARATOR, isHeading } from "./chapters.js";

const DOMAIN_RE =
  /(?:https?:\/\/[^\s<>"'，。！？；：（）【】◇《》]+|www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?|[A-Za-z0-9-]{2,}\.(?:com|net|org|cc|la|tw|me|info|cn|xyz|vip|top|icu|co|tv|hk)\b(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?)/gi;

const AD_KEYWORD_RE =
  /(?:首發|首发|最新章節|最新章节|本站地址|手機閱讀|手机阅读|請記住|请记住|整理製作|整理制作|24小時內刪除|24小时内删除|無廣告|无广告|請收藏|请收藏|書友群|书友群|精校|電子書|电子书|TXT下載|txt下载|最快更新|本章未完|請翻頁|请翻页|手打|免費閱讀|免费阅读|全本下載|全本下载|下載地址|下载地址|請訪問|请访问|請登錄|请登录)/i;

const BRACKET_SPAN_RE =
  /(?:【[^】\r\n]{4,80}】|〖[^〗\r\n]{4,80}〗|◇[^◇\r\n]{4,80}◇|★[^★\r\n]{4,80}★|\[[^\]\r\n]{4,80}\]|\([^)\r\n]{4,80}\)|（[^）\r\n]{4,80}）)/g;

const PURE_DECORATION_RE = /^[\s\p{P}\p{S}=~_*#-]+$/u;

function hasAdSignal(text) {
  DOMAIN_RE.lastIndex = 0;
  return DOMAIN_RE.test(text) || AD_KEYWORD_RE.test(text);
}

function makeSnippet(text, index, length) {
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  let lineEnd = text.indexOf("\n", index + length);
  if (lineEnd === -1) lineEnd = text.length;
  const start = Math.max(lineStart, index - 18);
  const end = Math.min(lineEnd, index + length + 18);
  const prefix = start > lineStart ? "…" : "";
  const suffix = end < lineEnd ? "…" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function addCandidate(map, pattern, kind, fileIndex, snippet, count = 1) {
  const key = pattern;
  let entry = map.get(key);
  if (!entry) {
    entry = {
      text: pattern,
      kind,
      totalCount: 0,
      files: new Set(),
      perFileMax: 0,
      perFileCounts: new Map(),
      snippet: snippet || pattern,
    };
    map.set(key, entry);
  }
  entry.totalCount += count;
  entry.files.add(fileIndex);
  const nextFileCount = (entry.perFileCounts.get(fileIndex) || 0) + count;
  entry.perFileCounts.set(fileIndex, nextFileCount);
  if (nextFileCount > entry.perFileMax) entry.perFileMax = nextFileCount;
  if (!entry.snippet && snippet) entry.snippet = snippet;
}

/**
 * Scan one or more decoded TXT files for repeated ad lines, cross-batch
 * header/footer boilerplate, bracketed watermarks, and inline URL-anchored spans
 * (such as "站名 www.site.com").
 *
 * @param {Array<{ name: string, text: string }>} files
 * @returns {Array<{ text: string, kind: "line"|"inline", confidence: "high"|"review", totalCount: number, fileCount: number, snippet: string }>}
 */
export function scanBatchAds(files) {
  if (!files || files.length === 0) return [];

  const normalizedFiles = files.map((file) => ({
    name: file.name,
    text: file.text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
  }));

  const rawLines = new Map();
  const rawBrackets = new Map();
  const anchorOccurrences = new Map();

  normalizedFiles.forEach((file, fileIndex) => {
    const { text } = file;

    // Pass 1: Whole-line fingerprinting (within-file & cross-batch)
    let offset = 0;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (
        trimmed.length >= 6 &&
        trimmed.length <= 160 &&
        trimmed !== CHAPTER_SEPARATOR &&
        !isHeading(trimmed) &&
        !PURE_DECORATION_RE.test(trimmed)
      ) {
        addCandidate(rawLines, trimmed, "line", fileIndex, trimmed, 1);
      }
      offset += rawLine.length + 1;
    }

    // Pass 2: Bracketed / delimited inline spans
    BRACKET_SPAN_RE.lastIndex = 0;
    let m;
    while ((m = BRACKET_SPAN_RE.exec(text))) {
      const span = m[0].trim();
      if (span.length < 5 || PURE_DECORATION_RE.test(span)) continue;
      addCandidate(rawBrackets, span, "inline", fileIndex, makeSnippet(text, m.index, m[0].length), 1);
    }

    // Pass 3: Collect URL / domain anchors for seed-and-extend inline span detection
    DOMAIN_RE.lastIndex = 0;
    while ((m = DOMAIN_RE.exec(text))) {
      const token = m[0].replace(/[.,;:!?)\]）】》」』]+$/, "");
      if (token.length < 4) continue;
      const key = token.toLowerCase();
      let list = anchorOccurrences.get(key);
      if (!list) {
        list = [];
        anchorOccurrences.set(key, list);
      }
      list.push({ fileIndex, index: m.index, length: token.length });
    }
  });

  const candidates = new Map();

function isStandaloneAdLine(line) {
  // Strip any bracketed ad spans and URLs to see how much prose remains on the line
  const remainder = line
    .replace(BRACKET_SPAN_RE, "")
    .replace(DOMAIN_RE, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");
  // If substantial narrative text or dialogue remains outside brackets/URLs, treat as inline ad instead of whole line
  if (/[“”「」『』]/.test(line) && remainder.length > 6) return false;
  if (remainder.length > 0 && !AD_KEYWORD_RE.test(remainder) && line.length > 10 && /[。！？]/.test(line)) {
    return false;
  }
  return remainder.length <= 24 || AD_KEYWORD_RE.test(remainder);
}

  // Filter Pass 1 lines
  for (const entry of rawLines.values()) {
    const adSignal = hasAdSignal(entry.text);
    const crossBatch = entry.files.size >= 2;
    const repeatedInFile = entry.perFileMax >= 3;
    if (crossBatch || repeatedInFile || (adSignal && isStandaloneAdLine(entry.text))) {
      candidates.set(entry.text, {
        text: entry.text,
        kind: "line",
        confidence: adSignal ? "high" : "review",
        totalCount: entry.totalCount,
        fileCount: entry.files.size,
        snippet: entry.snippet,
      });
    }
  }

  // Filter Pass 2 brackets
  for (const entry of rawBrackets.values()) {
    const adSignal = hasAdSignal(entry.text);
    const crossBatch = entry.files.size >= 2;
    const repeatedInFile = entry.perFileMax >= 3;
    if (!adSignal && !crossBatch && !repeatedInFile) continue;
    if (candidates.has(entry.text)) continue;
    candidates.set(entry.text, {
      text: entry.text,
      kind: "inline",
      confidence: adSignal ? "high" : "review",
      totalCount: entry.totalCount,
      fileCount: entry.files.size,
      snippet: entry.snippet,
    });
  }

  // Pass 3: Seed-and-extend around URL/domain anchors (catches e.g. "站名 www.site.com")
  for (const occurrences of anchorOccurrences.values()) {
    if (occurrences.length >= 2) {
      const extended = extendAnchorSpan(normalizedFiles, occurrences);
      if (extended && extended.text.length >= 4 && !candidates.has(extended.text)) {
        candidates.set(extended.text, {
          text: extended.text,
          kind: "inline",
          confidence: "high",
          totalCount: extended.totalCount,
          fileCount: extended.fileCount,
          snippet: extended.snippet,
        });
      }
    } else if (occurrences.length === 1) {
      const occ = occurrences[0];
      const text = normalizedFiles[occ.fileIndex].text;
      const token = text.slice(occ.index, occ.index + occ.length);
      // Only add standalone token if no longer line/bracket candidate already covers it
      const covered = [...candidates.keys()].some((existing) => existing.includes(token));
      if (!covered) {
        candidates.set(token, {
          text: token,
          kind: "inline",
          confidence: "high",
          totalCount: 1,
          fileCount: 1,
          snippet: makeSnippet(text, occ.index, occ.length),
        });
      }
    }
  }

  // Deduplicate: drop shorter candidates strictly contained in a longer candidate
  // with the same or higher occurrence count (e.g., URL inside an already-flagged full ad line).
  const all = [...candidates.values()];
  const deduped = all.filter((item) => {
    return !all.some(
      (other) =>
        other !== item &&
        other.text.length > item.text.length &&
        other.text.includes(item.text) &&
        other.totalCount >= item.totalCount,
    );
  });

  deduped.sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence === "high" ? -1 : 1;
    if (a.fileCount !== b.fileCount) return b.fileCount - a.fileCount;
    if (a.totalCount !== b.totalCount) return b.totalCount - a.totalCount;
    return b.text.length - a.text.length;
  });

  const high = deduped.filter((c) => c.confidence === "high").slice(0, 60);
  const review = deduped.filter((c) => c.confidence === "review").slice(0, 40);
  return [...high, ...review];
}

const STOP_LEFT = new Set(["\n", "\r", "。", "！", "？", "「", "」", "“", "”"]);
const STOP_RIGHT = new Set(["\n", "\r", "。", "！", "？", "「", "」", "“", "”"]);

function extendAnchorSpan(files, occurrences) {
  const sample = occurrences.length > 200 ? occurrences.slice(0, 200) : occurrences;
  const threshold = Math.ceil(sample.length * 0.7);
  const maxExtend = 30;

  let leftSteps = 0;
  for (let step = 1; step <= maxExtend; step++) {
    const counts = new Map();
    for (const occ of sample) {
      const pos = occ.index - step;
      if (pos < 0) continue;
      const ch = files[occ.fileIndex].text[pos];
      if (STOP_LEFT.has(ch)) continue;
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    const best = mostFrequent(counts);
    if (!best || best.count < threshold) break;
    leftSteps = step;
  }

  let rightSteps = 0;
  for (let step = 0; step < maxExtend; step++) {
    const counts = new Map();
    for (const occ of sample) {
      const pos = occ.index + occ.length + step;
      const text = files[occ.fileIndex].text;
      if (pos >= text.length) continue;
      const ch = text[pos];
      if (STOP_RIGHT.has(ch)) continue;
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    const best = mostFrequent(counts);
    if (!best || best.count < threshold) break;
    rightSteps = step + 1;
  }

  // Pick the most common concrete span string among sampled occurrences
  const spanCounts = new Map();
  let firstOcc = null;
  for (const occ of sample) {
    const text = files[occ.fileIndex].text;
    const start = Math.max(0, occ.index - leftSteps);
    const end = Math.min(text.length, occ.index + occ.length + rightSteps);
    const raw = text.slice(start, end).trim();
    if (!raw) continue;
    spanCounts.set(raw, (spanCounts.get(raw) || 0) + 1);
    if (!firstOcc) firstOcc = { occ, start, len: raw.length };
  }

  const winner = mostFrequent(spanCounts);
  if (!winner) return null;

  // Count exact occurrences across all files
  let totalCount = 0;
  const fileSet = new Set();
  let snippet = "";
  const needle = winner.value;
  files.forEach((file, fileIndex) => {
    let pos = 0;
    let fileHits = 0;
    while ((pos = file.text.indexOf(needle, pos)) !== -1) {
      if (!snippet) snippet = makeSnippet(file.text, pos, needle.length);
      fileHits++;
      pos += needle.length;
    }
    if (fileHits > 0) {
      totalCount += fileHits;
      fileSet.add(fileIndex);
    }
  });

  if (totalCount === 0) return null;
  return {
    text: needle,
    totalCount,
    fileCount: fileSet.size,
    snippet,
  };
}

function mostFrequent(map) {
  let bestVal = null;
  let bestCount = 0;
  for (const [value, count] of map) {
    if (count > bestCount) {
      bestVal = value;
      bestCount = count;
    }
  }
  return bestVal == null ? null : { value: bestVal, count: bestCount };
}

/**
 * Remove selected literal ad strings from text. Lines that become empty after
 * removing a matched string are dropped without disturbing unrelated blank lines.
 */
export function stripAds(text, patterns) {
  if (!patterns || patterns.length === 0) return text;
  const unique = [...new Set(patterns.filter((p) => typeof p === "string" && p.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (unique.length === 0) return text;

  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let changed = false;
    for (const pattern of unique) {
      if (line.includes(pattern)) {
        line = line.replaceAll(pattern, "");
        changed = true;
      }
    }
    if (changed && line.trim() === "") continue;
    out.push(line);
  }
  return out.join("\n");
}
