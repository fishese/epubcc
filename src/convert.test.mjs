import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { scanBatchAds, stripAds } from "./ads.js";
import { CHAPTER_SEPARATOR, splitChapters } from "./chapters.js";
import { parseAdSelection, runCli } from "./cli.js";
import { convertText, DEFAULT_MODE, downloadName } from "./convert.js";
import { epubToEpub, inspectEpubMeta, txtToEpub, txtToEpubWithInfo } from "./epub.js";
import { horizontalPunct, verticalParts, verticalPunct } from "./punct.js";
import { decodeText, decodeTextWithInfo } from "./text-decode.js";

test("four conversion modes handle phrasing, 吃/喫, and regional glyphs", () => {
  assert.equal(DEFAULT_MODE, "hk");
  assert.equal(convertText("吃饭鼠标里面看着", "hk"), "吃飯鼠標裏面看着");
  assert.equal(convertText("吃饭鼠标里面看着", "tw"), "吃飯鼠標裡面看著");
  assert.equal(convertText("吃饭鼠标里面看着", "twp"), "吃飯滑鼠裡面看著");
  assert.equal(convertText("吃饭鼠标里面看着", "t"), "喫飯鼠標裏面看着");

  assert.equal(convertText("后来王后说后来", "t"), "後來王后說後來");
  assert.equal(convertText("后来王后说后来", "twp"), "後來王后說後來");
  assert.equal(downloadName("后来王后.txt", "hk"), "後來王后.epub");
  assert.equal(downloadName("Notes.epub", "hk"), "Notes.epub");
  // Unusual / non-Chinese / rare CJK / emoji characters stay intact; OS-illegal chars & trailing dots are sanitized
  assert.equal(downloadName("《全职高手》✨𠀀★日本語... .txt", "hk"), "《全職高手》✨𠀀★日本語.epub");
  assert.equal(downloadName("a\u0000b\u001fc.txt", "hk"), "a b c.epub");
});

test("unicode and Chinese encodings decode reliably including BOM-less edge cases", () => {
  // UTF-16LE with BOM
  const utf16Bom = new Uint8Array(Buffer.from("\uFEFF后来王后", "utf16le"));
  assert.equal(decodeText(utf16Bom), "后来王后");

  // UTF-8 with BOM
  assert.equal(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, 0xe5, 0x90, 0x8e, 0xe6, 0x9d, 0xa5])), "后来");

  // UTF-16BE with BOM
  assert.equal(decodeText(Uint8Array.from([0xfe, 0xff, 0x54, 0x0e, 0x67, 0x65])), "后来");

  // UTF-16LE without BOM (including all-bytes < 0x80 and pure ASCII!)
  assert.equal(decodeText(Uint8Array.from([0x0e, 0x54, 0x65, 0x67, 0x8b, 0x73])), "后来王");
  assert.equal(decodeText(Uint8Array.from([0x0e, 0x54, 0x65, 0x67])), "后来");
  assert.equal(decodeText(new Uint8Array(Buffer.from("Chapter 1", "utf16le"))), "Chapter 1");

  // UTF-32LE with BOM + corrupt high byte safety
  assert.equal(
    decodeText(Uint8Array.from([0xff, 0xfe, 0x00, 0x00, 0x0e, 0x54, 0x00, 0x00, 0x65, 0x67, 0x00, 0x00])),
    "后来",
  );
  assert.equal(
    decodeText(Uint8Array.from([0xff, 0xfe, 0x00, 0x00, 0x0e, 0x54, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff])),
    "后",
  );

  // UTF-32LE without BOM
  const utf32NoBom = Uint8Array.from([0x0e, 0x54, 0x00, 0x00, 0x65, 0x67, 0x00, 0x00, 0x8b, 0x73, 0x00, 0x00]);
  assert.deepEqual(decodeTextWithInfo(utf32NoBom), { text: "后来王", encoding: "UTF-32LE" });

  // GB18030 & Big5 (including high-range Big5 bytes that used to tie with GB18030)
  assert.equal(decodeText(Uint8Array.from([0xba, 0xf3, 0xc0, 0xb4, 0xcd, 0xf5, 0xba, 0xf3])), "后来王后");
  assert.equal(decodeText(Uint8Array.from([0xab, 0xe1, 0xa8, 0xd3, 0xa4, 0xfd, 0xa6, 0x5a])), "後來王后");
  const big5High = Uint8Array.from([
    0xbb, 0xa1, 0xb9, 0xd0, 0xc5, 0x76, 0xc4, 0xa9, 0xc3, 0xe4,
    0xbb, 0xb7, 0xb3, 0xb8, 0xb8, 0xf4, 0xb3, 0xb9, 0xb8, 0x60,
  ]);
  assert.equal(decodeText(big5High), "說塵權藺邊遠雩路章節");
});

test("txt chapters handle ellipsis, headings, 萬, spaces, special headings, and avoid false splits", () => {
  const title = "第一章 开始";
  const text = `前言\n\n${CHAPTER_SEPARATOR}\n${title}\n正文后来`;
  const chapters = splitChapters(text, "书");
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].title, "前言");
  assert.equal(chapters[1].title, title);

  const headings = splitChapters(
    "楔子\n开篇\n\n第 1 回 出发\n第二节课下课铃响的时候——\n\n第一萬章 終局\n完\n\n番外一 日常\n甜",
    "书",
    "heading",
  );
  assert.deepEqual(
    headings.map((c) => c.title),
    ["楔子", "第 1 回 出发", "第一萬章 終局", "番外一 日常"],
  );
  assert.match(headings[1].body, /第二节课下课铃响的时候/);
});

test("chapter lists with no text between entries stay out of the chapter sequence", () => {
  const listed = ["第一章 启程", "第二章 山路", "第三章 客栈"].join("\n\n");
  const text = `${listed}\n\n第一章 启程\n走了\n\n第二章 山路\n停`;
  for (const mode of ["auto", "heading"]) {
    const chapters = splitChapters(text, "书", mode);
    assert.deepEqual(
      chapters.map((chapter) => chapter.title),
      ["书", "第一章 启程", "第二章 山路"],
      mode,
    );
  }
});

test("punctuation preserves English contractions and vertical upright tokens", () => {
  assert.equal(horizontalPunct("他说：“后来”"), "他说：「后来」");
  assert.equal(horizontalPunct("I don't think it's 'bad'."), "I don't think it's 『bad』.");
  assert.equal(horizontalPunct("It’s fine, don’t worry, ‘ok’"), "It’s fine, don’t worry, 『ok』");
  assert.equal(verticalPunct("他说：“后来”。"), "他说︓﹁后来﹂︒");

  assert.deepEqual(verticalParts("在Ａ市读Hello"), [
    { text: "在" },
    { text: "Ａ", upright: true },
    { text: "市读" },
    { text: "Hello" },
  ]);
  assert.deepEqual(verticalParts("3天12月365日2008年"), [
    { text: "3", upright: true },
    { text: "天" },
    { text: "12", upright: true },
    { text: "月" },
    { text: "365", upright: true },
    { text: "日" },
    { text: "2008" },
    { text: "年" },
  ]);
});

test("txtToEpub handles single-newline paragraphs, illegal XML chars, author metadata, and OPF marker", async () => {
  const text = "书名：《测试》\n作者：蝴蝶蓝\n\n第一章 启程\n　　第一段\f有换页符\x1a\n　　第二段来了";
  const result = await txtToEpubWithInfo("《测试》.txt", Buffer.from(text), {
    mode: "hk",
    punct: "horizontal",
    chapters: "heading",
  });
  assert.equal(result.author, "蝴蝶藍");
  assert.equal(result.chapters, 2);

  const meta = await inspectEpubMeta(result.bytes);
  assert.equal(meta.valid, true);
  assert.equal(meta.markedByEpubcc, true);
  assert.equal(meta.mode, "hk");

  const zip = await JSZip.loadAsync(result.bytes);
  const c2 = await zip.file("OEBPS/c2.xhtml").async("string");
  assert.match(c2, /<p>第一段有換頁符<\/p>\n<p>第二段來了<\/p>/);
  assert.equal(c2.includes("\f"), false);
  assert.equal(c2.includes("\x1a"), false);

  const opf = await zip.file("OEBPS/content.opf").async("string");
  assert.match(opf, /<dc:creator>蝴蝶藍<\/dc:creator>/);
});

test("epubToEpub preserves uncompressed mimetype, converts toc.ncx & nav.xhtml, handles opf prefix & ../ paths", async () => {
  const srcZip = new JSZip();
  srcZip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  srcZip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/meta/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  srcZip.file(
    "OEBPS/meta/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="2.0">
  <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>后来</dc:title>
    <dc:language>zh-CN</dc:language>
  </opf:metadata>
  <opf:manifest>
    <opf:item id="ncx" href="../toc.ncx" media-type="application/x-dtbncx+xml"/>
    <opf:item id="nav" href="../nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <opf:item id="c1" href="../Text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </opf:manifest>
  <opf:spine toc="ncx">
    <opf:itemref idref="c1"/>
    <opf:itemref idref="c1"/>
  </opf:spine>
</opf:package>`,
  );
  srcZip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <docTitle><text>后来</text></docTitle>
  <navMap><navPoint id="n1" playOrder="1"><navLabel><text>第一章 启程</text></navLabel><content src="Text/ch1.xhtml"/></navPoint></navMap>
</ncx>`,
  );
  srcZip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="Text/ch1.xhtml">第一章 启程</a></li></ol></nav></body></html>`,
  );
  srcZip.file(
    "OEBPS/Text/ch1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 启程</title></head><body><p>后来吃饭了。</p></body></html>`,
  );

  const srcBytes = await srcZip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const outBytes = await epubToEpub(srcBytes, { mode: "hk", punct: "vertical" });

  // Verify mimetype is stored uncompressed (ZIP compression method 0 at offset 8)
  assert.equal(outBytes[8] | (outBytes[9] << 8), 0);

  const meta = await inspectEpubMeta(outBytes);
  assert.equal(meta.markedByEpubcc, true);
  assert.equal(meta.language, "zh-Hant");

  const outZip = await JSZip.loadAsync(outBytes);
  const ncx = await outZip.file("OEBPS/toc.ncx").async("string");
  assert.match(ncx, /第一章 啓程|第一章 啟程/);
  const nav = await outZip.file("OEBPS/nav.xhtml").async("string");
  assert.match(nav, /第一章 啓程|第一章 啟程/);
  const ch1 = await outZip.file("OEBPS/Text/ch1.xhtml").async("string");
  assert.match(ch1, /後來吃飯了/);
  // Duplicate itemref must not inject <style> twice
  assert.equal((ch1.match(/<style/g) || []).length, 1);
});

test("ad scanner detects single-file inline watermarks and cross-batch boilerplate", () => {
  const fileA = [
    "◇本文由精校书网收集整理制作◇",
    "第一章 开始",
    "叶秋笑了笑站名 www.site.com抬手点烟。",
    "苏沐橙点点头站名 www.site.com说道：“走吧。”",
    "【笔趣阁 www.biquge.cc】正文继续。",
    "【笔趣阁 www.biquge.cc】下一段。",
    "他随手搜了一下 www.once-only.com 就关掉了。",
  ].join("\n");
  const fileB = [
    "◇本文由精校书网收集整理制作◇",
    "第一章 重逢",
    "大家一起吃饭，什么广告也没有。",
  ].join("\n");

  const candidates = scanBatchAds([
    { name: "a.txt", text: fileA },
    { name: "b.txt", text: fileB },
  ]);
  const texts = candidates.map((c) => c.text);
  assert.ok(texts.includes("◇本文由精校书网收集整理制作◇"), `expected header boilerplate in ${JSON.stringify(texts)}`);
  assert.ok(texts.includes("站名 www.site.com"), `expected inline watermark in ${JSON.stringify(texts)}`);
  assert.ok(texts.includes("【笔趣阁 www.biquge.cc】"), `expected bracketed ad in ${JSON.stringify(texts)}`);
  // One-off mentions (totalCount === 1 && fileCount === 1) must NOT be flagged
  assert.equal(texts.some((t) => t.includes("once-only.com")), false);

  const stripped = stripAds(fileA, ["◇本文由精校书网收集整理制作◇", "站名 www.site.com"]);
  assert.equal(stripped.includes("精校书网"), false);
  assert.equal(stripped.includes("站名 www.site.com"), false);
  assert.match(stripped, /叶秋笑了笑抬手点烟。/);
});

test("parseAdSelection allows combining h with individual numbers, ranges, and exclusions", () => {
  const candidates = [
    { text: "high1", confidence: "high" },
    { text: "high2", confidence: "high" },
    { text: "low1", confidence: "review" },
    { text: "low2", confidence: "review" },
    { text: "low3", confidence: "review" },
  ];
  assert.deepEqual(parseAdSelection("h, 3", candidates), ["high1", "high2", "low1"]);
  assert.deepEqual(parseAdSelection("H 4-5", candidates), ["high1", "high2", "low2", "low3"]);
  assert.deepEqual(parseAdSelection("h, -2, 3", candidates), ["high1", "low1"]);
});

test("CLI converts recursively with Chinese paths, renames subfolders, safely deletes sources, and skips marked EPUBs", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-cli-"));
  try {
    const subDir = path.join(tmpRoot, "玄幻小说", "第一卷");
    await fs.mkdir(subDir, { recursive: true });

    await fs.writeFile(path.join(subDir, "后来.txt"), "第一章 启程\n吃饭了。", "utf8");
    const existingEpub = await txtToEpub("Notes.txt", Buffer.from("第一章 开始\n测试"), {
      mode: "hk",
      punct: "none",
    });
    // Strip epubcc marker to simulate a third-party unmarked EPUB with an ASCII filename
    const z = await JSZip.loadAsync(existingEpub);
    const opf = (await z.file("OEBPS/content.opf").async("string"))
      .replace(/<meta property="epubcc:[^"]*"[^>]*>[^<]*<\/meta>/g, "");
    z.file("OEBPS/content.opf", opf);
    await fs.writeFile(
      path.join(tmpRoot, "Notes.epub"),
      await z.generateAsync({ type: "uint8array" }),
    );

    const logs = [];
    const silentIo = {
      log: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      prompt: async () => "a",
    };

    // 1. Prompting on unmarked EPUB with "a" aborts without modifying anything
    const aborted = await runCli([tmpRoot, "--delete-source"], silentIo);
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.converted, 0);

    // 2. Confirming "c" converts TXT & EPUB, deletes TXT source, preserves in-place Notes.epub, renames subfolder
    const run1 = await runCli([tmpRoot, "--delete-source", "--mode", "tw"], {
      ...silentIo,
      prompt: async () => "c",
    });
    assert.equal(run1.exitCode, 0);
    assert.equal(run1.converted, 2);
    assert.equal(run1.renamedDirs, 1);

    const renamedBook = path.join(tmpRoot, "玄幻小說", "第一卷", "後來.epub");
    const statBook = await fs.stat(renamedBook);
    assert.ok(statBook.size > 0);
    // Original TXT should be deleted
    await assert.rejects(() => fs.stat(path.join(tmpRoot, "玄幻小說", "第一卷", "后来.txt")));
    // In-place Notes.epub must NOT have been deleted!
    const statNotes = await fs.stat(path.join(tmpRoot, "Notes.epub"));
    assert.ok(statNotes.size > 0);

    // 3. Re-running on the same folder skips all epubcc-marked EPUBs automatically without prompting
    let prompted = false;
    const run2 = await runCli([tmpRoot, "--delete-source", "--mode", "tw"], {
      ...silentIo,
      prompt: async () => {
        prompted = true;
        return "a";
      },
    });
    assert.equal(prompted, false);
    assert.equal(run2.converted, 0);
    assert.equal(run2.skipped, 2);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("CLI saves confirmed ad phrases to JSON library, reports scan progress, and reuses saved phrases", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-adslib-"));
  const libPath = path.join(tmpRoot, "ads-library.json");
  try {
    await fs.writeFile(
      path.join(tmpRoot, "book1.txt"),
      "第一章 开始\n正文站名 www.site.com继续。\n另一段站名 www.site.com结束。",
      "utf8",
    );
    const progressMsgs = [];
    const run1 = await runCli([tmpRoot, "--scan-ads", "--ads-library", libPath], {
      log: () => {},
      warn: () => {},
      progress: (m) => progressMsgs.push(m),
      prompt: async () => "h",
    });
    assert.equal(run1.exitCode, 0);
    assert.ok(progressMsgs.some((m) => m.includes("掃描廣告 [1/1]")));

    // Verify confirmed phrase was persisted to ads-library.json
    const savedJson = JSON.parse(await fs.readFile(libPath, "utf8"));
    assert.ok(savedJson.phrases.includes("站名 www.site.com"));

    // Verify a second book automatically strips the saved library phrase without --scan-ads
    await fs.writeFile(
      path.join(tmpRoot, "book2.txt"),
      "第一章 续集\n新章节站名 www.site.com正文。",
      "utf8",
    );
    const run2 = await runCli([path.join(tmpRoot, "book2.txt"), "--ads-library", libPath], {
      log: () => {},
      warn: () => {},
    });
    assert.equal(run2.exitCode, 0);
    const epubBytes = await fs.readFile(path.join(tmpRoot, "book2.epub"));
    const zip = await JSZip.loadAsync(epubBytes);
    const c1 = await zip.file("OEBPS/c1.xhtml").async("string");
    assert.equal(c1.includes("www.site.com"), false);
    assert.match(c1, /新章節正文/);

    // Verify --batch-size splits work into smaller batches cleanly
    for (let i = 3; i <= 5; i++) {
      await fs.writeFile(path.join(tmpRoot, `book${i}.txt`), `第一章 测试${i}\n内容`, "utf8");
    }
    const batchLogs = [];
    const run3 = await runCli(
      [tmpRoot, "--batch-size", "2", "--ads-library", libPath],
      { log: (m) => batchLogs.push(m), warn: () => {} },
    );
    assert.equal(run3.exitCode, 0);
    assert.equal(run3.converted, 5);
    assert.ok(batchLogs.some((m) => m.includes("第 1/3 批")));
    assert.ok(batchLogs.some((m) => m.includes("第 3/3 批")));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
