const CJK_MIN = 0x4e00;
const CJK_MAX = 0x9fff;
const SAMPLE_LIMIT = 65536;

// High-frequency Simplified & Traditional Chinese characters used to break
// GB18030 vs. Big5 ties accurately on short or high-byte-range samples.
const COMMON_HAN = new Set(
  "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从" +
    "這為來個們說國時於會後對著裏過發無麼經當與學進種將還見沒從點頭話樣長實邊遠章節問開動現氣聲笑眼手走看想知聽覺",
);

export function decodeText(bytes) {
  return decodeTextWithInfo(bytes).text;
}

export function decodeTextWithInfo(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xfe && data[2] === 0x00 && data[3] === 0x00) {
    return { text: decodeUtf32(data, true, 4), encoding: "UTF-32LE" };
  }
  if (data.length >= 4 && data[0] === 0x00 && data[1] === 0x00 && data[2] === 0xfe && data[3] === 0xff) {
    return { text: decodeUtf32(data, false, 4), encoding: "UTF-32BE" };
  }
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(data), encoding: "UTF-16LE" };
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(data), encoding: "UTF-16BE" };
  }
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(data), encoding: "UTF-8" };
  }

  // Detect BOM-less UTF-32 before UTF-8 (UTF-32 contains 0x00 bytes which are
  // technically valid ASCII in UTF-8).
  const utf32 = utf32WithoutBom(data);
  if (utf32) return utf32;

  // Detect BOM-less UTF-16 if NUL bytes are present (e.g., ASCII UTF-16).
  if (hasNulByte(data)) {
    const utf16 = utf16WithoutBom(data);
    if (utf16) return utf16;
  }

  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(data);
    // If valid UTF-8 contains suspicious C0 control characters (e.g., BOM-less
    // UTF-16 CJK where all bytes happen to be < 0x80), prefer UTF-16 if it scores cleanly.
    if (hasSuspiciousControlChar(utf8)) {
      const utf16 = utf16WithoutBom(data);
      if (utf16) return utf16;
    }
    return { text: utf8, encoding: "UTF-8" };
  } catch {
    const utf16 = utf16WithoutBom(data);
    if (utf16) return utf16;
    return decodeChineseLegacy(data);
  }
}

function hasNulByte(data) {
  const limit = Math.min(data.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (data[i] === 0x00) return true;
  }
  return false;
}

function hasSuspiciousControlChar(text) {
  const limit = Math.min(text.length, 4096);
  for (let i = 0; i < limit; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) {
      return true;
    }
  }
  return false;
}

function isReasonableTextCode(code) {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0x2000 && code <= 0x206f) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= CJK_MIN && code <= CJK_MAX) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function decodeUtf32(data, littleEndian, startOffset = 0) {
  const chars = [];
  for (let i = startOffset; i + 3 < data.length; i += 4) {
    const code = (
      littleEndian
        ? data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)
        : (data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]
    ) >>> 0;
    if (code === 0xfeff || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) continue;
    chars.push(String.fromCodePoint(code));
  }
  return chars.join("");
}

function utf32WithoutBom(data) {
  if (data.length < 4 || data.length % 4 !== 0) return null;
  const sampleLen = Math.min(data.length, 4096) & ~3;
  if (sampleLen < 4) return null;
  const quads = sampleLen / 4;
  let leGood = 0;
  let beGood = 0;
  for (let i = 0; i < sampleLen; i += 4) {
    const leCode = (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)) >>> 0;
    const beCode = ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0;
    if (isReasonableTextCode(leCode)) leGood++;
    if (isReasonableTextCode(beCode)) beGood++;
  }
  const le = leGood / quads;
  const be = beGood / quads;
  if (Math.max(le, be) < 0.85 || Math.abs(le - be) < 0.3) return null;
  const littleEndian = le > be;
  return {
    text: decodeUtf32(data, littleEndian, 0),
    encoding: littleEndian ? "UTF-32LE" : "UTF-32BE",
  };
}

function utf16WithoutBom(data) {
  if (data.length < 4 || data.length % 2 !== 0) return null;
  const sampleLen = Math.min(data.length, 8192) & ~1;
  const le = pairRatio(data, sampleLen, true);
  const be = pairRatio(data, sampleLen, false);
  if (Math.max(le, be) < 0.8 || Math.abs(le - be) < 0.2) return null;
  const encoding = le > be ? "UTF-16LE" : "UTF-16BE";
  return {
    text: new TextDecoder(le > be ? "utf-16le" : "utf-16be").decode(data),
    encoding,
  };
}

function pairRatio(data, sampleLen, littleEndian) {
  let good = 0;
  const pairs = sampleLen / 2;
  for (let i = 0; i < sampleLen; i += 2) {
    const low = littleEndian ? data[i] : data[i + 1];
    const high = littleEndian ? data[i + 1] : data[i];
    const code = low | (high << 8);
    if (isReasonableTextCode(code)) good++;
  }
  return good / pairs;
}

function decodeChineseLegacy(data) {
  const sample = data.length > SAMPLE_LIMIT ? data.subarray(0, SAMPLE_LIMIT) : data;
  const gbSample = new TextDecoder("gb18030").decode(sample);
  const big5Sample = new TextDecoder("big5").decode(sample);
  const useBig5 = textScore(big5Sample) > textScore(gbSample);
  if (sample.length === data.length) {
    return useBig5
      ? { text: big5Sample, encoding: "Big5" }
      : { text: gbSample, encoding: "GB18030" };
  }
  return useBig5
    ? { text: new TextDecoder("big5").decode(data), encoding: "Big5" }
    : { text: new TextDecoder("gb18030").decode(data), encoding: "GB18030" };
}

function textScore(text) {
  let score = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      score -= 10;
    } else if (code >= 0xe000 && code <= 0xf8ff) {
      // Private Use Area characters are a strong sign of GB18030 misreading Big5.
      score -= 4;
    } else if (COMMON_HAN.has(char)) {
      score += 4;
    } else if (code >= CJK_MIN && code <= CJK_MAX) {
      score += 1;
    } else if (
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff01 && code <= 0xff5e) ||
      code === 0x201c ||
      code === 0x201d ||
      code === 0x2018 ||
      code === 0x2019 ||
      code === 0x2014 ||
      code === 0x2026
    ) {
      score += 2;
    }
  }
  return score;
}
