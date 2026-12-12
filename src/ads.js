import { CHAPTER_SEPARATOR, isHeading } from "./chapters.js";

const DOMAIN_RE =
  /(?:https?:\/\/[^\s<>"'，。！？；：（）【】◇《》]+|www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?|[A-Za-z0-9-]{2,}\.(?:com|net|org|cc|la|tw|me|info|cn|xyz|vip|top|icu|co|tv|hk)\b(?:\/[^\s<>"'，。！？；：（）【】◇《》]*)?)/gi;

const AD_KEYWORD_RE =
  /(?:首發|首发|最新章節|最新章节|本站地址|手機閱讀|手机阅读|請記住|请记住|整理製作|整理制作|24小時內刪除|24小时内删除|無廣告|无广告|請收藏|请收藏|書友群|书友群|精校|電子書|电子书|TXT下載|txt下载|最快更新|本章未完|請翻頁|请翻页|手打|免費閱讀|免费阅读|全本下載|全本下载|下載地址|下载地址|請訪問|请访问|請登錄|请登录|筆趣閣|笔趣阁|小說網|小说网|無彈窗|无弹窗|點擊下一頁|点击下一页|公眾號|公众号)/i;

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
  return DOMAIN_RE.test(text) || containsAdDomain(text) || AD_KEYWORD_RE.test(text);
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
      if (info.count >= 3 || (info.count >= 2 && hasAdSignal(line) && isStandaloneAdLine(line))) {
        upsertGlobal(promotedLines, line, "line", idx, info.count, line);
        continue;
      }
      // Track boundary lines, short lines, and standalone ad-signal lines for cross-batch repeat detection
      if ((info.boundary || line.length <= 80 || (hasAdSignal(line) && isStandaloneAdLine(line))) && seenOnceLines.size < MAX_SEEN_ONCE) {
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
      if (info.count >= 3 || (info.count >= 2 && hasAdSignal(span))) {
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

    // Pass 3: Seed-and-extend on stored anchor context samples (only repeated anchors: >=2 occurrences or >=2 files)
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
const DOMAIN_TLDS = "com|net|org|cc|la|tw|cn|xyz|vip|top|icu|co|tv|hk|me|info";
const FOLDED_DOMAIN_RE = new RegExp(
  `(?:https?:\\/\\/)?(?:www\\.)?(?:[a-z0-9-]{2,63}\\.)+(?:${DOMAIN_TLDS})\\b(?:\\/[a-z0-9._~:/?#\\[\\]@!$&'()*+,;=%-]*)?`,
  "g",
);
const DOMAIN_HINT_RE =
  /[.．·・]|https?:|www|\[\s*dot\s*\]|\(\s*dot\s*\)|（\s*dot\s*）|点\s*(?:com|net|org|cc|la|tw|cn|xyz|vip|top|icu|co|tv|hk|me|info)|點\s*(?:com|net|org|cc|la|tw|cn|xyz|vip|top|icu|co|tv|hk|me|info)/i;
const DOMAIN_HAS_LATIN_RE = /[A-Za-zＡ-Ｚａ-ｚ]/;
const BRACKET_PAIR_RE =
  /[【〖\[][^【〖\[\]】〗\n]{1,80}[】〗\]]|（[^（）\n]{1,80}）|\([^()\n]{1,80}\)/g;
const URL_TAIL = "[：:\\s]*(?:https?:\\/\\/\\S+|www\\.\\S+|(?:[A-Za-z0-9-]{2,}\\.)+(?:com|net|org|cc|la|tw|cn|xyz|vip|top)\\S*)?";
const PHRASE_SPECS = [
  { prefix: "本章未完，请点击下一页继续阅读", re: /^本章未完，请点击下一页继续阅读/, max: 24 },
  { prefix: "本章未完,请点击下一页继续阅读", re: /^本章未完,请点击下一页继续阅读/, max: 24 },
  { prefix: "本章未完请点击下一页继续阅读", re: /^本章未完请点击下一页继续阅读/, max: 22 },
  { prefix: "本章未完，请点击下一页", re: /^本章未完，请点击下一页(?!继续阅读)/, max: 16 },
  { prefix: "本章未完，請點擊下一頁繼續閱讀", re: /^本章未完，請點擊下一頁繼續閱讀/, max: 24 },
  { prefix: "本章未完，請點擊下一頁", re: /^本章未完，請點擊下一頁(?!繼續閱讀)/, max: 16 },
  { prefix: "最新章节请访问", re: new RegExp(`^最新章节请访问${URL_TAIL}`), max: 80 },
  { prefix: "最新章節請訪問", re: new RegExp(`^最新章節請訪問${URL_TAIL}`), max: 80 },
  { prefix: "请记住本站地址", re: new RegExp(`^请记住本站地址${URL_TAIL}`), max: 70 },
  { prefix: "请记住本站域名", re: new RegExp(`^请记住本站域名${URL_TAIL}`), max: 70 },
  { prefix: "请记住本书首发域名", re: new RegExp(`^请记住本书首发域名${URL_TAIL}`), max: 80 },
  { prefix: "請記住本站地址", re: new RegExp(`^請記住本站地址${URL_TAIL}`), max: 70 },
  { prefix: "請記住本站域名", re: new RegExp(`^請記住本站域名${URL_TAIL}`), max: 70 },
  { prefix: "請記住本書首發域名", re: new RegExp(`^請記住本書首發域名${URL_TAIL}`), max: 80 },
  { prefix: "天才一秒记住本站地址", re: new RegExp(`^天才一秒记住本站地址${URL_TAIL}`), max: 80 },
  { prefix: "天才一秒記住本站地址", re: new RegExp(`^天才一秒記住本站地址${URL_TAIL}`), max: 80 },
  { prefix: "手机用户请到", re: /^手机用户请到\S{0,40}阅读/, max: 56 },
  { prefix: "手機用戶請到", re: /^手機用戶請到\S{0,40}閱讀/, max: 56 },
  { prefix: "手机版阅读网址", re: new RegExp(`^手机版阅读网址${URL_TAIL}`), max: 70 },
  { prefix: "手機版閱讀網址", re: new RegExp(`^手機版閱讀網址${URL_TAIL}`), max: 70 },
  { prefix: "请在下载后24小时内删除", re: /^请在下载后24小时内删除/, max: 16 },
  { prefix: "请在下载24小时内删除", re: /^请在下载24小时内删除/, max: 14 },
  { prefix: "請在下載後24小時內刪除", re: /^請在下載後24小時內刪除/, max: 16 },
  { prefix: "資源來源於網絡", re: /^資源來源於網絡/, max: 8 },
  { prefix: "资源来源于网络", re: /^资源来源于网络/, max: 8 },
];
const PHRASE_QUICK_RE = new RegExp(
  PHRASE_SPECS.map((s) => s.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
);

function foldCodePoint(cp, ch) {
  if (cp >= 0xff21 && cp <= 0xff3a) return String.fromCharCode(cp - 0xff21 + 65).toLowerCase();
  if (cp >= 0xff41 && cp <= 0xff5a) return String.fromCharCode(cp - 0xff41 + 97);
  if (cp >= 0xff10 && cp <= 0xff19) return String.fromCharCode(cp - 0xff10 + 48);
  if (ch === "．" || ch === "·" || ch === "・" || ch === "点" || ch === "點") return ".";
  if (ch === "@" || ch === "." || ch === "-" || ch === "_" || ch === "/" || ch === ":" || ch === "%" || ch === "+" || ch === "?" || ch === "&" || ch === "=" || ch === "#") {
    return ch;
  }
  if (/[A-Za-z0-9]/.test(ch)) return ch.toLowerCase();
  return null;
}

function isSpaceChar(ch) {
  return ch === " " || ch === "\t" || ch === "\u3000";
}

function isIsolatedLatin(line, index) {
  const ch = line[index];
  if (!/[A-Za-z0-9Ａ-Ｚａ-ｚ０-９]/.test(ch)) return false;
  const prev = index > 0 ? line[index - 1] : "";
  const next = index + 1 < line.length ? line[index + 1] : "";
  const latin = /[A-Za-z0-9Ａ-Ｚａ-ｚ０-９]/;
  return !latin.test(prev) && !latin.test(next);
}

function endsDotToken(line, index) {
  if (index < 0) return false;
  const ch = line[index];
  if (/[.．·・]/.test(ch)) return true;
  if (ch !== "]" && ch !== ")" && ch !== "）") return false;
  return /[\[(（]\s*dot\s*[\])）]$/i.test(line.slice(Math.max(0, index - 8), index + 1));
}

function shouldSkipSpace(line, index) {
  let prev = index - 1;
  while (prev >= 0 && isSpaceChar(line[prev])) prev--;
  let next = index + 1;
  while (next < line.length && isSpaceChar(line[next])) next++;
  if (prev < 0 || next >= line.length) return false;
  if (endsDotToken(line, prev) || endsDotToken(line, next) || dotTokenEnd(line, next) !== -1) return true;
  return isIsolatedLatin(line, prev) && isIsolatedLatin(line, next);
}

function domainSpanAllowed(slice) {
  if (/www|https?:/i.test(slice)) return true;
  if (/[Ａ-Ｚａ-ｚ０-９．]/.test(slice)) return true;
  if (/点|點|\[\s*dot\s*\]|\(\s*dot\s*\)/i.test(slice)) return true;
  if (!/\s/.test(slice)) return true;
  const singles = slice.match(/(?:^|[\s.．。·・])[A-Za-z0-9](?=$|[\s.．。·・])/g);
  return Boolean(singles && singles.length >= 3);
}

/**
 * High-confidence URL / obfuscated-domain spans.
 * Compact domains, fullwidth letters, spaced "w w w . x . c o m", and [dot] / 点 separators.
 * Spaced multi-letter words ("end . com") are rejected.
 */
function dotTokenEnd(line, index) {
  const ch = line[index];
  if (ch !== "[" && ch !== "(" && ch !== "（") return -1;
  const rest = line.slice(index, index + 12);
  const match = /^[\[(（]\s*dot\s*[\])）]/i.exec(rest);
  return match ? index + match[0].length : -1;
}

export function findAdDomainSpans(line) {
  if (!line || !DOMAIN_HAS_LATIN_RE.test(line) || !DOMAIN_HINT_RE.test(line)) return [];
  let folded = "";
  const pieces = [];
  for (let i = 0; i < line.length; ) {
    const dotEnd = dotTokenEnd(line, i);
    if (dotEnd !== -1) {
      folded += ".";
      pieces.push({ start: i, end: dotEnd });
      i = dotEnd;
      continue;
    }
    const ch = line[i];
    if (isSpaceChar(ch)) {
      if (!shouldSkipSpace(line, i)) {
        folded += "\n";
        pieces.push({ start: i, end: i + 1 });
      }
      i += 1;
      continue;
    }
    const cp = line.codePointAt(i);
    const mapped = foldCodePoint(cp, ch);
    const next = i + (cp > 0xffff ? 2 : 1);
    if (mapped == null) {
      folded += "\n";
      pieces.push({ start: i, end: next });
    } else {
      for (const piece of mapped) {
        folded += piece;
        pieces.push({ start: i, end: next });
      }
    }
    i = next;
  }
  const spans = [];
  FOLDED_DOMAIN_RE.lastIndex = 0;
  let match;
  while ((match = FOLDED_DOMAIN_RE.exec(folded))) {
    if (!match[0]) {
      FOLDED_DOMAIN_RE.lastIndex++;
      continue;
    }
    const first = pieces[match.index];
    const last = pieces[match.index + match[0].length - 1];
    if (!first || !last) continue;
    const start = first.start;
    const end = last.end;
    const slice = line.slice(start, end);
    if (slice.length < 4 || !domainSpanAllowed(slice)) continue;
    spans.push([start, end, slice]);
  }
  return spans;
}

export function containsAdDomain(text) {
  return findAdDomainSpans(String(text ?? "")).length > 0;
}

function hanCount(text) {
  return (text.match(/\p{Script=Han}/gu) || []).length;
}

function isSitePlug(inner) {
  const trimmed = inner.trim();
  if (trimmed.length < 2 || trimmed.length > 20) return false;
  if (/[。！？，、“”「」『』]/.test(trimmed)) return false;
  return /^(?:笔趣阁|筆趣閣|[\p{Script=Han}]{0,8}(?:小说网|小說網|阅读网|閱讀網|文学网|文學網))$/u.test(trimmed);
}

function isAdBracket(inner) {
  const trimmed = inner.trim();
  if (trimmed.length < 2 || trimmed.length > 60) return false;
  if (/[“”「」『』]/.test(trimmed)) return false;
  if (isSitePlug(trimmed)) return true;
  const removed = [];
  const left = applySpanRemovals(trimmed, [...findPhraseSpans(trimmed), ...findAdDomainSpans(trimmed)], removed);
  if (removed.length === 0) return false;
  return hanCount(left) <= 4;
}

function findBracketSpans(line) {
  const spans = [];
  BRACKET_PAIR_RE.lastIndex = 0;
  let match;
  while ((match = BRACKET_PAIR_RE.exec(line))) {
    const raw = match[0];
    const inner = raw.slice(1, -1);
    if (!isAdBracket(inner)) continue;
    spans.push([match.index, match.index + raw.length, raw]);
  }
  return spans;
}

function findPhraseSpans(line) {
  if (!PHRASE_QUICK_RE.test(line)) return [];
  const spans = [];
  for (const spec of PHRASE_SPECS) {
    let from = 0;
    while (from < line.length) {
      const idx = line.indexOf(spec.prefix, from);
      if (idx === -1) break;
      const slice = line.slice(idx, idx + spec.max);
      const match = spec.re.exec(slice);
      if (match && match.index === 0) {
        spans.push([idx, idx + match[0].length, match[0]]);
        from = idx + match[0].length;
      } else {
        from = idx + spec.prefix.length;
      }
    }
  }
  return spans;
}

function mergeSpans(spans) {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = sorted[i];
    const prev = merged[merged.length - 1];
    if (start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function applySpanRemovals(line, spans, removed) {
  const merged = mergeSpans(spans);
  if (merged.length === 0) return line;
  let out = line;
  for (let i = merged.length - 1; i >= 0; i--) {
    const [start, end] = merged[i];
    const matched = out.slice(start, end);
    if (matched.trim()) removed.push(matched.trim());
    let right = out.slice(end);
    const left = out.slice(0, start);
    if (/\s$/.test(left) && /^\s/.test(right)) right = right.replace(/^\s+/, "");
    out = left + right;
  }
  return out;
}

const GLUED_SITE_TAIL = "小说网|小說網|阅读网|閱讀網|文学网|文學網|看书网|看書網|笔趣阁|筆趣閣";
const GLUED_SITE_TOKEN = `(?:[A-Za-z0-9]{0,6}[\\p{Script=Han}]{0,4}|[\\p{Script=Han}]{0,4}[A-Za-z0-9]{0,6})(?:${GLUED_SITE_TAIL})[A-Za-z0-9]{0,4}`;
const GLUED_SITE_LEAD_RE = new RegExp(
  `^[ \\t\\u3000]*(${GLUED_SITE_TOKEN})(?:[，,、:：\\s]*(?:https?:\\/\\/|www\\.)[A-Za-z0-9:/._?=&%-]*|[，,、:：]+)`,
  "u",
);
const GLUED_SITE_TRAIL_RE = new RegExp(
  `(?:[.．][。．]|[。．][.．])?(?:(?:全本|最新|无错|無錯)|[\\p{Script=Han}]{0,4}[A-Za-z0-9])(?:${GLUED_SITE_TAIL})\\s*$`,
  "u",
);

function findGluedSiteSpans(line) {
  const spans = [];
  const lead = GLUED_SITE_LEAD_RE.exec(line);
  if (lead) {
    const start = lead.index + lead[0].indexOf(lead[1]);
    spans.push([start, lead.index + lead[0].length, line.slice(start, lead.index + lead[0].length)]);
  }
  const trail = GLUED_SITE_TRAIL_RE.exec(line);
  if (trail && (spans.length === 0 || trail.index >= spans[0][1])) {
    spans.push([trail.index, trail.index + trail[0].length, trail[0]]);
  }
  return spans;
}

function signatureSpans(line) {
  return [...findBracketSpans(line), ...findPhraseSpans(line), ...findAdDomainSpans(line), ...findGluedSiteSpans(line)];
}

function buildAho(words) {
  const next = [new Map()];
  const out = [[]];
  for (const word of words) {
    let state = 0;
    for (const ch of word) {
      let nxt = next[state].get(ch);
      if (nxt == null) {
        nxt = next.length;
        next[state].set(ch, nxt);
        next.push(new Map());
        out.push([]);
      }
      state = nxt;
    }
    out[state].push(word);
  }
  const fail = new Array(next.length).fill(0);
  const queue = [];
  for (const state of next[0].values()) queue.push(state);
  for (let i = 0; i < queue.length; i++) {
    const state = queue[i];
    for (const [ch, nxt] of next[state]) {
      queue.push(nxt);
      let f = fail[state];
      while (f && !next[f].has(ch)) f = fail[f];
      fail[nxt] = next[f].has(ch) ? next[f].get(ch) : 0;
      if (fail[nxt] === nxt) fail[nxt] = 0;
      if (out[fail[nxt]].length) out[nxt] = out[nxt].concat(out[fail[nxt]]);
    }
  }
  return { next, fail, out };
}

function ahoHits(machine, text) {
  if (!machine) return [];
  const hits = [];
  let state = 0;
  let index = 0;
  for (const ch of text) {
    while (state && !machine.next[state].has(ch)) state = machine.fail[state];
    if (machine.next[state].has(ch)) state = machine.next[state].get(ch);
    index += ch.length;
    const found = machine.out[state];
    for (let i = 0; i < found.length; i++) {
      const word = found[i];
      hits.push([index - word.length, index, word]);
    }
  }
  return hits;
}

let cachedLibraryRef = null;
let cachedLibraryLen = -1;
let cachedLibraryKey = "";
let cachedLibraryMachine = null;

// Reviewed against ads-library.json. These were flagged by repeat-detection but are prose,
// an in-text joke, or the author's own note — not a scraper watermark.
const LIBRARY_KEEP_EXACT = new Set([
  "他抬手打了一个响指。",
  "大部分的时候一直都是他们的首发打野,也就是现在的高振宁.",
  "【双手打字以示清白】",
  "首发晋江文学城谢绝转载",
  "请稍等十分钟，表哥马上就更新！《龙骑战机》，首发！订阅正版，支持表哥！",
  "（更新了哈！大家多多支持！书友群欢迎大家都加进来，让浪荡知道又多少人在做俺的后盾啊！群号：28163591！群号：28163591！群号：28163591！）",
  "（二更了哈！请继续多多支持浪荡！哪里觉得有问题的话可以加书友群进来讨论一下！浪荡欢迎大家都加进来，让俺知道有多少人在支持俺啊！！群号：28163591！群号：28163591！群号：28163591！强烈呼唤中！）",
  "这本书纵横中文网首发，免费作品，请看盗版的朋友来纵横看吧，只需注册个账号，就可以免费阅读了。大家支持老虎哦！",
  "如果您喜欢这部作品，欢迎您来起点（qidian.com）投推荐票、月票，您的支持，就是我最大的动力",
  "网页网址：http://my.jjwxc.net/sp/essay/index.php（记得点正在投票那个页面）",
]);

const STRONG_PROMO_RE =
  /欢迎访问|歡迎訪問|泽虎|澤虎|阅读网站|閱讀網站|在线阅读|在線閱讀|浏览器中输入|瀏覽器中輸入|十万本|尽在|盡在|下载|下載|电子书|電子書|小说网|小說網|阅读网|閱讀網|文学网|文學網|最新章节|最新章節|手机阅读|手機閱讀|手机版|手機版|请记住本站|請記住本站|请记住本书|請記住本書|域名|发邮件|發郵件|无弹窗|無彈窗|笔趣阁|筆趣閣|收藏本站|公众号|公眾號|本章未完|点击下一页|點擊下一頁|24\s*小时|24\s*小時|版权归|版權歸|仅供个人|僅供個人|仅供读者|僅供讀者|试读|試讀|最快更新|无广告|無廣告|全文字|TXT|txt|免费阅读|免費閱讀|免费下载|免費下載|书友群|書友群|QQ群|ＱＱ群|群号：|群號：|书迷楼|書迷樓|手打吧|手打上传|手打更新|疯子手打|重要提示/i;

function isAuthorNote(phrase) {
  if (/24\s*小时|24\s*小時|版权归|版權歸|本章未完|仅供个人学习|僅供個人學習|仅供读者预览|僅供讀者預覽/.test(phrase)) {
    return false;
  }
  return /更新了哈|二更了哈|表哥马上就更新|谢绝转载|謝絕轉載/.test(phrase);
}

function hasUrlToken(text) {
  return containsAdDomain(text) || /https?:\/\//i.test(text) || /www\./i.test(text);
}

function looksLikeNarrative(left) {
  return /笑了|说道|抬手|点烟|问道|看着|走进|听见/.test(left);
}

const EXTRA_AD_RE =
  /正在手打中|请记住群|請記住群|请记住我们|天才本站|本站地址|免费制作|免費製作|手打★|★手打|百度贴吧首发|百度貼吧首發|小说快捕|小說快捕|弹出广告|彈出廣告|本小说由.{0,12}首发|本书首发|小[\s.。．_＿%^]*说[\s.。．_＿%^]*t[\s.。．_＿%^*]*xt|说[\W_]{0,4}t[\W_]{0,4}xt|xiaoshuotxt|xiao\s*shu|w\s+w\s+w|j\.m首发|520\.xyz|新八一|神仙道|1⑹k|仓鼠屯书|倉鼠屯書|手机请访问|手機請訪問|未完待续，如欲知后事如何|加入群聊|nixihou|biquwu|kuaibu/i;

/**
 * Case-by-case decision for one algorithm/library phrase.
 * Exact scraper watermarks, disclaimers, and site plugs are removed.
 * A sentence that merely contains a domain, or a repeated line of story, is kept
 * so the domain pass can cut the URL without taking the surrounding prose.
 */
export function isLibraryAdPhrase(phrase) {
  const text = String(phrase ?? "").trim();
  if (text.length < 4 || text.length > 2000) return false;
  if (LIBRARY_KEEP_EXACT.has(text)) return false;
  if (isAuthorNote(text)) return false;
  if (/抬手打了一个响指/.test(text) && !hasUrlToken(text)) return false;
  if (/首发打野|首發打野/.test(text) && !hasUrlToken(text)) return false;

  const glued = findGluedSiteSpans(text);
  if (glued.length) {
    const rest = applySpanRemovals(text, glued, []).trim();
    const restPromo = STRONG_PROMO_RE.test(rest) || EXTRA_AD_RE.test(rest);
    if (hanCount(rest) >= 8 && !restPromo) return false;
  }

  const removed = [];
  const left = applySpanRemovals(text, [...findAdDomainSpans(text), ...findPhraseSpans(text)], removed);
  const promo = STRONG_PROMO_RE.test(text) || EXTRA_AD_RE.test(text) || /OCR|ＯＣＲ|精校】|精校\)|精校\]/.test(text);
  const typistCredit = /[【〖\[（(]\s*[^【〖\[（(】〗\]）)\n]{0,12}手打/.test(text);
  if (hasUrlToken(text)) {
    if (looksLikeNarrative(left) && !promo) return false;
    return true;
  }
  if (promo || typistCredit || findPhraseSpans(text).length > 0) return true;
  const bare = text.replace(/^[【〖\[（(★□◆◇<>《》\s]+|[】〗\]）)★\s]+$/g, "");
  if (isSitePlug(bare)) return true;
  return false;
}

export function selectSafeLibraryPhrases(phrases) {
  const unique = [];
  const seen = new Set();
  for (const raw of phrases || []) {
    const phrase = String(raw ?? "").trim();
    if (!phrase || seen.has(phrase)) continue;
    if (!isLibraryAdPhrase(phrase)) continue;
    seen.add(phrase);
    unique.push(phrase);
  }
  unique.sort((a, b) => b.length - a.length);
  return unique;
}

function libraryMachine(phrases) {
  if (!phrases || phrases.length === 0) return null;
  if (phrases === cachedLibraryRef && phrases.length === cachedLibraryLen) return cachedLibraryMachine;
  const safe = selectSafeLibraryPhrases(phrases);
  const key = safe.join("\n");
  cachedLibraryRef = phrases;
  cachedLibraryLen = phrases.length;
  if (key === cachedLibraryKey && cachedLibraryMachine) return cachedLibraryMachine;
  cachedLibraryKey = key;
  cachedLibraryMachine = safe.length ? buildAho(safe) : null;
  return cachedLibraryMachine;
}

function snippetAround(line, match) {
  const idx = match ? line.indexOf(match) : -1;
  if (idx === -1) return line.trim().slice(0, 120);
  const start = Math.max(0, idx - 24);
  const end = Math.min(line.length, idx + match.length + 24);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < line.length ? "…" : "";
  return `${prefix}${line.slice(start, end).trim()}${suffix}`;
}

/**
 * Remove scraper ads: obfuscated domains, exact watermark clauses, site-plug brackets,
 * and library phrases judged to be ads. Repeated story lines and author notes are kept.
 */
export function stripKnownAds(text, libraryPhrases = []) {
  const machine = libraryMachine(libraryPhrases);
  const normalized = String(text ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const matches = [];
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const original = lines[i];
    const removed = [];
    let line = original;
    if (machine) line = applySpanRemovals(line, ahoHits(machine, line), removed);
    line = applySpanRemovals(line, signatureSpans(line), removed);
    if (removed.length === 0) {
      out.push(original);
      continue;
    }
    for (const match of removed) {
      matches.push({
        line: i + 1,
        match: match.slice(0, 200),
        context: snippetAround(original, match).slice(0, 180),
      });
    }
    if (line.trim() === "") continue;
    out.push(line);
  }
  return { text: out.join("\n"), matches };
}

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
