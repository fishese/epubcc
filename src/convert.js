import * as OpenCC from "opencc-js/cn2t";

export const DEFAULT_MODE = "hk";

export const MODES = [
  { value: "hk", label: "香港繁體（保留用詞）" },
  { value: "tw", label: "台灣正體（保留用詞）" },
  { value: "twp", label: "台灣繁體（轉換用詞）" },
  { value: "t", label: "繁體（保留用詞，傳統字形如喫）" },
];

const VALID_MODES = new Set(MODES.map((m) => m.value));
const CONVERTERS = new Map();

function getConverter(mode) {
  const key = VALID_MODES.has(mode) ? mode : DEFAULT_MODE;
  let converter = CONVERTERS.get(key);
  if (!converter) {
    converter = OpenCC.Converter({ from: "cn", to: key });
    CONVERTERS.set(key, converter);
  }
  return converter;
}

export function convertText(text, mode = DEFAULT_MODE) {
  const input = String(text ?? "");
  const converter = getConverter(mode);
  try {
    return converter(input);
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

export function convertPathSegment(name, mode = DEFAULT_MODE) {
  const converted = sanitizeOsName(convertText(name, mode));
  if (converted) return converted;
  return sanitizeOsName(String(name ?? ""));
}

export function downloadName(filename, mode = DEFAULT_MODE) {
  const base = filename.replace(/\.(txt|epub)$/i, "");
  const converted = convertPathSegment(base, mode);
  return `${converted || "book"}.epub`;
}
