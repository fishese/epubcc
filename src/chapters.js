// Same chapter mark the novel exporter writes between TXT chapters:
// thirty HORIZONTAL ELLIPSIS characters (U+2026), then the title on the next line.
export const CHAPTER_SEPARATOR = "\u2026".repeat(30);

const NUMBER = "[0-9０-９零〇一二三四五六七八九十百千万萬兩两壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]+";
const OPEN_BRACKET = "(?:【|（|\\()?";
const CLOSE_BRACKET = "(?:】|）|\\))?";

// Primary units (章/回/卷) rarely start prose sentences directly, so allow optional title without space.
// Secondary units (节/節/部/集/篇/话/話/幕) require end-of-line, closing bracket, or a separator
// so sentences like "第二节课下课铃响的时候——" or "第一部电影拍完的时候" don't split chapters.
const PRIMARY_HEADING = new RegExp(
  `^${OPEN_BRACKET}第\\s*${NUMBER}\\s*[章回卷](?:[\\s:：、\\-—–·.．][^。！？\\n]{0,30}|[^。！？，、；“”\\n]{0,20})?${CLOSE_BRACKET}$`,
);
const SECONDARY_HEADING = new RegExp(
  `^${OPEN_BRACKET}第\\s*${NUMBER}\\s*[节節部集篇话話幕](?:$|[】）)]|[\\s:：、\\-—–·.．][^。！？\\n]{0,30}${CLOSE_BRACKET}$)`,
);
const SPECIAL_HEADING = new RegExp(
  `^${OPEN_BRACKET}(?:楔子|序章|序幕|序言|引子|尾声|尾聲|终章|終章|后记|後記|番外(?:[\\s:：、\\-—–·0-9０-９一二三四五六七八九十百千万萬兩两][^。！？\\n]{0,24})?)${CLOSE_BRACKET}$`,
);

export function splitChapters(text, fallbackTitle, mode = "auto") {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const marker = new RegExp(`^${CHAPTER_SEPARATOR}[ \\t]*\\n([^\\n]+)\\n`, "gm");
  const names = [];
  const bodies = [];
  let bodyStart = -1;
  let chapter = null;
  let match;
  while ((match = marker.exec(normalized))) {
    if (chapter == null) {
      const preface = normalized.slice(0, match.index).trim();
      if (preface) {
        names.push("前言");
        bodies.push(preface);
      }
    } else {
      names.push(chapter);
      bodies.push(normalized.slice(bodyStart, match.index).trim());
    }
    chapter = match[1].trim();
    bodyStart = match.index + match[0].length;
  }
  if (chapter == null) {
    if (mode === "ellipsis") return [{ title: fallbackTitle || "正文", body: normalized.trim() }];
    return splitHeadings(normalized, fallbackTitle);
  }
  if (mode === "heading") return splitHeadings(normalized, fallbackTitle);
  names.push(chapter);
  bodies.push(normalized.slice(bodyStart).trim());
  return keepChaptersWithText(names.map((title, i) => ({ title, body: bodies[i] })));
}

// A separator entry with no body is a contents-list line. Keep the line in the
// previous section. A chapter with even one line of text stays, however short.
function keepChaptersWithText(chapters) {
  const kept = [];
  for (const chapter of chapters) {
    if (chapter.body.trim()) {
      kept.push(chapter);
      continue;
    }
    if (!kept.length) kept.push({ title: "前言", body: chapter.title });
    else kept[kept.length - 1].body = `${kept[kept.length - 1].body}\n${chapter.title}`.trim();
  }
  return kept;
}

export function isHeading(line) {
  if (line.length === 0 || line.length > 40) return false;
  return PRIMARY_HEADING.test(line) || SECONDARY_HEADING.test(line) || SPECIAL_HEADING.test(line);
}

function hasTextBeforeNextHeading(lines, index) {
  for (let i = index + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    return !isHeading(trimmed);
  }
  return false;
}

function splitHeadings(text, fallbackTitle) {
  const lines = text.split("\n");
  const chapters = [];
  let title = null;
  let buf = [];
  const flush = () => {
    const body = buf.join("\n").trim();
    if (title == null && !body) return;
    chapters.push({ title: title || fallbackTitle || "正文", body });
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    // Chapter after chapter, with nothing between them, is a list. A heading
    // that has any text before the next heading is a real chapter.
    const heading = isHeading(trimmed);
    if (heading && !hasTextBeforeNextHeading(lines, i)) {
      buf.push(lines[i]);
      continue;
    }
    if (heading) {
      flush();
      title = trimmed;
      continue;
    }
    buf.push(lines[i]);
  }
  flush();
  if (chapters.length === 0) chapters.push({ title: fallbackTitle || "正文", body: text.trim() });
  return chapters;
}
