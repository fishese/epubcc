import { CHAPTER_SEPARATOR, isHeading } from "./chapters.js";

const DOMAIN_RE =
  /(?:https?:\/\/[^\s<>"'，。！？；：（）【】◇《》]+|www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?|[A-Za-z0-9-]{2,}\.(?:com|net|org|cc|la|tw|me|info|cn|xyz|vip|top|icu|co|tv|hk)\b(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?)/gi;

const AD_KEYWORD_RE =
  /(?:首發|首发|最新章節|最新章节|本站地址|手機閱讀|手机阅读|請記住|请记住|整理製作|整理制作|24小時內刪除|24小时内删除|無廣告|无广告|請收藏|请收藏|書友群|书友群|精校|電子書|电子书|TXT下載|txt下载|最快更新|本章未完|請翻頁|请翻页|手打|免費閱讀|免费阅读|全本下載|全本下载|下載地址|下载地址|請訪問|请访问|請登錄|请登录)/i;

const BRACKET_SPAN_RE =
  /(?:【[^】\r\n]{4,80}】|〖[^〗\r\n]{4,80}〗|◇[^◇\r\n]{4,80}◇|★[^★\r\n]{4,80}★|\[[^\]\r\n]{4,80}\]|\([^)\r\n]{4,80}\)|（[^）\r\n]{4,80}）)/g;

const PURE_DECORATION_RE = /^[\s\p{P}\p{S}=~_*#-]+$/u;
const STOP_CHARS = new Set(["\n", "\r", "。", "！", "？", "「", "」", "“", "”"]);
const MAX_EXTEND = 30;
const MAX_ANCHOR_SAMPLES = 200;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Detach V8 SlicedString references so storing a 20-char line or snippet never
// pins an entire multi-megabyte novel string in the JS heap.
function detachString(str) {
  if (!str) return "";
  return decoder.decode(encoder.encode(str));
}

function hasAdSignal(text) {
  DOMAIN_RE.lastIndex = 0;
  return DOMAIN_RE.test(text) || AD_KEYWORD_RE.test(text);
}

function isStandaloneAdLine(line) {
  const remainder = line
    .replace(BRACKET_SPAN_RE, "")
    .replace(DOMAIN_RE, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");
  if (/[“”「」『』]/.test(line) && remainder.length > 6) return false;
  if (remainder.length > 0 && !AD_KEYWORD_RE.test(remainder) && line.length > 10 && /[。！？]/.test(line)) {
    return false;
  }
  return remainder.length <= 24 || AD_KEYWORD_RE.test(remainder);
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

function upsertGlobal(map, text, kind, fileIndex, count, snippet) {
  let entry = map.get(text);
  if (!entry) {
    const cleanText = detachString(text);
    const cleanSnippet = snippet && snippet !== text ? detachString(snippet) : cleanText;
    entry = {
      text: cleanText,
      kind,
      totalCount: 0,
      fileCount: 0,
      perFileMax: 0,
      lastFileIndex: -1,
      snippet: cleanSnippet,
    };
    map.set(cleanText, entry);
  }
  entry.totalCount += count;
  if (entry.lastFileIndex !== fileIndex) {
    entry.fileCount++;
    entry.lastFileIndex = fileIndex;
  }
  if (count > entry.perFileMax) entry.perFileMax = count;
  if (!entry.snippet && snippet) entry.snippet = detachString(snippet);
}

/**
 * Streaming ad/watermark scanner that processes one file at a time so large
 * batches (e.g., 100+ novels) stay fast and low-memory.
 */
export function createAdScanner() {
  let fileIndex = 0;

  // Track promoted candidates (ad-signal, repeated >=3 in 1 file, or seen in >=2 files)
  const promotedLines = new Map();
  const promotedBrackets = new Map();

  // Lightweight first-seen index for detecting cross-batch repeats (1x per file across >=2 files).
  // Bounded to prevent unbounded growth on giant libraries.
  const seenOnceLines = new Map(); // text -> { fileIndex, count }
  const seenOnceBrackets = new Map(); // text -> { fileIndex, count, snippet }
  const MAX_SEEN_ONCE = 50000;

  // Streaming URL/domain anchor context samples (stores only ±30 chars, never full file text)
  const anchorGroups = new Map(); // normalizedToken -> { totalCount, fileCount, lastFileIndex, samples: Array }

  function addFile(_name, rawText) {
    const idx = fileIndex++;
    const text = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    // Pass 1: Whole-line counting (local per-file map first)
    const localLines = new Map();
    const lines = text.split("\n");
    const lineCount = lines.length;
    for (let i = 0; i < lineCount; i++) {
      const trimmed = lines[i].trim();
      if (
        trimmed.length >= 6 &&
        trimmed.length <= 160 &&
        trimmed !== CHAPTER_SEPARATOR &&
        !isHeading(trimmed) &&
        !PURE_DECORATION_RE.test(trimmed)
      ) {
        const isBoundary = i < 60 || i >= lineCount - 60;
        const prev = localLines.get(trimmed);
        if (prev) {
          prev.count++;
          if (isBoundary) prev.boundary = true;
        } else {
          localLines.set(trimmed, { count: 1, boundary: isBoundary });
        }
      }
    }

    for (const [line, info] of localLines) {
      if (promotedLines.has(line)) {
        upsertGlobal(promotedLines, line, "line", idx, info.count, line);
        continue;
      }
      const prevSeen = seenOnceLines.get(line);
      if (prevSeen) {
        seenOnceLines.delete(line);
        upsertGlobal(promotedLines, line, "line", prevSeen.fileIndex, prevSeen.count, line);
        upsertGlobal(promotedLines, line, "line", idx, info.count, line);
        continue;
      }
      if (info.count >= 3 || (hasAdSignal(line) && isStandaloneAdLine(line))) {
        upsertGlobal(promotedLines, line, "line", idx, info.count, line);
        continue;
      }
      // Track boundary lines and short lines for cross-batch boilerplate detection
      if ((info.boundary || line.length <= 80) && seenOnceLines.size < MAX_SEEN_ONCE) {
        seenOnceLines.set(detachString(line), { fileIndex: idx, count: info.count });
      }
    }

    // Pass 2: Bracketed inline spans (local per-file map first)
    const localBrackets = new Map();
    BRACKET_SPAN_RE.lastIndex = 0;
    let m;
    while ((m = BRACKET_SPAN_RE.exec(text))) {
      const span = m[0].trim();
      if (span.length < 5 || PURE_DECORATION_RE.test(span)) continue;
      const prev = localBrackets.get(span);
      if (prev) {
        prev.count++;
      } else {
        localBrackets.set(span, { count: 1, snippet: makeSnippet(text, m.index, m[0].length) });
      }
    }

    for (const [span, info] of localBrackets) {
      if (promotedBrackets.has(span)) {
        upsertGlobal(promotedBrackets, span, "inline", idx, info.count, info.snippet);
        continue;
      }
      const prevSeen = seenOnceBrackets.get(span);
      if (prevSeen) {
        seenOnceBrackets.delete(span);
        upsertGlobal(promotedBrackets, span, "inline", prevSeen.fileIndex, prevSeen.count, prevSeen.snippet);
        upsertGlobal(promotedBrackets, span, "inline", idx, info.count, info.snippet);
        continue;
      }
      if (info.count >= 3 || hasAdSignal(span)) {
        upsertGlobal(promotedBrackets, span, "inline", idx, info.count, info.snippet);
        continue;
      }
      if (seenOnceBrackets.size < MAX_SEEN_ONCE) {
        seenOnceBrackets.set(detachString(span), {
          fileIndex: idx,
          count: info.count,
          snippet: detachString(info.snippet),
        });
      }
    }

    // Pass 3: Streaming URL/domain anchor context extraction
    DOMAIN_RE.lastIndex = 0;
    while ((m = DOMAIN_RE.exec(text))) {
      const token = m[0].replace(/[.,;:!?)\]）】》」』]+$/, "");
      if (token.length < 4) continue;
      const key = detachString(token.toLowerCase());
      let group = anchorGroups.get(key);
      if (!group) {
        group = { totalCount: 0, fileCount: 0, lastFileIndex: -1, samples: [] };
        anchorGroups.set(key, group);
      }
      group.totalCount++;
      if (group.lastFileIndex !== idx) {
        group.fileCount++;
        group.lastFileIndex = idx;
      }
      if (group.samples.length < MAX_ANCHOR_SAMPLES) {
        const leftStart = Math.max(0, m.index - MAX_EXTEND);
        const rightEnd = Math.min(text.length, m.index + token.length + MAX_EXTEND);
        group.samples.push({
          left: detachString(text.slice(leftStart, m.index)),
          token: detachString(token),
          right: detachString(text.slice(m.index + token.length, rightEnd)),
          snippet: detachString(makeSnippet(text, m.index, token.length)),
        });
      }
    }
  }

  function finalize() {
    const highMap = new Map();
    const reviewMap = new Map();

    const pushCandidate = (item) => {
      const target = item.confidence === "high" ? highMap : reviewMap;
      if (!target.has(item.text)) target.set(item.text, item);
    };

    for (const entry of promotedLines.values()) {
      const adSignal = hasAdSignal(entry.text);
      pushCandidate({
        text: entry.text,
        kind: "line",
        confidence: adSignal ? "high" : "review",
        totalCount: entry.totalCount,
        fileCount: entry.fileCount,
        snippet: entry.snippet,
      });
    }

    for (const entry of promotedBrackets.values()) {
      const adSignal = hasAdSignal(entry.text);
      if (highMap.has(entry.text) || reviewMap.has(entry.text)) continue;
      pushCandidate({
        text: entry.text,
        kind: "inline",
        confidence: adSignal ? "high" : "review",
        totalCount: entry.totalCount,
        fileCount: entry.fileCount,
        snippet: entry.snippet,
      });
    }

    // Pass 3: Seed-and-extend on stored anchor context samples
    for (const group of anchorGroups.values()) {
      if (group.totalCount >= 2) {
        const extended = extendAnchorSamples(group);
        if (extended && extended.text.length >= 4 && !highMap.has(extended.text)) {
          highMap.set(extended.text, {
            text: extended.text,
            kind: "inline",
            confidence: "high",
            totalCount: extended.totalCount,
            fileCount: extended.fileCount,
            snippet: extended.snippet,
          });
        }
      } else if (group.samples.length === 1) {
        const s = group.samples[0];
        if (!highMap.has(s.token)) {
          highMap.set(s.token, {
            text: s.token,
            kind: "inline",
            confidence: "high",
            totalCount: 1,
            fileCount: 1,
            snippet: s.snippet,
          });
        }
      }
    }

    const compare = (a, b) => {
      if (a.fileCount !== b.fileCount) return b.fileCount - a.fileCount;
      if (a.totalCount !== b.totalCount) return b.totalCount - a.totalCount;
      return b.text.length - a.text.length;
    };

    // Pre-rank and cap BEFORE substring deduplication so dedup is always O(1) (<1ms)
    const topHigh = [...highMap.values()].sort(compare).slice(0, 150);
    const topReview = [...reviewMap.values()].sort(compare).slice(0, 100);
    const pool = [...topHigh, ...topReview];

    const deduped = pool.filter((item) => {
      return !pool.some(
        (other) =>
          other !== item &&
          other.text.length > item.text.length &&
          other.text.includes(item.text) &&
          other.totalCount >= item.totalCount,
      );
    });

    const high = deduped.filter((c) => c.confidence === "high").slice(0, 60);
    const review = deduped.filter((c) => c.confidence === "review").slice(0, 40);
    return [...high, ...review];
  }

  return { addFile, finalize };
}

function extendAnchorSamples(group) {
  const { samples } = group;
  const threshold = Math.ceil(samples.length * 0.7);

  let leftSteps = 0;
  for (let step = 1; step <= MAX_EXTEND; step++) {
    const counts = new Map();
    for (const s of samples) {
      if (s.left.length < step) continue;
      const ch = s.left[s.left.length - step];
      if (STOP_CHARS.has(ch)) continue;
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    const best = mostFrequent(counts);
    if (!best || best.count < threshold) break;
    leftSteps = step;
  }

  let rightSteps = 0;
  for (let step = 0; step < MAX_EXTEND; step++) {
    const counts = new Map();
    for (const s of samples) {
      if (step >= s.right.length) continue;
      const ch = s.right[step];
      if (STOP_CHARS.has(ch)) continue;
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    const best = mostFrequent(counts);
    if (!best || best.count < threshold) break;
    rightSteps = step + 1;
  }

  const spanCounts = new Map();
  let snippet = samples[0]?.snippet || "";
  for (const s of samples) {
    const leftPart = leftSteps > 0 ? s.left.slice(Math.max(0, s.left.length - leftSteps)) : "";
    const rightPart = rightSteps > 0 ? s.right.slice(0, rightSteps) : "";
    const raw = `${leftPart}${s.token}${rightPart}`.trim();
    if (!raw) continue;
    spanCounts.set(raw, (spanCounts.get(raw) || 0) + 1);
  }

  const winner = mostFrequent(spanCounts);
  if (!winner) return null;
  return {
    text: winner.value,
    totalCount: group.totalCount,
    fileCount: group.fileCount,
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
 * Convenience wrapper for scanning an array of in-memory decoded files.
 * @param {Array<{ name: string, text: string }>} files
 */
export function scanBatchAds(files) {
  if (!files || files.length === 0) return [];
  const scanner = createAdScanner();
  for (const file of files) scanner.addFile(file.name, file.text);
  return scanner.finalize();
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
