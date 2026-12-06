const URL = /https?:\/\/[^\s<>"']+/g;
const SENTINEL_START = "\uE000";
const SENTINEL_END = "\uE001";
const SENTINEL_RE = /\uE000(\d+)\uE001/g;

function protect(text, fn) {
  const saved = [];
  const masked = text.replace(URL, (url) => {
    saved.push(url);
    return `${SENTINEL_START}${saved.length - 1}${SENTINEL_END}`;
  });
  const result = fn(masked);
  if (typeof result === "string") {
    return result.replace(SENTINEL_RE, (_, i) => saved[Number(i)]);
  }
  return result.map((part) => ({
    ...part,
    text: part.text.replace(SENTINEL_RE, (_, i) => saved[Number(i)]),
  }));
}

function pairedDoubleQuotes(text) {
  return text.replace(/"([^"\r\n]+)"/g, "「$1」");
}

function pairedSingleQuotes(text) {
  // Avoid converting ASCII apostrophes inside English contractions (e.g., don't, it's).
  return text.replace(/(?<![A-Za-z])'([^'\r\n]+)'(?![A-Za-z])/g, (match, inner) => {
    if (/^[A-Za-z]/.test(inner) && /[A-Za-z]$/.test(inner) && inner.includes(" ")) {
      // Still allow quoted English phrases like 'hello world'
      return `『${inner}』`;
    }
    return `『${inner}』`;
  });
}

/** Taiwan quotes: outer 「」, inner 『』. ASCII pairs on one line follow the same order. */
export function horizontalPunct(text) {
  return protect(text, (value) => {
    let out = value.replaceAll("“", "「").replaceAll("”", "」");
    // Preserve curly apostrophes between Latin letters (e.g., don’t, it’s).
    out = out.replaceAll("‘", "『");
    out = out.replace(/(?<![A-Za-z])’|’(?![A-Za-z])/g, "』");
    out = pairedDoubleQuotes(out);
    out = pairedSingleQuotes(out);
    return out;
  });
}

/**
 * Vertical forms sit in the center of the em box (CLReq Taiwan / vertical
 * presentation forms). Quotes use the vertical forms of 「」 and 『』.
 */
export function verticalPunct(text) {
  return protect(horizontalPunct(text), (value) => {
    return value
      .replaceAll("「", "﹁")
      .replaceAll("」", "﹂")
      .replaceAll("『", "﹃")
      .replaceAll("』", "﹄")
      .replaceAll("——", "︱︱")
      .replaceAll("—", "︱")
      .replaceAll("……", "︙")
      .replaceAll("…", "︙")
      .replaceAll("，", "︐")
      .replaceAll("。", "︒")
      .replaceAll("、", "︑")
      .replaceAll("！", "︕")
      .replaceAll("？", "︖")
      .replaceAll("：", "︓")
      .replaceAll("；", "︔");
  });
}

const DIGIT = "[0-9\\uFF10-\\uFF19]";
const GROUPED_NUMBER = `${DIGIT}{1,3}(?:[,，\\uFE10]${DIGIT}{1,3})+`;
const LATIN = "[A-Za-z\\uFF21-\\uFF3A\\uFF41-\\uFF5A]";
const TOKEN = new RegExp(`${GROUPED_NUMBER}|${DIGIT}+|${LATIN}+(?:['’\\-]${LATIN}+)*`, "g");

function letterCount(word) {
  return [...word.replace(/['’\-]/g, "")].length;
}

function digitCount(token) {
  return [...token.replace(/[^0-9\uFF10-\uFF19]/g, "")].length;
}

function staysUpright(token) {
  if (/[A-Za-z\uFF21-\uFF3A\uFF41-\uFF5A]/.test(token)) return letterCount(token) === 1;
  if (/[,，\uFE10]/.test(token)) return false;
  const digits = digitCount(token);
  return digits >= 1 && digits <= 3;
}

/** One Latin letter, or a number of 1–3 digits, stays upright. Longer words and numbers go sideways. */
export function verticalParts(text) {
  return protect(text, (value) => {
    const parts = [];
    let last = 0;
    for (const match of value.matchAll(TOKEN)) {
      if (match.index > last) parts.push({ text: value.slice(last, match.index) });
      const token = match[0];
      parts.push(staysUpright(token) ? { text: token, upright: true } : { text: token });
      last = match.index + token.length;
    }
    if (last < value.length) parts.push({ text: value.slice(last) });
    return parts;
  });
}

export const VERTICAL_CSS = `html,body{writing-mode:vertical-rl;-webkit-writing-mode:vertical-rl;-epub-writing-mode:vertical-rl;text-orientation:mixed;font-feature-settings:"vert" 1,"vrt2" 1}.lat1{text-orientation:upright;-webkit-text-orientation:upright}p{margin:0 1em;text-indent:2em}h1{font-weight:normal;text-align:start}`;

export const HORIZONTAL_CSS = `body{line-height:1.75}p{margin:0.4em 0;text-indent:2em}h1{font-weight:normal;margin:1em 0 1.2em}`;
