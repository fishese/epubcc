import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { convertBatch } from "../windows/convert.mjs";
import { isLibraryAdPhrase, scanBatchAds, selectSafeLibraryPhrases, stripAds, stripKnownAds } from "./ads.js";
import { CHAPTER_SEPARATOR, splitChapters } from "./chapters.js";
import { parseAdSelection, parseArgs, runCli } from "./cli.js";
import { convertText, DEFAULT_MODE, downloadName } from "./convert.js";
import { epubToEpub, inspectEpubMeta, txtToEpub, txtToEpubWithInfo } from "./epub.js";
import { horizontalPunct, verticalParts, verticalPunct } from "./punct.js";
import { decodeText, decodeTextWithInfo } from "./text-decode.js";

test("four conversion modes handle phrasing, 吃/喫, and regional glyphs", () => {
  assert.equal(DEFAULT_MODE, "hk");
  assert.equal(parseArgs([]).contextualConversion, true);
  assert.equal(parseArgs(["--no-contextual-conversion"]).contextualConversion, false);
  assert.equal(parseArgs(["--no-contextual-conversion", "--contextual-conversion"]).contextualConversion, true);
  assert.equal(parseArgs([]).convertFilenames, false);
  assert.equal(downloadName("叛乱发生.txt"), "叛乱发生.epub");
  assert.equal(downloadName("叛乱发生.epub"), "叛乱发生.epub");
  assert.equal(downloadName("叛乱发生.txt", { convertFilenames: true }), "叛亂發生.epub");
  assert.equal(downloadName("叛乱发生.txt", { convertFilenames: true, contextualConversion: false }), "叛亂髮生.epub");
  assert.equal(convertText("吃饭鼠标里面看着", "hk"), "吃飯鼠標裏面看着");
  assert.equal(convertText("吃饭鼠标里面看着", "tw"), "吃飯鼠標裡面看著");
  assert.equal(convertText("吃饭鼠标里面看着", "twp"), "吃飯滑鼠裡面看著");
  assert.equal(convertText("吃饭鼠标里面看着", "t"), "吃飯鼠標裏面看着");

  assert.equal(convertText("后来王后说后来", "t"), "後來王后說後來");
  assert.equal(convertText("后来王后说后来", "twp"), "後來王后說後來");
  assert.equal(downloadName("后来王后.txt", { convertFilenames: true }), "後來王后.epub");
  assert.equal(downloadName("Notes.epub", { convertFilenames: true }), "Notes.epub");
  // Unusual / non-Chinese / rare CJK / emoji characters stay intact; OS-illegal chars & trailing dots are sanitized
  assert.equal(downloadName("《全职高手》✨𠀀★日本語... .txt", { convertFilenames: true }), "《全職高手》✨𠀀★日本語.epub");
  assert.equal(downloadName("a\u0000b\u001fc.txt", { convertFilenames: true }), "a b c.epub");
});

const ALL_MODES = ["hk", "tw", "twp", "t"];

test("generic traditional uses common variants without losing phrase distinctions", () => {
  const cases = [
    ["吃饭吃亏好吃", "吃飯吃虧好吃"],
    ["为人民服务，因为众人认为", "為人民服務，因為眾人認為"],
    ["刚才有一个人才", "剛才有一個人才"],
    ["伪装的嘴唇，神秘的秘密", "偽裝的嘴唇，神秘的秘密"],
    ["审核皂白", "審核皂白"],
    ["吃茶小舖和纯吃茶", "喫茶小舖和純喫茶"],
    ["爲衆纔脣祕覈僞皁喫", "爲衆纔脣祕覈僞皁喫"],
    ["因为爲人民，刚才纔到", "因為爲人民，剛才纔到"],
    ["头发发展，干净干什么", "頭髮發展，乾淨幹什麼"],
    ["后来王后，面包后面", "後來王后，麪包後面"],
  ];
  for (const contextual of [false, true]) {
    for (const [input, expected] of cases) assert.equal(convertText(input, "t", contextual), expected, input);
    assert.equal(convertText("我吃饭去喫茶店", "t", contextual), "我吃飯去喫茶店");
    assert.equal(convertText("吃喫为爲众衆伪僞才纔唇脣秘祕核覈皂皁", "t", contextual),
      "吃喫為爲眾衆偽僞才纔唇脣秘祕核覈皂皁");
    assert.equal(convertText("软件网络面条", "t", contextual), "軟件網絡麪條");
  }
});

test("traditional conversion protects 不是只有 phrases without changing classifiers", () => {
  for (const mode of ALL_MODES) {
    for (const contextual of [false, true]) {
      assert.equal(convertText("是不是只有你自己", mode, contextual), "是不是只有你自己", mode);
      assert.equal(convertText("不是只有你，还有一只猫", mode, contextual), "不是只有你，還有一隻貓", mode);
      assert.equal(convertText("那是只猫，是只有三条腿的猫", mode, contextual), "那是隻貓，是隻有三條腿的貓", mode);
    }
  }
});

test("word boundaries resolve competing pairs by default with an explicit opt-out", () => {
  const input = "叛乱发生，那只能是这样了。";
  const legacy = "叛亂髮生，那隻能是這樣了。";
  for (const mode of ALL_MODES) {
    assert.equal(convertText(input, mode), "叛亂發生，那只能是這樣了。");
    assert.equal(convertText(input, mode, true), "叛亂發生，那只能是這樣了。");
    assert.equal(convertText(input, mode, false), legacy);
    assert.equal(convertText("政府干预，国王后来，信心系数，工人制造，低头发现，严重复发。", mode, true),
      "政府干預，國王後來，信心係數，工人製造，低頭發現，嚴重復發。");
    const keep = "一头乱发，那只猫，那只能干的猫，那只能飞的鸟，王后来了。是不是只有你？软件网络。";
    assert.equal(convertText(keep, mode, true), convertText(keep, mode, false));
  }
});

test("contextual conversion keeps 什么 separate from 家 without changing genuine 家什", () => {
  for (const mode of ALL_MODES) {
    assert.equal(convertText("他是裴家什么人", mode, true), "他是裴家什麼人");
    assert.equal(convertText("他是裴家什么人", mode, false), "他是裴傢什麼人");
    assert.equal(convertText("我家什麼都有，他家什么也沒有。收拾家什。", mode, true),
      "我家什麼都有，他家什麼也沒有。收拾傢什。");
    assert.equal(convertText("他家什麽人", mode, true), "他家什麼人");
  }
});

test("short modifiers and competing words on the left preserve unrelated OpenCC readings", () => {
  for (const mode of ALL_MODES) {
    for (const [source, expected] of [
      ["今天又白干活了", "今天又白幹活了"],
      ["他才干预此事。", "他才干預此事。"],
      ["树枝才干枯。", "樹枝才乾枯。"],
      ["别只看价格。", "別只看價格。"],
      ["战乱发生后", "戰亂發生後"],
      ["他反复制造噪音。", "他反覆製造噪音。"],
      ["请满足下面条件。", "請滿足下面條件。"],
    ]) assert.equal(convertText(source, mode, true), expected, source);
    for (const source of [
      "那瓶白干酒。", "他很有才干。", "衣服才干透了。", "一头乱发出现在门口。",
      "下面条吃。", "这套反复制技术", "王后来了。", "那只能飞的鸟。",
    ]) assert.equal(convertText(source, mode, true), convertText(source, mode, false), source);
  }
});

test("overlap correction skips length-changing regional phrases", () => {
  assert.equal(convertText("叛乱发生，互联网", "twp", true), "叛亂髮生，網際網路");
  assert.equal(convertText("叛乱发生，软件", "twp", true), "叛亂發生，軟體");
  assert.equal(convertText("叛乱发生\n互联网", "twp"), "叛亂發生\n網際網路");
  assert.equal(convertText(null), "");
  assert.equal(convertText(123, "t", true), "123");
});

test("missing and character-only segmenters fall back without repeated probes", async t => {
  const original = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
  t.after(() => {
    if (original) Object.defineProperty(Intl, "Segmenter", original);
    else delete Intl.Segmenter;
  });
  let calls = 0;
  for (const implementation of [undefined, class {
    segment(text) {
      calls++;
      return { containing: i => ({ index: i, segment: text[i] }) };
    }
  }]) {
    Intl.Segmenter = implementation;
    const { convertText } = await import(implementation ? "./convert.js?chars" : "./convert.js?missing");
    const input = "叛乱发生，那只能是这样了。";
    const normal = convertText(input, "hk", false);
    assert.equal(convertText("吃饭", "hk", true), "吃飯");
    assert.equal(calls, 0);
    assert.equal(convertText(input, "hk", true), normal);
    assert.equal(convertText(input, "hk", true), normal);
  }
  assert.equal(calls, 1);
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
  const english = splitChapters("前言文字\n\nChapter 1\nHello\n\n第1章 开始\n走", "书", "heading");
  assert.deepEqual(
    english.map((c) => c.title),
    ["书", "Chapter 1", "第1章 开始"],
  );
  assert.match(headings[1].body, /第二节课下课铃响的时候/);
});

function padChapter(seed, minLen = 140) {
  let out = seed;
  while (out.length < minLen) out += "正文内容继续推进，情节自然展开。";
  return out;
}

test("bare Arabic numbers paired with a same-number title use the titled line", () => {
  const text = [
    "1、标题一（修）",
    padChapter("第一章正文开始。"),
    "",
    "2",
    "",
    "2、标题二（修）",
    padChapter("第二章正文开始。"),
    "",
    "3",
    "",
    "3. 标题三",
    padChapter("第三章正文开始。"),
    "",
    "4",
    "",
    "4 标题四",
    padChapter("第四章正文开始。"),
  ].join("\n");
  const chapters = splitChapters(text, "测试小说");
  assert.deepEqual(
    chapters.map((c) => c.title),
    ["1、标题一（修）", "2、标题二（修）", "3. 标题三", "4 标题四"],
  );
  assert.equal(chapters[0].body.includes("\n2"), false);
  assert.match(chapters[1].body, /^第二章正文开始/);
});

test("comma after 第章 and watermark headings are chapters, short lines between them are not", () => {
  const numbered = ["　　第001章，开端", padChapter("正文开始。"), "短句", padChapter("继续写。")];
  for (let i = 2; i <= 12; i++) {
    numbered.push(`第${String(i).padStart(3, "0")}章，标题${i}`, "短句", padChapter(`第${i}段。`));
  }
  assert.deepEqual(
    splitChapters(numbered.join("\n"), "书").map((c) => c.title),
    ["第001章，开端", ...Array.from({ length: 11 }, (_, i) => `第${String(i + 2).padStart(3, "0")}章，标题${i + 2}`)],
  );

  const arabic = [];
  for (let i = 1; i <= 8; i++) {
    arabic.push(`${String(i).padStart(3, "0")} 章节标题${i}`);
    arabic.push("    他停下来，这事急不得");
    arabic.push(padChapter(`第${i}段正文。`));
  }
  assert.deepEqual(
    splitChapters(arabic.join("\n"), "书").map((c) => c.title),
    Array.from({ length: 8 }, (_, i) => `${String(i + 1).padStart(3, "0")} 章节标题${i + 1}`),
  );

  const watermark = [];
  for (let i = 1; i <= 6; i++) {
    watermark.push(` [www.example.com]、第${"一二三四五六"[i - 1]}章`);
    watermark.push("他没有答话");
    watermark.push(padChapter("正文。"));
  }
  const watermarkTitles = splitChapters(watermark.join("\n"), "书").map((c) => c.title);
  assert.deepEqual(watermarkTitles, ["一", "二", "三", "四", "五", "六"].map((n) => `[www.example.com]、第${n}章`));
});

test("a volume label in front of 第章 is still a chapter", () => {
  const text = [
    "第一篇试炼第一章出发",
    padChapter("上路。"),
    "第一篇试炼第二章进城",
    padChapter("进城。"),
    "正文卷 第3章 休息",
    padChapter("过夜。"),
    "第一篇试炼第四章准备好了吗？",
    padChapter("再走。"),
    "第一篇试炼第五章罗哥，你好",
    padChapter("见面。"),
    "正文卷 第6章 针到病除。",
    padChapter("看完。"),
    "正文卷 第7章 临走前。（三更）",
    padChapter("离开。"),
    "第一篇试炼第八章天价悬赏",
    padChapter("标价。"),
    "第一篇试炼第九章“编号”",
    padChapter("核对。"),
    "第一篇里，他提到第一章已经写完。",
    padChapter("这句话留在正文里。"),
  ].join("\n");
  const chapters = splitChapters(text, "书");
  assert.deepEqual(
    chapters.map((chapter) => chapter.title),
    [
      "第一篇试炼第一章出发",
      "第一篇试炼第二章进城",
      "正文卷 第3章 休息",
      "第一篇试炼第四章准备好了吗？",
      "第一篇试炼第五章罗哥，你好",
      "正文卷 第6章 针到病除。",
      "正文卷 第7章 临走前。（三更）",
      "第一篇试炼第八章天价悬赏",
      "第一篇试炼第九章“编号”",
    ],
  );
  assert.match(chapters.at(-1).body, /第一章已经写完/);
});

test("a title bracket after 第章 is a separator even when the title has punctuation", () => {
  const text = [
    "第1章 启程",
    padChapter("第一段。"),
    "第4章《远方，来信》",
    padChapter("第二段。"),
    "第五章《准备好了吗？》",
    padChapter("第三段。"),
    "第6章「是巧合吗？」",
    padChapter("第四段。"),
  ].join("\n");
  assert.deepEqual(
    splitChapters(text, "书").map((c) => c.title),
    ["第1章 启程", "第4章《远方，来信》", "第五章《准备好了吗？》", "第6章「是巧合吗？」"],
  );
});

test("a three-digit title may start with 天", () => {
  const parts = [];
  for (let n = 297; n <= 300; n++) {
    parts.push(n === 299 ? "299天边来客" : `${n} 章节${n}`, padChapter("正文。"));
  }
  assert.ok(splitChapters(parts.join("\n"), "书").some((c) => c.title === "299天边来客"));
});

test("a number glued to Latin letters is still a chapter", () => {
  const parts = [];
  for (let n = 190; n <= 193; n++) {
    parts.push(n === 192 ? "192ABO：标题" : `${n} 章节${n}`, padChapter("正文。"));
  }
  assert.ok(splitChapters(parts.join("\n"), "书").some((c) => c.title.startsWith("192ABO")));
});

test("a numbered title glued to the number is still a chapter", () => {
  const parts = [];
  for (let n = 636; n <= 647; n++) {
    const title = n === 640 ? `${n}一句。标题【二更】` : n % 2 === 0 ? `${n} 章节${n}` : `${n}标题【一更】`;
    parts.push(title, padChapter(`第${n}章正文。`));
  }
  parts.push("8在他已经说完了。", padChapter("这不是新的一章。"));
  assert.deepEqual(
    splitChapters(parts.join("\n"), "书").map((c) => c.title),
    [
      "636 章节636",
      "637标题【一更】",
      "638 章节638",
      "639标题【一更】",
      "640一句。标题【二更】",
      "641标题【一更】",
      "642 章节642",
      "643标题【一更】",
      "644 章节644",
      "645标题【一更】",
      "646 章节646",
      "647标题【一更】",
    ],
  );
});

test("a stray higher number inside a chapter does not skip the following numbered titles", () => {
  // After chapter 58, a short line that starts with 82 used to become the next
  // chapter. 59, 60, … were then dropped until the numbers climbed past 82.
  const parts = [];
  for (let i = 1; i <= 70; i++) {
    parts.push(`${i}、章节标题${i}`);
    parts.push(padChapter(`第${i}部分的正文叙述。`));
    if (i === 58) {
      parts.push("82 临时统计");
      parts.push(padChapter("统计写在第五十八章里面，不是新的一章。"));
    }
  }
  const chapters = splitChapters(parts.join("\n"), "序号测试");
  assert.deepEqual(
    chapters.map((c) => c.title),
    Array.from({ length: 70 }, (_, i) => `${i + 1}、章节标题${i + 1}`),
  );
  assert.equal(chapters.some((c) => c.title.startsWith("82")), false);
  assert.match(chapters[57].body, /82 临时统计/);
  assert.equal(chapters[58].title, "59、章节标题59");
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

test("browser worker converts TXT names, metadata, chapter headings, navigation and prose", async t => {
  const previous = globalThis.self;
  t.after(() => {
    if (previous === undefined) delete globalThis.self;
    else globalThis.self = previous;
  });
  let receive, reply;
  globalThis.self = {
    addEventListener(type, handler) { if (type === "message") receive = handler; },
    postMessage(message) { reply = message; },
  };
  await import("./worker.js");
  for (const contextualConversion of [false, true]) {
    const title = contextualConversion ? "叛亂發生" : "叛亂髮生";
    const author = contextualConversion ? "裴家什麼人" : "裴傢什麼人";
    await receive({ data: {
      id: 1, type: "convert", filename: "叛乱发生.txt",
      bytes: Buffer.from("作者：裴家什么人\n第一章 叛乱发生\n我吃饭去喫茶店。不是只有你。叛乱发生。"),
      options: { mode: "t", contextualConversion, convertFilenames: true },
    } });
    assert.ok(reply.ok, reply.error);
    assert.equal(reply.name, title + ".epub");
    assert.equal(reply.info.author, author);
    const zip = await JSZip.loadAsync(reply.bytes);
    const opf = await zip.file("OEBPS/content.opf").async("string");
    assert.ok(opf.includes("<dc:creator>" + author + "</dc:creator>"));
    assert.ok(opf.includes("<dc:title>" + title + "</dc:title>"));
    const nav = await zip.file("OEBPS/nav.xhtml").async("string");
    assert.ok(nav.includes("第一章 " + title));
    const chapter = await zip.file("OEBPS/c2.xhtml").async("string");
    assert.ok(chapter.includes("<title>第一章 " + title + "</title>"));
    assert.ok(chapter.includes("我吃飯去喫茶店。不是只有你。" + title + "。"));
  }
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
    <dc:title>后来叛乱发生</dc:title>
    <dc:creator>裴家什么人</dc:creator>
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
  <navMap><navPoint id="n1" playOrder="1"><navLabel><text>第一章 启程 叛乱发生</text></navLabel><content src="Text/ch1.xhtml"/></navPoint></navMap>
</ncx>`,
  );
  srcZip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="Text/ch1.xhtml">第一章 启程 叛乱发生</a></li></ol></nav></body></html>`,
  );
  srcZip.file(
    "OEBPS/Text/ch1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 启程 叛乱发生</title></head><body><p>后来吃饭了。<em>叛乱发生</em><code>叛乱发生</code></p></body></html>`,
  );

  const srcBytes = await srcZip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const outBytes = await epubToEpub(srcBytes, { mode: "hk", punct: "vertical", contextualConversion: false });

  const contextual = await JSZip.loadAsync(await epubToEpub(srcBytes, {
    mode: "hk", punct: "vertical", contextualConversion: true,
  }));
  const opf = await contextual.file("OEBPS/meta/content.opf").async("string");
  assert.match(opf, /後來叛亂發生/);
  assert.match(opf, /裴家什麼人/);
  for (const name of ["toc.ncx", "nav.xhtml", "Text/ch1.xhtml"]) {
    const xml = await contextual.file("OEBPS/" + name).async("string");
    assert.match(xml, /第一章 啓程 叛亂發生|第一章 啟程 叛亂發生/);
    if (name.endsWith("ch1.xhtml")) assert.match(xml, /<em>叛亂發生<\/em><code>叛乱发生<\/code>/);
  }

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
  assert.match(ch1, /叛亂髮生/);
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

test("signature ad strip removes inline and obfuscated watermarks without touching prose", () => {
  const source = [
    "他抬手打了一个响指。",
    "（本章未完，请点击下一页继续阅读）",
    "他打开 w w w . example . c o m 就离开。",
    "地址：ｘｘｘ．ｃｏｍ之后继续。",
    "备用 example [dot] com 记在这里。",
    "【笔趣阁】正文继续。",
    "【天官赐福】不是广告。",
    "第二节课下课铃响的时候——",
    "他说：“请记住我。”",
    "声明：我喜欢你。",
    "他说精校过这一段。",
    "最快更新没有广告这句话。",
  ].join("\n");
  const library = [
    "他抬手打了一个响指。",
    "叶秋笑了笑站名 www.site.com抬手点烟。",
    "泽虎读书(ZEHU520.COM)",
    "（本章未完，请点击下一页继续阅读）",
  ];
  const safe = selectSafeLibraryPhrases(library);
  assert.equal(safe.includes("他抬手打了一个响指。"), false);
  assert.equal(safe.includes("叶秋笑了笑站名 www.site.com抬手点烟。"), false);
  assert.equal(safe.includes("泽虎读书(ZEHU520.COM)"), true);
  const { text, matches } = stripKnownAds(source, library);
  assert.match(text, /他抬手打了一个响指。/);
  assert.equal(text.includes("本章未完"), false);
  assert.equal(text.includes("example"), false);
  assert.equal(text.includes("ｘｘｘ"), false);
  assert.equal(text.includes("笔趣阁"), false);
  assert.match(text, /他打开 就离开。/);
  assert.match(text, /地址：之后继续。/);
  assert.match(text, /备用 记在这里。/);
  assert.match(text, /正文继续。/);
  assert.match(text, /【天官赐福】不是广告。/);
  assert.match(text, /第二节课下课铃响的时候——/);
  assert.match(text, /他说：“请记住我。”/);
  assert.match(text, /声明：我喜欢你。/);
  assert.match(text, /他说精校过这一段。/);
  assert.match(text, /最快更新没有广告这句话。/);
  assert.ok(matches.length >= 4);
});

test("a site name glued to a paragraph is cut off and the paragraph stays", () => {
  const story = "    三k小说网，http:///随着远方来信揭晓，他的名字也终于明白了。";
  const source = [
    story,
    "脚下一个踉跄，.。全本小说网",
    "阳光照耀下闪烁着万道光芒。全本小说网",
    "无错章节将持续在小说网更新,站内无任何广告。",
  ].join("\n");
  assert.equal(isLibraryAdPhrase(story.trim()), false);
  const { text } = stripKnownAds(source, [story.trim()]);
  assert.match(text, /随着远方来信揭晓，他的名字也终于明白了。/);
  assert.equal(text.includes("三k小说网"), false);
  assert.equal(text.includes("http"), false);
  assert.match(text, /脚下一个踉跄，/);
  assert.match(text, /闪烁着万道光芒。/);
  assert.equal(text.includes("全本小说网"), false);
  assert.match(text, /无错章节将持续在小说网更新/);
});

test("ads-library phrases are kept or removed case by case", async () => {
  const keep = [
    "他抬手打了一个响指。",
    "大部分的时候一直都是他们的首发打野,也就是现在的高振宁.",
    "【双手打字以示清白】",
    "首发晋江文学城谢绝转载",
    "请稍等十分钟，表哥马上就更新！《龙骑战机》，首发！订阅正版，支持表哥！",
    "（更新了哈！大家多多支持！书友群欢迎大家都加进来，让浪荡知道又多少人在做俺的后盾啊！群号：28163591！群号：28163591！群号：28163591！）",
    "这本书纵横中文网首发，免费作品，请看盗版的朋友来纵横看吧，只需注册个账号，就可以免费阅读了。大家支持老虎哦！",
  ];
  const remove = [
    "泽虎读书(ZEHU520.COM)",
    "资源来源于网络，仅作学习交流使用，小说资源版权归原作者所有，文本仅供个人学习和试读，请在下载后24小时内删除，如果喜欢该资源，请购买正版谢谢合作！",
    "【本站首发，最快更新】",
    "[八零电子书]",
    "（本章未完，请翻页）",
    "[  小月手打]",
    "作者：优秀的在线阅读网站",
    "推荐：巫医觉醒手机阅读。",
  ];
  let phrases = [...keep, ...remove];
  try {
    const raw = await fs.readFile(path.resolve("ads-library.json"), "utf8");
    phrases = JSON.parse(raw).phrases;
  } catch {
    // ads-library.json is gitignored; fall back to inline fixtures on fresh clones
  }
  for (const phrase of keep) assert.equal(isLibraryAdPhrase(phrase), false, phrase);
  for (const phrase of remove) assert.equal(isLibraryAdPhrase(phrase), true, phrase);
  assert.equal(phrases.includes(keep[0]), true);
  const safe = selectSafeLibraryPhrases(phrases);
  assert.equal(safe.includes(keep[0]), false);
  assert.equal(safe.includes(remove[0]), true);
  const story = "他抬手打了一个响指。叶秋笑了笑站名 www.site.com抬手点烟。";
  const { text } = stripKnownAds(story, phrases);
  assert.match(text, /他抬手打了一个响指。/);
  assert.match(text, /叶秋笑了笑站名 抬手点烟。|叶秋笑了笑站名抬手点烟。/);
  assert.equal(text.includes("www.site.com"), false);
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

test("volume heading before chapter 1 keeps hierarchy and prose lists do not false-split", () => {
  const text = [
    "第一卷 序幕",
    "",
    "第一章 出发",
    "他买了第一册、第二卷",
    "第一部，她看了三遍！",
    padChapter("正文继续。"),
    "",
    "第二章 抵达",
    padChapter("结束。"),
  ].join("\n");
  const chapters = splitChapters(text, "书", "heading");
  assert.deepEqual(
    chapters.map((c) => ({ title: c.title, depth: c.depth })),
    [
      { title: "第一卷 序幕", depth: 0 },
      { title: "第一章 出发", depth: 1 },
      { title: "第二章 抵达", depth: 1 },
    ],
  );
  assert.match(chapters[1].body, /他买了第一册、第二卷/);
  assert.match(chapters[1].body, /第一部，她看了三遍！/);
});

test("older EPUB markers still require force and confirmation with contextual conversion", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-marked-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, "old.epub");
  const zip = await JSZip.loadAsync(await txtToEpub("old.txt", Buffer.from("喫飯")));
  const opf = await zip.file("OEBPS/content.opf").async("string");
  zip.file("OEBPS/content.opf", opf.replace(/property="epubcc:version">[^<]*/, 'property="epubcc:version">1.0'));
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await fs.writeFile(input, bytes);
  const out = path.join(root, "out");
  const args = [input, "--mode=t", "--contextual-conversion", "--no-ads-library", "-o", out];
  let prompts = 0;
  const io = { log() {}, warn() {}, prompt: async () => { prompts++; return "c"; } };
  assert.equal((await runCli(args, io)).skipped, 1);
  assert.equal(prompts, 0);
  assert.equal((await runCli([...args, "--force"], io)).converted, 1);
  assert.equal(prompts, 1);
  assert.deepEqual(await fs.readFile(input), bytes);
  const updated = await JSZip.loadAsync(await fs.readFile(path.join(out, "old.epub")));
  const metadata = await updated.file("OEBPS/content.opf").async("string");
  assert.match(metadata, /property="epubcc:version">1\.1</);
  assert.equal(metadata.match(/epubcc:version/g).length, 1);
});

test("Windows TXT scanning is read-only and applies only confirmed removals", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-removal-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, "book.txt");
  const text = "第一章 开始\n【站名 www.site.com】\n【站名 www.site.com】\n保留正文。\n手動移除\n";
  await fs.writeFile(src, text);
  const request = ["hk", "horizontal", "auto", "on", "off", root, root].join("\r\n");
  const scan = () => convertBatch(request, () => {}, { scan: true });
  const matches = await scan();
  const match = matches.find(c => c.text.includes("site.com"));
  assert.ok(match);
  assert.deepEqual(await fs.readdir(root), ["book.txt"]);
  const { output } = await convertBatch(request, () => {});
  const chapter = async name => {
    const zip = await JSZip.loadAsync(await fs.readFile(path.join(output, name)));
    return zip.file("OEBPS/c1.xhtml").async("string");
  };
  assert.match(await chapter("book.epub"), /site\.com/);
  await convertBatch(request, () => {}, { removeAds: [match.text, "手動移除"] });
  const cleaned = await chapter("book (2).epub");
  assert.doesNotMatch(cleaned, /site\.com|手動移除/);
  assert.match(cleaned, /保留正文/);
  assert.deepEqual(await scan(), matches);
  assert.equal(await fs.readFile(src, "utf8"), text);
});

test("Windows batches reuse epubcc, number collisions and skip previous results", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-gui-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = ["叛乱发生.txt", "叛亂發生.txt"].map(name => path.join(root, name));
  for (const file of files) await fs.writeFile(file, "第一章 叛乱发生\n我家什么都有");
  const request = ["t", "horizontal", "auto", "on", "on", root, ...files];
  const first = await convertBatch(request.join("\r\n"), () => {});
  assert.equal(first.converted, 2);
  assert.deepEqual((await fs.readdir(first.output)).sort(), ["叛亂發生 (2).epub", "叛亂發生.epub"]);
  const marked = path.join(first.output, "叛亂發生.epub");
  const second = await convertBatch(["t", "horizontal", "auto", "off", "off", root, files[0], marked].join("\n"), () => {});
  assert.equal(first.output, path.join(root, "epubcc"));
  assert.equal(second.output, first.output);
  assert.equal(second.skipped, 1);
  await fs.access(path.join(second.output, "叛乱发生.epub"));
  const before = await fs.readFile(marked);
  const third = await convertBatch([...request.slice(0, 6), root].join("\n"), () => {});
  assert.equal(third.converted, 2);
  assert.equal(third.skipped, 0);
  assert.deepEqual(await fs.readFile(marked), before);
  await fs.access(path.join(first.output, "叛亂發生 (4).epub"));
  assert.equal(await fs.readFile(files[0], "utf8"), "第一章 叛乱发生\n我家什么都有");
});

test("CLI keeps filenames by default, converts titles and protects existing EPUBs", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-names-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, "叛乱发生.txt");
  const book = path.join(root, "叛乱发生.epub");
  await fs.writeFile(src, "第一章 叛乱发生\n吃饭");
  const io = { log() {}, warn() {} };
  await runCli([src, "--no-ads-library"], io);
  const original = await fs.readFile(book);
  assert.equal((await inspectEpubMeta(original)).title, "叛亂發生");
  const result = await runCli([book, "--force", "--yes", "--no-ads-library"], io);
  assert.equal(result.converted, 1);
  assert.deepEqual(await fs.readFile(book), original);
  await fs.access(path.join(root, "叛乱发生 (2).epub"));
});

test("CLI contextual flag reaches batch content, filenames and both directory paths", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epubcc-context-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, "src");
  const out = path.join(root, "out");
  await fs.mkdir(path.join(src, "叛乱发生"), { recursive: true });
  await fs.writeFile(path.join(src, "叛乱发生", "裴家什么人.txt"), "第一章 叛乱发生\n叛乱发生，软件");
  const args = [src, "--convert-filenames", "--contextual-conversion", "--mode=twp", "--batch-size=1", "--no-ads-library"];
  for (const dest of [out, src]) {
    const result = await runCli(dest === src ? args : [...args, "-o", dest], { log() {}, warn() {} });
    assert.equal(result.converted, 1);
    const zip = await JSZip.loadAsync(await fs.readFile(path.join(dest, "叛亂發生", "裴家什麼人.epub")));
    assert.match(await zip.file("OEBPS/c1.xhtml").async("string"), /叛亂發生，軟體/);
  }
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
    const run1 = await runCli([tmpRoot, "--convert-filenames", "--delete-source", "--mode", "tw"], {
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
