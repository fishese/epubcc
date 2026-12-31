import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { parentPort, workerData, Worker } from "node:worker_threads";
import JSZip from "jszip";
import { stripKnownAds } from "../src/ads.js";
import { splitChapters } from "../src/chapters.js";
import { convertPathSegment, convertText } from "../src/convert.js";
import { EPUBCC_VERSION, epubToEpubWithInfo } from "../src/epub.js";
import { decodeTextWithInfo } from "../src/text-decode.js";
import { localPaths } from "./local-paths.mjs";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const EPUBCC_ROOT = path.resolve(HERE, "..");
const MODE = "hk";
const SUPPORTED = new Set([".txt", ".pdf", ".doc", ".epub"]);
const ZIP_DATE = new Date("2020-01-01T00:00:00Z");
const SIMPLIFIED_MARKERS = "这说们国对经东车马鱼门问发长";

function toLong(p) {
  const abs = path.resolve(p);
  if (process.platform === "win32" && abs.length >= 240 && !abs.startsWith("\\\\?\\")) {
    return "\\\\?\\" + abs;
  }
  return abs;
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function uuidFrom(text) {
  const hex = createHash("sha1").update(`epubcc:${text}`).digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

function field(value) {
  return String(value ?? "").replace(/[\t\r\n]/g, " ").slice(0, 220);
}

export function parseMeta(filename, text) {
  const stem = filename.replace(/\.(txt|pdf|doc|epub)$/i, "").trim();
  let title = stem;
  let author = "";
  const book = stem.match(/《([^》]+)》/);
  if (book) title = book[1].trim();
  const authorMark = stem.match(/作者[:：]\s*([^\s【\[（(+]+)/);
  const byMark = stem.match(/(?:^|[^A-Za-z])by[+_\s:：]*([^\s【\[（(+]+)/i);
  const bracket = stem.match(/^[\[【]([^\]】]+)[\]】]\s*(.+)$/);
  if (authorMark) author = authorMark[1];
  else if (byMark) author = byMark[1];
  else if (bracket) {
    author = bracket[1];
    if (!book) title = bracket[2];
  }
  title = title.replace(/\.[^.]+$/, "").replace(/[【\[][^】\]]*$/, "").replace(/^[\d.\s_-]+/, "").trim() || stem;
  const head = String(text ?? "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20);
  for (const line of head) {
    if (!author) {
      const match = line.match(/^作者[:：]\s*(.{1,40})$/);
      if (match) author = match[1].trim();
    }
    const titleMatch = line.match(/^(?:书名|書名)[:：]\s*(.{1,80})$/);
    if (titleMatch) title = titleMatch[1].trim();
  }
  author = author.replace(/[【\[（(].*$/, "").trim();
  return { title: title || "未命名", author };
}

function paragraphs(body) {
  const parts = [];
  for (const line of String(body ?? "").split("\n")) {
    const trimmed = line.replace(/^[\t \u3000]+|[\t \u3000]+$/g, "");
    if (!trimmed) continue;
    parts.push(`<p>${escapeXml(trimmed)}</p>`);
  }
  return parts.join("\n") || "<p></p>";
}

function xhtmlPage({ title, cssHref, body }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-Hant" lang="zh-Hant">
<head>
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="${cssHref}"/>
</head>
<body>
${body}
</body>
</html>`;
}

function partitionChapters(chapters, fallback) {
  if (chapters.length >= 2 && (chapters[0].title === fallback || chapters[0].title === "前言")) {
    return { intro: chapters[0].body, chapters: chapters.slice(1) };
  }
  return { intro: "", chapters };
}

function imageInfo(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { media: "image/jpeg", ext: "jpg" };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { media: "image/png", ext: "png" };
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return { media: "image/gif", ext: "gif" };
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { media: "image/webp", ext: "webp" };
  }
  return null;
}

function findLocalCover(srcPath) {
  const dir = path.dirname(srcPath);
  const stem = path.basename(srcPath, path.extname(srcPath));
  for (const ext of [".jpg", ".jpeg", ".png", ".webp", ".gif"]) {
    const candidate = path.join(dir, stem + ext);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const CSS = `body{line-height:1.75;margin:1em;}
h1{font-size:1.35em;text-align:center;margin:0.4em 0 0.8em;}
p{text-indent:2em;margin:0.35em 0;}
p.meta,p.cover{text-indent:0;text-align:center;}
img{max-width:100%;height:auto;}
nav ol{text-align:left;}
nav a{text-decoration:none;}
`;

export function buildEpub({ title, author, intro, chapters, cover, idText }) {
  const uid = uuidFrom(idText || title);
  const frontLabel = cover ? "封面" : "簡介";
  const width = Math.max(4, String(Math.max(chapters.length, 1)).length);
  const toc = [{ href: "cover.xhtml", label: frontLabel }];
  chapters.forEach((chapter, index) => {
    toc.push({ href: `c${String(index + 1).padStart(width, "0")}.xhtml`, label: chapter.title || `第${index + 1}節` });
  });

  const coverBody = [
    cover ? `<p class="cover"><img src="images/cover.${cover.ext}" alt=""/></p>` : "",
    `<h1>${escapeXml(title)}</h1>`,
    author ? `<p class="meta">${escapeXml(author)}</p>` : "",
    paragraphs(intro),
  ].join("\n");

  const zip = new JSZip();
  const store = { compression: "STORE", date: ZIP_DATE };
  const deflate = { compression: "DEFLATE", compressionOptions: { level: 6 }, date: ZIP_DATE };
  zip.file("mimetype", "application/epub+zip", store);
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
    deflate,
  );
  zip.file("OEBPS/style.css", CSS, deflate);
  zip.file("OEBPS/cover.xhtml", xhtmlPage({ title, cssHref: "style.css", body: coverBody }), deflate);
  const manifest = [
    `<item id="css" href="style.css" media-type="text/css"/>`,
    `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
  ];
  const spine = [`<itemref idref="cover"/>`];
  if (cover) {
    zip.file(`OEBPS/images/cover.${cover.ext}`, cover.bytes, { compression: "STORE", date: ZIP_DATE });
    manifest.push(`<item id="cover-image" href="images/cover.${cover.ext}" media-type="${cover.media}" properties="cover-image"/>`);
  }
  toc.slice(1).forEach((item, index) => {
    const id = `c${String(index + 1).padStart(width, "0")}`;
    const chapter = chapters[index];
    zip.file(
      `OEBPS/${item.href}`,
      xhtmlPage({
        title: chapter.title,
        cssHref: "style.css",
        body: `<h1>${escapeXml(chapter.title)}</h1>\n${paragraphs(chapter.body)}`,
      }),
      deflate,
    );
    manifest.push(`<item id="${id}" href="${item.href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${id}"/>`);
  });
  const navItems = toc.map((item) => `<li><a href="${item.href}">${escapeXml(item.label)}</a></li>`).join("");
  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-Hant" lang="zh-Hant">
<head><title>目錄</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body><nav epub:type="toc" id="toc"><h1>目錄</h1><ol>${navItems}</ol></nav></body></html>`,
    deflate,
  );
  const points = toc
    .map(
      (item, index) => `<navPoint id="navPoint-${index + 1}" playOrder="${index + 1}"><navLabel><text>${escapeXml(item.label)}</text></navLabel><content src="${item.href}"/></navPoint>`,
    )
    .join("");
  zip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="urn:uuid:${uid}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${escapeXml(title)}</text></docTitle>
<navMap>${points}</navMap>
</ncx>`,
    deflate,
  );
  const creator = author ? `\n<dc:creator>${escapeXml(author)}</dc:creator>` : "";
  const coverMeta = cover ? `\n<meta name="cover" content="cover-image"/>` : "";
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="zh-Hant" prefix="epubcc: https://github.com/epubcc#">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">urn:uuid:${uid}</dc:identifier>
<dc:title>${escapeXml(title)}</dc:title>${creator}
<dc:language>zh-Hant</dc:language>
<meta property="epubcc:version">${EPUBCC_VERSION}</meta>
<meta property="epubcc:mode">${MODE}</meta>${coverMeta}
</metadata>
<manifest>${manifest.join("")}</manifest>
<spine toc="ncx">${spine.join("")}</spine>
</package>`,
    deflate,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export async function prepareText(rawText, filename, phrases, contextualConversion = true) {
  const { text: cleaned, matches } = stripKnownAds(rawText, phrases);
  const meta = parseMeta(filename, cleaned);
  const title = convertText(meta.title, MODE, contextualConversion) || "未命名";
  const author = meta.author ? convertText(meta.author, MODE, contextualConversion) : "";
  const converted = convertText(cleaned, MODE, contextualConversion);
  const split = splitChapters(converted, title, "auto");
  const { intro, chapters } = partitionChapters(split, title);
  const bodyChapters = chapters.length ? chapters : [{ title: "正文", body: converted }];
  return { title, author, intro, chapters: bodyChapters, matches };
}

async function readTextSource(src, name) {
  const ext = path.extname(name || src).toLowerCase();
  if (ext === ".pdf") {
    const { stdout } = await execFileAsync("python", [path.join(HERE, "extract_pdf.py"), src], {
      maxBuffer: 80 * 1024 * 1024,
      encoding: "buffer",
    });
    return { text: stdout.toString("utf8"), encoding: "pdf" };
  }
  const bytes = await fsp.readFile(toLong(src));
  const decoded = decodeTextWithInfo(bytes);
  return { text: decoded.text, encoding: decoded.encoding };
}

async function convertOne(job, phrases, partLog) {
  const name = job.name || path.basename(job.src);
  const ext = path.extname(name).toLowerCase();
  if (ext === ".epub") {
    const bytes = await fsp.readFile(toLong(job.src));
    const result = await epubToEpubWithInfo(bytes, { mode: MODE, punct: "none", contextualConversion: job.contextualConversion });
    await fsp.mkdir(path.dirname(toLong(job.dest)), { recursive: true });
    const tmp = `${job.dest}.${process.pid}.tmp`;
    await fsp.writeFile(toLong(tmp), result.bytes);
    await fsp.rm(toLong(job.dest), { force: true });
    await fsp.rename(toLong(tmp), toLong(job.dest));
    return { ok: true, rel: job.rel, chapters: result.chapters, encoding: "epub", ads: 0, cover: false, title: result.title || name };
  }
  const decoded = await readTextSource(job.textPath || job.src, name);
  const prepared = await prepareText(decoded.text, name, phrases, job.contextualConversion);
  let cover = null;
  const coverPath = job.coverFrom ? findLocalCover(job.coverFrom) : null;
  if (coverPath) {
    const bytes = await fsp.readFile(toLong(coverPath));
    const info = imageInfo(bytes);
    if (info) cover = { bytes, ...info };
  }
  const epub = await buildEpub({
    title: prepared.title,
    author: prepared.author,
    intro: prepared.intro,
    chapters: prepared.chapters,
    cover,
    idText: job.rel,
  });
  await fsp.mkdir(path.dirname(toLong(job.dest)), { recursive: true });
  const tmp = `${job.dest}.${process.pid}.tmp`;
  await fsp.writeFile(toLong(tmp), epub);
  await fsp.rm(toLong(job.dest), { force: true });
  await fsp.rename(toLong(tmp), toLong(job.dest));
  if (prepared.matches.length && partLog) {
    const lines = prepared.matches
      .map((match) => `${field(job.rel)}\t${match.line}\t${field(match.match)}\t${field(match.context)}`)
      .join("\n");
    await fsp.appendFile(partLog, `${lines}\n`, "utf8");
  }
  return {
    ok: true,
    rel: job.rel,
    chapters: prepared.chapters.length,
    encoding: decoded.encoding,
    ads: prepared.matches.length,
    cover: Boolean(cover),
    title: prepared.title,
  };
}

async function selfTest(phrases) {
  const raw = "后来王后吃饭了，软件。\n（本章未完，请点击下一页继续阅读）\n第一章 开始\n他打开 w w w . example . c o m 就离开。\n";
  const prepared = await prepareText(raw, "《测试》作者：甲.txt", phrases);
  if (prepared.title !== "測試") throw new Error(`title ${prepared.title}`);
  if (prepared.author !== "甲") throw new Error(`author ${prepared.author}`);
  if (prepared.intro.includes("本章未完") || prepared.chapters.some((ch) => ch.body.includes("本章未完"))) {
    throw new Error("watermark kept");
  }
  if (prepared.intro.includes("example") || prepared.chapters.some((ch) => `${ch.title}\n${ch.body}`.includes("example"))) {
    throw new Error("domain kept");
  }
  const joined = `${prepared.intro}\n${prepared.chapters.map((ch) => ch.body).join("\n")}`;
  if (!joined.includes("後來") || !joined.includes("吃飯") || !joined.includes("王后") || !joined.includes("軟件")) {
    throw new Error(`conversion mismatch ${joined}`);
  }
  if (joined.includes("后来") || joined.includes("软件")) throw new Error("simplified left behind");
  const bytes = await buildEpub({ ...prepared, cover: null, idText: "selftest" });
  if (bytes.subarray(0, 2).toString() !== "PK") throw new Error("zip magic");
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  if (names[0] !== "mimetype") throw new Error(`mimetype not first: ${names[0]}`);
  for (const required of ["OEBPS/nav.xhtml", "OEBPS/toc.ncx", "OEBPS/content.opf", "OEBPS/cover.xhtml"]) {
    if (!zip.file(required)) throw new Error(`missing ${required}`);
  }
  const ncx = await zip.file("OEBPS/toc.ncx").async("string");
  const nav = await zip.file("OEBPS/nav.xhtml").async("string");
  const opf = await zip.file("OEBPS/content.opf").async("string");
  if (!ncx.includes("navPoint") || !nav.includes("cover.xhtml") || !opf.includes("zh-Hant") || !opf.includes('properties="nav"')) {
    throw new Error("nav/opf incomplete");
  }
}

function parseArgs(argv) {
  const opts = { root: localPaths().root, contextualConversion: true, limit: 0, workers: Math.min(4, Math.max(1, os.cpus().length - 2)) };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) opts.root = argv[++i];
    else if (arg === "--convert-filenames") opts.convertFilenames = true;
    else if (arg === "--contextual-conversion") opts.contextualConversion = true;
    else if (arg === "--no-contextual-conversion") opts.contextualConversion = false;
    else if (arg === "--limit" && argv[i + 1]) opts.limit = Number(argv[++i]) || 0;
    else if (arg === "--workers" && argv[i + 1]) opts.workers = Math.max(1, Number(argv[++i]) || 1);
  }
  opts.out = path.join(opts.root, "output");
  return opts;
}

async function walkSources(root, outRoot) {
  const files = [];
  let iso = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const resolved = path.resolve(full);
        if (resolved === path.resolve(outRoot) || entry.name === "_epub_work") continue;
        stack.push(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === ".iso") iso += 1;
        else if (SUPPORTED.has(ext)) files.push(full);
      }
    }
  }
  files.sort((a, b) => a.localeCompare(b, "zh"));
  return { files, iso };
}

function destFor(src, root, outRoot, txtStems, { contextualConversion, convertFilenames }) {
  const ext = path.extname(src).toLowerCase();
  const stem = path.basename(src, ext);
  const relDir = path.dirname(path.relative(root, src));
  const siblingKey = path.join(path.dirname(src), stem).toLowerCase();
  const convertedStem = convertFilenames ? convertPathSegment(stem, MODE, contextualConversion) : stem;
  let name = `${convertedStem}.epub`;
  if (ext !== ".txt" && txtStems.has(siblingKey)) name = `${convertedStem}${ext}.epub`;
  const outDir =
    relDir === "."
      ? ""
      : relDir
          .split(path.sep)
          .map((seg) => convertPathSegment(seg, MODE, contextualConversion))
          .join(path.sep);
  return path.join(outRoot, outDir, name);
}

async function existingEpub(dest) {
  try {
    const stat = await fsp.stat(toLong(dest));
    if (stat.size < 200) return false;
    const handle = await fsp.open(toLong(dest), "r");
    const buf = Buffer.alloc(80);
    await handle.read(buf, 0, 80, 0);
    await handle.close();
    return buf[0] === 0x50 && buf[1] === 0x4b && buf.includes(Buffer.from("mimetype"));
  } catch {
    return false;
  }
}

async function extractDoc(src, workRoot) {
  const outTxt = path.join(workRoot, `${createHash("sha1").update(src).digest("hex")}.txt`);
  await execFileAsync("powershell", ["-NoProfile", "-File", path.join(HERE, "extract_doc.ps1"), src, outTxt], {
    timeout: 180000,
    windowsHide: true,
  });
  return outTxt;
}

async function markerCount(file) {
  const zip = await JSZip.loadAsync(await fsp.readFile(toLong(file)));
  const names = Object.keys(zip.files).filter((name) => /OEBPS\/c\d+\.xhtml$/.test(name));
  const sampleName = names[0] || "OEBPS/cover.xhtml";
  const sample = await zip.file(sampleName).async("string");
  let count = 0;
  for (const ch of SIMPLIFIED_MARKERS) count += sample.split(ch).length - 1;
  const opf = await zip.file("OEBPS/content.opf").async("string");
  const nav = await zip.file("OEBPS/nav.xhtml").async("string");
  const ncx = await zip.file("OEBPS/toc.ncx").async("string");
  return {
    count,
    ok: Boolean(opf?.includes("zh-Hant") && nav?.includes("<a ") && ncx?.includes("navPoint") && sample.includes("<p")),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const library = JSON.parse(await fsp.readFile(path.join(EPUBCC_ROOT, "ads-library.json"), "utf8"));
  const phrases = [...library.phrases];
  const picksFile = path.join(EPUBCC_ROOT, "local", "ad-picks.json");
  if (fs.existsSync(picksFile)) {
    const picks = JSON.parse(await fsp.readFile(picksFile, "utf8")).picked || [];
    const known = new Set(phrases);
    for (const pick of picks) {
      if (pick.text && !known.has(pick.text)) {
        phrases.push(pick.text);
        known.add(pick.text);
      }
    }
  }
  await selfTest(phrases);
  console.log("self-test ok");
  await fsp.mkdir(opts.out, { recursive: true });
  const workRoot = path.join(opts.root, "_epub_work");
  await fsp.mkdir(workRoot, { recursive: true });
  for (let i = 0; i < opts.workers; i++) await fsp.rm(path.join(workRoot, `ads-${i}.log`), { force: true });
  const found = await walkSources(opts.root, opts.out);
  let sources = found.files;
  if (opts.limit > 0) {
    const sized = await Promise.all(sources.map(async (file) => ({ file, size: (await fsp.stat(file)).size })));
    sized.sort((a, b) => a.size - b.size);
    sources = sized.slice(0, opts.limit).map((item) => item.file);
  }
  const txtStems = new Set(
    sources.filter((file) => file.toLowerCase().endsWith(".txt")).map((file) => path.join(path.dirname(file), path.basename(file, path.extname(file))).toLowerCase()),
  );
  const jobs = [];
  let skipped = 0;
  for (const src of sources) {
    const dest = destFor(src, opts.root, opts.out, txtStems, opts);
    const rel = path.relative(opts.root, src);
    if (await existingEpub(dest)) {
      skipped += 1;
      continue;
    }
    const job = { src, dest, rel, name: path.basename(src), coverFrom: src, contextualConversion: opts.contextualConversion };
    if (path.extname(src).toLowerCase() === ".doc") {
      try {
        job.textPath = await extractDoc(src, workRoot);
        job.name = path.basename(src);
      } catch (error) {
        await fsp.appendFile(path.join(opts.out, "errors.log"), `${rel}\t${error.message || error}\n`, "utf8");
        console.warn(`doc failed ${rel}`);
        continue;
      }
    }
    jobs.push(job);
  }
  console.log(`queue ${jobs.length} skip ${skipped} iso ${found.iso} workers ${opts.workers}`);
  const partLogs = [];
  const stats = { ok: 0, fail: 0, ads: 0, covers: 0 };
  const started = Date.now();
  const workers = [];
  if (jobs.length) {
    await new Promise((resolve, reject) => {
      let cursor = 0;
      let inflight = 0;
      let settled = false;
      const finishIfDone = () => {
        if (!settled && cursor >= jobs.length && inflight === 0) {
          settled = true;
          resolve();
        }
      };
      for (let i = 0; i < opts.workers; i++) {
        const partLog = path.join(workRoot, `ads-${i}.log`);
        partLogs.push(partLog);
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { phrases, partLog },
        });
        workers.push(worker);
        const pump = () => {
          if (cursor >= jobs.length) {
            finishIfDone();
            return;
          }
          inflight += 1;
          worker.postMessage({ type: "job", job: jobs[cursor++] });
        };
        worker.on("message", (msg) => {
          if (msg.type === "ready") {
            pump();
            return;
          }
          if (msg.type !== "done") return;
          inflight -= 1;
          if (msg.ok) {
            stats.ok += 1;
            stats.ads += msg.ads || 0;
            if (msg.cover) stats.covers += 1;
          } else {
            stats.fail += 1;
            fsp.appendFile(path.join(opts.out, "errors.log"), `${msg.rel}\t${msg.error}\n`).catch(() => {});
          }
          const done = stats.ok + stats.fail;
          if (done % 25 === 0 || cursor >= jobs.length) {
            const sec = Math.max(1, (Date.now() - started) / 1000);
            console.log(`done ${stats.ok} fail ${stats.fail} skip ${skipped} ${(stats.ok / sec).toFixed(2)}/s`);
          }
          pump();
        });
        worker.on("error", (error) => {
          if (!settled) {
            settled = true;
            reject(error);
          }
        });
      }
    });
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  const logPath = path.join(opts.root, "removed_ads.log");
  const logStream = fs.createWriteStream(logPath);
  logStream.write("# file\tline\tmatch\tcontext\n");
  for (const part of partLogs) {
    if (!fs.existsSync(part)) continue;
    await new Promise((resolve, reject) => {
      const reader = fs.createReadStream(part);
      reader.on("error", reject);
      reader.on("end", resolve);
      reader.pipe(logStream, { end: false });
    });
  }
  await new Promise((resolve, reject) => {
    logStream.on("error", reject);
    logStream.end(resolve);
  });
  const sample = [];
  const produced = jobs.filter((job) => fs.existsSync(job.dest)).map((job) => job.dest);
  for (const index of [0, Math.floor(produced.length / 2), produced.length - 1]) {
    if (produced[index]) sample.push(produced[index]);
  }
  let verified = 0;
  const warnings = [];
  for (const file of sample) {
    try {
      const check = await markerCount(file);
      if (!check.ok) warnings.push(`structure ${file}`);
      else verified += 1;
      if (check.count > 40) warnings.push(`simplified markers ${check.count} ${file}`);
    } catch (error) {
      warnings.push(`verify ${file} ${error.message || error}`);
    }
  }
  const summary = {
    sources: sources.length,
    converted: stats.ok,
    skippedExisting: skipped,
    failed: stats.fail,
    isoSkipped: found.iso,
    adMatches: stats.ads,
    coversEmbedded: stats.covers,
    missingCovers: Math.max(0, stats.ok - stats.covers),
    adsLog: logPath,
    output: opts.out,
    verifiedSamples: verified,
    warnings,
  };
  await fsp.writeFile(path.join(opts.out, "run_summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(summary, null, 2));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (parentPort && invokedDirectly) {
  const phrases = workerData.phrases;
  parentPort.postMessage({ type: "ready" });
  parentPort.on("message", async (msg) => {
    if (msg.type === "stop") return;
    try {
      const result = await convertOne(msg.job, phrases, workerData.partLog);
      parentPort.postMessage({ type: "done", ...result });
    } catch (error) {
      parentPort.postMessage({ type: "done", ok: false, rel: msg.job?.rel || "", error: error.stack || error.message || String(error) });
    }
  });
} else if (invokedDirectly) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
