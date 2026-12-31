import * as OpenCC from "opencc-js/cn2t";
import { ConverterBuilder } from "opencc-js/core";

export const DEFAULT_MODE = "hk";

export const MODES = [
  { value: "hk", label: "香港繁體（保留用詞）" },
  { value: "tw", label: "台灣正體（保留用詞）" },
  { value: "twp", label: "台灣繁體（轉換用詞）" },
  { value: "t", label: "通用繁體（保留用詞，採用常見字形）" },
];

const VALID_MODES = new Set(MODES.map((m) => m.value));
const CONVERTERS = new Map();

// Protect these phrases from OpenCC's shorter 是只 → 是隻 match.
// Keep this narrow: 是只有 can also mean 是隻有 (a classifier + 有).
const READER_PHRASES = "是不是只有 是不是只有|不是只有 不是只有";

// OpenCC's generic output is an intermediate historical form, rather than a
// modern regional standard. Prefer a small set of common forms shared by its
// Taiwan and Hong Kong dictionaries. Apply these only to matching simplified
// source entries, so explicitly authored traditional variants are preserved.
const GENERIC_READER_VARIANTS = [
  ["吃", "喫", "吃"], ["为", "爲", "為"], ["众", "衆", "眾"],
  ["伪", "僞", "偽"], ["才", "纔", "才"], ["唇", "脣", "唇"],
  ["秘", "祕", "秘"], ["核", "覈", "核"], ["皂", "皁", "皂"],
];

// These names use 喫茶 even in both of OpenCC's regional dictionaries.
const KEEP_EAT_VARIANT = new Set(["吃茶小舖", "纯吃茶"]);

function genericTraditionalConverter() {
  const { normalizationChain, conversionChain } = OpenCC.Locale.configs.s2t;
  const adjusted = conversionChain.map((group) => group.map((dict) => {
    const entries = typeof dict === "string"
      ? dict.split("|").map((entry) => entry.split(" "))
      : dict;
    return entries.map(([source, target]) => {
      let result = target;
      for (const [input, historical, modern] of GENERIC_READER_VARIANTS) {
        if (source.includes(input) && !source.includes(historical) &&
            !(input === "吃" && KEEP_EAT_VARIANT.has(source))) {
          result = result.replaceAll(historical, modern);
        }
      }
      return [source, result];
    });
  }));
  adjusted[0].unshift(READER_PHRASES);
  return OpenCC.ConverterFactory(...normalizationChain, ...adjusted);
}

function regionalTraditionalConverter(to) {
  const key = `s2${to}`;
  const config = OpenCC.Locale.configs[key];
  const locale = {
    ...OpenCC.Locale,
    configs: {
      ...OpenCC.Locale.configs,
      [key]: {
        ...config,
        segmentation: [READER_PHRASES, ...config.segmentation],
        conversionChain: [[READER_PHRASES, ...config.conversionChain[0]], ...config.conversionChain.slice(1)],
      },
    },
  };
  return ConverterBuilder(locale)({ from: "cn", to });
}

function getConverter(mode) {
  const key = VALID_MODES.has(mode) ? mode : DEFAULT_MODE;
  let converter = CONVERTERS.get(key);
  if (!converter) {
    converter = key === "t" ? genericTraditionalConverter() : regionalTraditionalConverter(key);
    CONVERTERS.set(key, converter);
  }
  return converter;
}

let segmenter;

// Some runtimes advertise zh but split every Han character. Probe once.
function wordBoundaries(text) {
  if (segmenter === undefined) {
    try {
      const zh = new Intl.Segmenter("zh", { granularity: "word" });
      segmenter = zh.segment("中国").containing(0).segment === "中国" ? zh : null;
    } catch {
      segmenter = null;
    }
  }
  if (segmenter) {
    const words = segmenter.segment(text);
    return i => i === text.length || words.containing(i)?.index === i;
  }
  return null;
}

let competingPairs;

// A modifier may be a separate word before the verb/adverb it modifies.
// Don't accept every singleton: 王|后来 can also be 王后|来了.
const POSSIBLE_MODIFIER = /^(?:[那这别多]只|[白才]干|乱发)$/u;

// Keep regional vocabulary and punctuation intact by changing just the
// shared glyph, and only if the original reading matches the losing phrase.
function resolveOverlaps(text, output, convert) {
  if (text.length !== output.length || text.length < 3 || !/\p{Script=Han}/u.test(text)) return output;
  if (!competingPairs) {
    competingPairs = new Map();
    for (const dict of OpenCC.Locale.configs.s2t.conversionChain[0]) {
      for (const entry of typeof dict === "string" ? dict.split("|") : dict) {
        const [key, value] = typeof entry === "string" ? entry.split(" ") : entry;
        if (key.length === 2 && value?.length === 2 && !competingPairs.has(key)) {
          competingPairs.set(key, value);
        }
      }
    }
  }
  let boundary;
  let result = "";
  let start = 0;
  for (let i = 1; i < text.length - 1; i++) {
    const left = text.slice(i - 1, i + 1);
    const first = competingPairs.get(left);
    if (!first) continue;
    const right = text.slice(i, i + 2);
    const second = competingPairs.get(right);
    if (!second || first[1] === second[0]) continue;
    // A classifier can precede a relative clause, e.g. 那隻能飛的鳥.
    if (output[i] === "隻" && /^\p{Script=Han}{1,8}的/u.test(text.slice(i + 1, i + 10))) continue;
    boundary ??= wordBoundaries(text);
    if (!boundary) return output;

    // Require an exact two-character word on one side. The other match
    // must cross a word boundary. In particular, 下面|条件 and 反复|制造
    // can be swallowed by the longer entries 下面条 and 反复制.
    const preferRight = boundary(i);
    if (preferRight) {
      if (boundary(i + 1) || !boundary(i + 2)) continue;
      if (boundary(i - 1) && !POSSIBLE_MODIFIER.test(left)) continue;
      if (left === "乱发" && /[头的]/u.test(text[i - 2])) continue;
    } else {
      if (!boundary(i - 1) || !boundary(i + 1) || boundary(i + 2)) continue;
      // ICU can group a modifier with the next character (才干|透了).
      // Keep OpenCC's reading when it has already resolved such a phrase.
      if (POSSIBLE_MODIFIER.test(left)) continue;
    }

    // Check both regional readings before splicing. Neither neighbour
    // may change, even if a regional dictionary rewrites a whole phrase.
    const a = convert(left);
    const b = convert(right);
    if (a.length !== 2 || b.length !== 2 || a[0] !== output[i - 1] || b[1] !== output[i + 1]) continue;
    const replacement = preferRight ? b[0] : a[1];
    if (replacement === output[i] || output[i] !== (preferRight ? a[1] : b[0])) continue;
    result += output.slice(start, i) + replacement;
    start = i + 1;
  }
  return start ? result + output.slice(start) : output;
}

export function convertText(text, mode = DEFAULT_MODE, contextualConversion = true) {
  const input = String(text ?? "");
  const converter = getConverter(mode);
  try {
    if (!contextualConversion) return converter(input);
    // Taiwan vocabulary can change length. Keep offsets local so a single
    // expanded term doesn't disqualify every other paragraph in the chapter.
    if (mode === "twp" && input.includes("\n")) {
      return input.split("\n").map(line => convertText(line, mode, true)).join("\n");
    }
    // 家什 → 傢什 changes 家 outside the overlap. Separate 什么 first.
    const output = input.includes("家什")
      ? input.split(/(?<=家)(?=什[么麼麽])/u).map(part => converter(part)).join("")
      : converter(input);
    try {
      return resolveOverlaps(input, output, converter);
    } catch {
      // A runtime may pass the probe but fail to segment a real chapter.
      return output;
    }
  } catch {
    // Fallback codepoint-by-codepoint so any unconvertible character stays as-is
    let out = "";
    for (const ch of input) {
      try {
        out += converter(ch);
      } catch {
        out += ch;
      }
    }
    return out;
  }
}

function sanitizeOsName(name) {
  return name
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
}

export function convertPathSegment(name, mode = DEFAULT_MODE, contextualConversion = true) {
  const converted = sanitizeOsName(convertText(name, mode, contextualConversion));
  if (converted) return converted;
  return sanitizeOsName(String(name ?? ""));
}

export function downloadName(filename, { mode, contextualConversion, convertFilenames = false } = {}) {
  const base = filename.replace(/\.(txt|epub)$/i, "");
  const converted = convertFilenames ? convertPathSegment(base, mode, contextualConversion) : sanitizeOsName(base);
  return `${converted || "book"}.epub`;
}
