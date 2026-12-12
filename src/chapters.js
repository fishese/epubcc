/**
 * Detects ellipsis-separated chapters, CJK and Latin structural headings,
 * and fallback Chinese line-shape chapter patterns (Arabic numerals, Chinese
 * numerals, hash-wrapped headings, and standalone short titles) while
 * rejecting ordinary prose and dialogue lines.
 */
export const CHAPTER_SEPARATOR = "\u2026".repeat(30);

const NUMBER = "[0-9０-９零〇一二三四五六七八九十百千万萬兩两]+";
// Primary chapter units that occasionally omit a space before the title (e.g. 第一章启程).
const PRIMARY_UNIT = "章回卷";
// Secondary units that are also common nouns in prose (第一句话, 第一节课, 第一部电影)
// and therefore require end-of-line or an explicit separator after the unit.
const SECONDARY_UNIT = "节節部集篇话話幕折";
const CJK_SEP = "[\\s　:：·・—─\\-、,，.．\\]】）)《【（(\\[「『]";
const CJK_PROSE_PUNCT = /[，,;；。！？?!“”"「」『』]/;
const CJK_PROSE_FOLLOW = /^(?:的|是|在|了|就|也|都|还|還|说|說|见|見|来|來|去|看|听|聽|课|課|车|車|天|年|个|個|句|段|遍|到|上|下|里|裡|中|后|後|前|时|時|有|没|沒|被|把|让|讓|给|給|和|与|與|很|太|真|又|再|才|已|正|从|從|向|对|對|为|為)/;
const CJK_OPEN_PREFIX = "(?:[【（(\\[]|#+(?:\\s|　)*|=+(?:\\s|　)*)?";
const CJK_CLOSE_SUFFIX = "(?:[】）)\\]]|(?:\\s|　)*#+|(?:\\s|　)*=+)?";

const CJK_PRIMARY_HEADING = new RegExp(
  `^${CJK_OPEN_PREFIX}第\\s*${NUMBER}\\s*[${PRIMARY_UNIT}](?:${CJK_SEP}[^\\n]{0,65}|[^\\s\\n]{1,24})?${CJK_CLOSE_SUFFIX}$`,
);
const CJK_SECONDARY_HEADING = new RegExp(
  `^${CJK_OPEN_PREFIX}第\\s*${NUMBER}\\s*[${SECONDARY_UNIT}](?:${CJK_SEP}[^\\n]{0,65})?${CJK_CLOSE_SUFFIX}$`,
);
const CJK_NO_SEP_TAIL = new RegExp(
  `^${CJK_OPEN_PREFIX}第\\s*${NUMBER}\\s*[${PRIMARY_UNIT}]([^\\s　:：·・—─\\-、,，.．\\]】）)《【（(\\[「『\\n]+)`,
);
const CJK_SPECIAL_HEADING = new RegExp(
  `^${CJK_OPEN_PREFIX}(?:序章|楔子|终章|終章|后记|後記|尾声|尾聲|番外)(?:[0-9０-９〇零一二两兩三四五六七八九十百千万萬]{1,4}|篇)?(?:${CJK_SEP}[^\\n]{0,30})?${CJK_CLOSE_SUFFIX}$`,
);
const CJK_EXPLICIT_SEP_HEADING = new RegExp(
  `^${CJK_OPEN_PREFIX}第\\s*${NUMBER}\\s*[${PRIMARY_UNIT}${SECONDARY_UNIT}]${CJK_SEP}+([^\\n]{1,30})$`,
);
const CJK_SECONDARY_COMMA = new RegExp(
  `^${CJK_OPEN_PREFIX}第\\s*${NUMBER}\\s*[${SECONDARY_UNIT}][,，]`,
);
// Watermark/symbol prefix before a chapter heading: "[www.example.com]、第一章" or "、第一章"
const CJK_WATERMARK_HEADING = new RegExp(
  `^(?:.{0,48}[\\[\\]【】()（）.．·★◇~][^\\n]{0,16})?、第\\s*${NUMBER}\\s*[${PRIMARY_UNIT}](?:[\\s　:：，,][^\\n]{0,30})?$`,
);
// "第一篇……第一章标题" and "正文卷 第1章 标题": the volume label sits in front of the chapter.
const VOLUME_PREFIX = new RegExp(
  `^(?:第\\s*${NUMBER}\\s*[篇卷部集][^\\n，。！？；?!]{0,60}?|[\\u4e00-\\u9fff]{2,8}卷[\\s　]+)(?=第\\s*${NUMBER}\\s*[${PRIMARY_UNIT}])`,
);
const DIALOGUE_OPEN_QUOTE = /^["“”'‘’「」『』]/;
const TRAILING_BRACKET_COMMENT = /(?:[\s　]*(?:\[[^\]\n]{1,40}\]|\([^)\n]{1,40}\)|（[^）\n]{1,40}）))+$/;

const NUMBER_WORD =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty";
const LATIN_NUMBER = `\\d{1,4}|[IVXLCDM]{1,8}|(?:${NUMBER_WORD})(?:[-\\s](?:one|two|three|four|five|six|seven|eight|nine))?`;
const LATIN_TAIL = `(?:\\s*(?:[:\\u2014\\u2013\\-]|\\.)(?:\\s+\\S[^\\n]{0,60})?)?`;
const LATIN_HEADING = new RegExp(
  `^(?:chapter|part|book|section)\\s+(?:${LATIN_NUMBER})\\b${LATIN_TAIL}$`,
  "i",
);
const LATIN_SPECIAL = new RegExp(
  `^(?:prologue|epilogue|preface|foreword|afterword|introduction|conclusion|appendix(?:\\s+(?:\\d{1,3}|[A-Z]|[IVXLCDM]{1,8}))?)${LATIN_TAIL}$`,
  "i",
);
const RUSSIAN_HEADING = /^Глава\s+(?:\d{1,4}|[IVXLCDM]{1,8})\b(?:\s*(?:[:\u2014\u2013\-]|\.)(?:\s+\S[^\n]{0,60})?)?$/;
const LATIN_PROSE_END = /[.!?]["'”’)]*$/;
const LATIN_QUOTE = /["“”「」『』]/;

const VOLUME_HEADING = new RegExp(
  `^(?:(?:【|（|\\(|\\[)?第\\s*${NUMBER}\\s*[卷部集篇]|(?:part|book|volume)\\s+(?:${LATIN_NUMBER})\\b)`,
  "i",
);

const HAS_CJK = /[\u4E00-\u9FFF]/;
const TRAILING_CLEANUP_PUNCT = /[,.;:({[，。；“：《（、‘]$/;
const QUOTE_WRAPPED = /^\p{Ps}.*\p{Pe}$/u;
const TITLE_ENDING_CHAR = /(?:\p{L}|\p{Nd}|[】\]）)#])$/u;
const PROSE_ENDING_PUNCT = /[，。！？；：,.!?;:、“”"’'…—\-]$/;
const ARABIC_LEAD = /^([0-9]+)(.*)$/;
const CJK_NUM_HEADING = /^[〇零一二两兩三四五六七八九十百千万萬]{1,5}(?:[、.．:：\s　]|$)/;
const CJK_SPECIAL_OPENING = /^(?:[【（(\[]|#+\s*)?(?:序章|楔子|前言|引子|序)(?:$|[\s　:：·・—─\-、.．\]】）)])/;
const ARABIC_HEADING_SEP = /^[、.．:：·・—─\-\s　【（(\[《「『]/;
const PAIR_SEPARATOR = /^[、.．\s　]+/;
const BARE_DIGITS = /^[0-9]+$/;

function assignHierarchy(chapters) {
  const hasVolume = chapters.some((ch) => VOLUME_HEADING.test(ch.title || ""));
  const hasNonVolume = chapters.some((ch) => !VOLUME_HEADING.test(ch.title || ""));
  if (!hasVolume || !hasNonVolume) {
    return chapters.map((ch) => ({ ...ch, depth: 0 }));
  }
  let seenVolume = false;
  return chapters.map((ch) => {
    if (VOLUME_HEADING.test(ch.title || "")) {
      seenVolume = true;
      return { ...ch, depth: 0 };
    }
    return { ...ch, depth: seenVolume ? 1 : 0 };
  });
}

export function splitChapters(text, fallbackTitle, mode = "auto") {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const marker = new RegExp(`^${CHAPTER_SEPARATOR}[ \\t]*\\n([^\\n]+)\\n`, "gm");
  const names = [];
  const bodies = [];
  const headingFlags = [];
  let bodyStart = -1;
  let chapter = null;
  let match;
  while ((match = marker.exec(normalized))) {
    if (chapter == null) {
      const preface = normalized.slice(0, match.index).trim();
      if (preface) {
        names.push("前言");
        bodies.push(preface);
        headingFlags.push(false);
      }
    } else {
      names.push(chapter);
      bodies.push(normalized.slice(bodyStart, match.index).trim());
      headingFlags.push(true);
    }
    chapter = match[1].trim();
    bodyStart = match.index + match[0].length;
  }
  if (chapter == null) {
    if (mode === "ellipsis") return [{ title: fallbackTitle || "正文", body: normalized.trim(), hasHeading: false, depth: 0 }];
    return splitHeadings(normalized, fallbackTitle);
  }
  if (mode === "heading") return splitHeadings(normalized, fallbackTitle);
  names.push(chapter);
  bodies.push(normalized.slice(bodyStart).trim());
  headingFlags.push(true);
  return assignHierarchy(keepChaptersWithText(names.map((title, i) => ({ title, body: bodies[i], hasHeading: headingFlags[i] }))));
}

function keepChaptersWithText(chapters) {
  const kept = [];
  for (const chapter of chapters) {
    if (chapter.body.trim()) {
      kept.push(chapter);
      continue;
    }
    if (!kept.length) kept.push({ title: "前言", body: chapter.title, hasHeading: false });
    else kept[kept.length - 1].body = `${kept[kept.length - 1].body}\n${chapter.title}`.trim();
  }
  return kept;
}

function stripVolumePrefix(line) {
  const match = VOLUME_PREFIX.exec(line);
  return match ? line.slice(match[0].length) : line;
}

function polishPrefixedHeading(line) {
  return line.replace(TRAILING_BRACKET_COMMENT, "").replace(/[？！?!]+$/u, "").replace(/。$/u, "").trim();
}

function acceptPrefixedHeading(line) {
  if (isCjkHeading(line)) return true;
  const polished = polishPrefixedHeading(line);
  if (polished && polished !== line && isCjkHeading(polished)) return true;
  if (/[。；;]/.test(line)) return false;
  const opened = line.replace(/[“”"「」『』]/g, "").replace(/…+/g, "").replace(/[，,？！?!]/g, "");
  if (opened !== line && isCjkHeading(opened)) return true;
  // The volume label is already specific. 天价悬赏 and 看守所 are titles, not 三天 / 看见.
  const title = opened === line ? line : opened;
  if (/[。；;，,？！?!“”"「」『』]/.test(title)) return false;
  if (title.length >= 80) return false;
  if (title.length >= 40 && !/[)\）\]]$/.test(title)) return false;
  return CJK_PRIMARY_HEADING.test(title);
}

function isCjkHeading(line) {
  const stripped = stripVolumePrefix(line);
  if (stripped !== line) return acceptPrefixedHeading(stripped);
  const len = line.length;
  if (len < 2 || len >= 80) return false;
  if (len >= 40 && !/[)\）\]]$/.test(line)) return false;
  if (DIALOGUE_OPEN_QUOTE.test(line)) return false;
  const core = line.replace(TRAILING_BRACKET_COMMENT, "").trim();
  if (!core) return false;
  if (/[。；;]/.test(core)) return false;
  const explicitSep = CJK_EXPLICIT_SEP_HEADING.exec(core);
  if (explicitSep && (!CJK_SECONDARY_COMMA.test(core) || !/[！？?!]$/.test(explicitSep[1].trim()))) return true;
  if (CJK_WATERMARK_HEADING.test(core)) return true;
  if (CJK_PROSE_PUNCT.test(core)) return false;
  if (CJK_SPECIAL_HEADING.test(line)) return true;
  if (CJK_SECONDARY_HEADING.test(line)) return true;
  if (!CJK_PRIMARY_HEADING.test(line)) return false;
  const noSep = CJK_NO_SEP_TAIL.exec(line);
  if (noSep && CJK_PROSE_FOLLOW.test(noSep[1])) return false;
  return true;
}

function isLatinHeading(line) {
  if (line.length > 72) return false;
  if (LATIN_QUOTE.test(line)) return false;
  if (RUSSIAN_HEADING.test(line)) return true;
  if (!LATIN_HEADING.test(line) && !LATIN_SPECIAL.test(line)) return false;
  // Reject lines that look like a full prose sentence after a separator,
  // e.g. "Conclusion. It was all over." or "Part 1: The sun rose, and they left."
  const sepMatch = /^(?:chapter|part|book|section|prologue|epilogue|preface|foreword|afterword|introduction|conclusion|appendix)(?:\s+(?:\d{1,4}|[IVXLCDM]{1,8}|[A-Z]|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?))?\s*([:\u2014\u2013\-.])\s+(\S.*)$/i.exec(line);
  if (sepMatch) {
    const tail = sepMatch[2].trim();
    if (LATIN_PROSE_END.test(tail)) return false;
    if (/[;?!]/.test(tail)) return false;
    if (tail.split(/\s+/).length > 10) return false;
  }
  return true;
}

export function isHeading(line) {
  if (!line) return false;
  return isCjkHeading(line) || isLatinHeading(line);
}

function hasTextBeforeNextHeading(lines, index, allowVolumeIntoChapter = false) {
  for (let i = index + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (!isHeading(trimmed)) return true;
    // A volume heading directly followed by a real non-volume chapter is valid structure, not a TOC list.
    if (allowVolumeIntoChapter && !VOLUME_HEADING.test(trimmed)) {
      return hasTextBeforeNextHeading(lines, i, false);
    }
    return false;
  }
  return false;
}

function computeLineOffsets(lines) {
  const offsets = new Array(lines.length);
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    offsets[i] = pos;
    pos += lines[i].length + 1;
  }
  return offsets;
}

function scanPrimaryHeadings(lines, offsets, isCjk) {
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || !isHeading(trimmed)) continue;
    if (!hasTextBeforeNextHeading(lines, i, VOLUME_HEADING.test(trimmed))) continue;
    hits.push({
      lineIndex: i,
      title: trimmed.replace(/^、(?=第)/, ""),
      pos: offsets[i],
      indented: /^[ \t\u3000\u00a0]/.test(raw),
      endsWithPunct: TRAILING_CLEANUP_PUNCT.test(trimmed),
    });
  }
  if (hits.length > 10) {
    let filtered = hits;
    const indentedCount = filtered.filter((h) => h.indented).length;
    if (indentedCount > 0 && indentedCount * 5 < filtered.length) {
      // Keep a leading indented heading. Later indented lines are the false positives.
      filtered = filtered.filter((h, index) => index === 0 || !h.indented);
    }
    const punctCount = filtered.filter((h) => h.endsWithPunct).length;
    if (punctCount > 0 && punctCount * 5 < filtered.length) {
      filtered = filtered.filter((h) => !h.endsWithPunct);
    }
    if (!isCjk && filtered.length > 10) {
      const mean = filtered.reduce((sum, h) => sum + h.title.length, 0) / filtered.length;
      const maxLen = Math.max(10, mean) * 2;
      filtered = filtered.filter((h) => h.title.length <= maxLen);
    }
    if (
      isCjk &&
      filtered.length >= 2 &&
      /^第\s*[一1]/.test(filtered[1].title) &&
      !/^第\s*[一1]/.test(filtered[0].title) &&
      !CJK_SPECIAL_OPENING.test(filtered[0].title) &&
      filtered[1].pos - filtered[0].pos < 100
    ) {
      filtered = filtered.slice(1);
    }
    return filtered;
  }
  return hits;
}

function pushWithGap(list, hit, minGap = 100) {
  if (list.length > 0 && hit.pos - list[list.length - 1].pos < minGap) {
    list[list.length - 1] = hit;
  } else {
    list.push(hit);
  }
}

const ARABIC_GLUED_TITLE = /^[\u4e00-\u9fffA-Za-z]/;
const ARABIC_MEASURE_WORD = /^[人天年个月只名位次分秒岁]/;

function isArabicHeadingRest(rest, digitLength) {
  if (!rest) return true;
  // 12标题 and 12ABO：标题 have no separator. 299天边来客 may start with 天.
  // 3天 / 80名 / 12月 stay out: a one- or two-digit number glued to a measure word.
  if (ARABIC_GLUED_TITLE.test(rest)) {
    return !(digitLength <= 2 && ARABIC_MEASURE_WORD.test(rest));
  }
  if (!ARABIC_HEADING_SEP.test(rest)) return false;
  return true;
}

function scanArabicNumbers(lines, offsets, cap) {
  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.length >= cap) continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length >= cap) continue;
    const m = ARABIC_LEAD.exec(trimmed);
    if (!m) continue;
    const num = Number.parseInt(m[1], 10);
    if (!Number.isSafeInteger(num)) continue;
    if (!isArabicHeadingRest(m[2], m[1].length)) continue;

    let hitLine = i;
    let hitTitle = trimmed;
    let skipBeforeIndex = i;

    // When a bare integer introduces a titled line with the same integer,
    // promote the titled line so the contents entry carries the chapter title.
    if (BARE_DIGITS.test(trimmed)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && lines[j].length < cap) {
        const nextTrimmed = lines[j].trim();
        if (nextTrimmed.length < cap) {
          const nextMatch = ARABIC_LEAD.exec(nextTrimmed);
          if (nextMatch && Number.parseInt(nextMatch[1], 10) === num) {
            const rest = nextMatch[2];
            if (
              PAIR_SEPARATOR.test(rest) &&
              !/[。；;]/.test(rest) &&
              rest.replace(PAIR_SEPARATOR, "").trim().length > 0
            ) {
              hitLine = j;
              hitTitle = nextTrimmed;
              skipBeforeIndex = i;
              i = j;
            }
          }
        }
      }
    }

    if (
      candidates.length > 0 &&
      candidates[candidates.length - 1].num === num &&
      candidates[candidates.length - 1].title === hitTitle
    ) {
      continue;
    }

    candidates.push({
      num,
      lineIndex: hitLine,
      title: hitTitle,
      pos: offsets[hitLine],
      skipBeforeIndex,
    });
  }

  if (candidates.length === 0) return [];

  // Prefer the run of single-step titles over a stray higher number.
  // A line starting with 82 inside chapter 58 must not become the next chapter,
  // or 59, 60, … would be dropped until the numbers climbed past 82.
  const n = candidates.length;
  const dp = new Float64Array(n);
  const prev = new Int32Array(n).fill(-1);
  const LOOKBACK = 200;

  let bestIdx = 0;
  for (let i = 0; i < n; i++) {
    const cur = candidates[i];
    dp[i] = 1 + (cur.num <= 2 ? 0.2 : 0);
    const stop = Math.max(0, i - LOOKBACK);
    for (let p = i - 1; p >= stop; p--) {
      const prior = candidates[p];
      if (cur.pos - prior.pos < 100) continue;
      const diff = cur.num - prior.num;
      if (diff <= 0 || diff >= 100) continue;
      if (cur.title === prior.title) continue;
      const stepScore = diff === 1 ? 1.05 : diff <= 5 ? 1.0 : 0.9;
      const score = dp[p] + stepScore;
      if (score > dp[i]) {
        dp[i] = score;
        prev[i] = p;
      }
    }
    if (dp[i] >= dp[bestIdx]) {
      bestIdx = i;
    }
  }

  const chain = [];
  for (let idx = bestIdx; idx !== -1; idx = prev[idx]) {
    chain.push(candidates[idx]);
  }
  chain.reverse();

  // Drop an unconfirmed large jump on the very last hit when the series otherwise stepped normally.
  if (
    chain.length >= 5 &&
    chain[chain.length - 1].num - chain[chain.length - 2].num > 5
  ) {
    chain.pop();
  }

  return chain;
}

function scanCjkNumerals(lines, offsets, cap) {
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.length >= cap) continue;
    if (!CJK_NUM_HEADING.test(trimmed)) continue;
    if (CJK_PROSE_PUNCT.test(trimmed)) continue;
    if (hits.length > 0 && hits[hits.length - 1].title === trimmed) continue;
    pushWithGap(hits, { lineIndex: i, title: trimmed, pos: offsets[i] }, 100);
  }
  return hits;
}

function scanHashWrapped(lines, offsets, cap) {
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length <= 6 || trimmed.length >= cap) continue;
    if (!trimmed.startsWith("##") || !trimmed.endsWith("##")) continue;
    if (hits.length > 0 && hits[hits.length - 1].title === trimmed) continue;
    pushWithGap(hits, { lineIndex: i, title: trimmed, pos: offsets[i] }, 100);
  }
  return hits;
}

function scanBlankLineTitles(lines, offsets, cap, blankLineParagraphs) {
  const hits = [];
  const limit = Math.min(30, cap);
  for (let i = 1; i + 1 < lines.length; i++) {
    if (lines[i - 1].trim() !== "" || lines[i + 1].trim() !== "") continue;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length >= limit) continue;
    if (QUOTE_WRAPPED.test(trimmed)) continue;
    if (PROSE_ENDING_PUNCT.test(trimmed)) continue;
    const indented = /^[ \t\u3000\u00a0]/.test(raw);
    const validEnd = TITLE_ENDING_CHAR.test(trimmed);
    if (!indented && !validEnd) continue;
    if (blankLineParagraphs) {
      const doubleBlankBefore = i >= 2 && lines[i - 2].trim() === "";
      if (!doubleBlankBefore && !(indented && validEnd)) continue;
    }
    let recentDup = false;
    for (let k = Math.max(0, hits.length - 5); k < hits.length; k++) {
      if (hits[k].title === trimmed) {
        recentDup = true;
        break;
      }
    }
    if (recentDup) continue;
    pushWithGap(hits, { lineIndex: i, title: trimmed, pos: offsets[i] }, 100);
  }
  return hits;
}

function scanClosingCharTitles(lines, offsets, cap) {
  const hits = [];
  const limit = Math.min(30, cap);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.length >= limit) continue;
    if (QUOTE_WRAPPED.test(trimmed)) continue;
    if (PROSE_ENDING_PUNCT.test(trimmed)) continue;
    if (!TITLE_ENDING_CHAR.test(trimmed)) continue;
    if (hits.length > 0 && hits[hits.length - 1].title === trimmed) continue;
    pushWithGap(hits, { lineIndex: i, title: trimmed, pos: offsets[i] }, 100);
    if ((i < 500 && hits.length > 100) || (i < 2000 && hits.length > 300)) {
      return [];
    }
  }
  if (hits.length >= 4) {
    const span = hits[hits.length - 1].pos - hits[0].pos;
    if (span / (hits.length - 1) < 200) return [];
  }
  return hits;
}

function filterStrayLineShapeHits(hits) {
  if (hits.length <= 20) return hits;
  const sampleSize = Math.min(100, hits.length);
  let withoutDi = 0;
  for (let i = 0; i < sampleSize; i++) {
    if (!hits[i].title.includes("第")) withoutDi++;
  }
  const shouldFilter = (hits.length >= 100 && withoutDi < 20) || (hits.length > 20 && withoutDi <= 4);
  if (!shouldFilter) return hits;
  return hits.filter((h, idx) => idx < 2 || h.title.includes("第") || h.title.includes("番外"));
}

function scanLineShapes(lines, offsets, text, primaryCount = 0) {
  const cap = text.slice(0, 4000).includes("###") ? 40 : 80;
  const skipLoose = primaryCount >= 4;

  const arabic = scanArabicNumbers(lines, offsets, cap);
  const cjkNum = scanCjkNumerals(lines, offsets, cap);
  const hash = scanHashWrapped(lines, offsets, cap);

  let winner = arabic.length >= cjkNum.length
    ? { type: "arabic", hits: arabic }
    : { type: "cjk_num", hits: cjkNum };

  // A real numbered sequence stays. Short lines between paragraphs must not
  // replace it just because there are more of them.
  if (winner.hits.length >= 4) {
    if (hash.length > 20 && hash.length > winner.hits.length) {
      winner = { type: "hash", hits: hash };
    }
    return { type: winner.type, hits: filterStrayLineShapeHits(winner.hits) };
  }

  if (skipLoose) {
    if (hash.length > 20 && hash.length > winner.hits.length) {
      return { type: "hash", hits: filterStrayLineShapeHits(hash) };
    }
    return { type: "none", hits: [] };
  }

  let nonEmpty = 0;
  let precededByBlank = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== "") {
      nonEmpty++;
      if (i > 0 && lines[i - 1].trim() === "") precededByBlank++;
    }
  }
  const blankLineParagraphs = nonEmpty > 10 && precededByBlank / nonEmpty > 0.5;
  const blankLine = scanBlankLineTitles(lines, offsets, cap, blankLineParagraphs);
  const closingChar = blankLine.length >= 10 ? [] : scanClosingCharTitles(lines, offsets, cap);

  if (blankLine.length >= 4 && (winner.hits.length < 4 || blankLine.length > winner.hits.length * 2)) {
    winner = { type: "blank_line", hits: blankLine };
  }
  if (hash.length > 20 && hash.length > winner.hits.length) {
    winner = { type: "hash", hits: hash };
  }
  if (winner.hits.length < 4) {
    winner = { type: "none", hits: [] };
  }
  if (closingChar.length >= 4 && (winner.hits.length < 4 || closingChar.length > winner.hits.length * 4)) {
    winner = { type: "closing_char", hits: closingChar };
  }
  if (winner.hits.length < 4) {
    return { type: "none", hits: [] };
  }
  return { type: winner.type, hits: filterStrayLineShapeHits(winner.hits) };
}

function buildChaptersFromHits(lines, hits, fallbackTitle) {
  if (!hits.length) {
    return [{ title: fallbackTitle || "正文", body: lines.join("\n").trim(), hasHeading: false, depth: 0 }];
  }
  const chapters = [];
  const firstEnd = hits[0].skipBeforeIndex ?? hits[0].lineIndex;
  const preface = lines.slice(0, firstEnd).join("\n").trim();
  if (preface) {
    chapters.push({ title: fallbackTitle || "正文", body: preface, hasHeading: false });
  }
  for (let k = 0; k < hits.length; k++) {
    const start = hits[k].lineIndex + 1;
    const end = k + 1 < hits.length
      ? (hits[k + 1].skipBeforeIndex ?? hits[k + 1].lineIndex)
      : lines.length;
    const body = lines.slice(start, end).join("\n").trim();
    chapters.push({ title: hits[k].title, body, hasHeading: true });
  }
  return assignHierarchy(chapters);
}

function splitHeadings(text, fallbackTitle) {
  const lines = text.split("\n");
  const offsets = computeLineOffsets(lines);
  const isCjk = HAS_CJK.test(text);
  const primary = scanPrimaryHeadings(lines, offsets, isCjk);

  let chosen = primary;
  // Skip fallback line-shape scans when primary headings already cover the text densely.
  const densePrimary = primary.length >= 10 && text.length / primary.length < 20000;
  if (isCjk && !densePrimary) {
    const shapes = scanLineShapes(lines, offsets, text, primary.length);
    if (shapes.hits.length >= 4) {
      const suspicious = shapes.type === "blank_line" || shapes.type === "closing_char";
      // Once real headings exist, loose short-line matches must not be inserted between them.
      const beatsPrimary = suspicious
        ? primary.length < 4 &&
          (primary.length < 10 ? shapes.hits.length > primary.length * 2 : shapes.hits.length > primary.length * 4)
        : shapes.hits.length > primary.length * 1.1;
      if (beatsPrimary) chosen = shapes.hits;
    }
  }

  return buildChaptersFromHits(lines, chosen, fallbackTitle);
}
