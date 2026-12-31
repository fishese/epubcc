import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { convertPathSegment } from "../src/convert.js";
import { buildEpub, parseMeta, prepareText } from "./batch-temp.mjs";
import { localPaths } from "./local-paths.mjs";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATHS = localPaths();
const ROOT = PATHS.root;
const OUT = path.join(ROOT, "output");
const PDF = PATHS.pdf ? path.resolve(ROOT, PATHS.pdf) : "";
const PDF_PASSWORD = PATHS.pdfPassword || "";
const CACHE = path.join(ROOT, "cover_cache.json");
const MODE = "hk";
const contextualConversion = !process.argv.includes("--no-contextual-conversion");

function toLong(p) {
  const abs = path.resolve(p);
  if (process.platform === "win32" && abs.length >= 240 && !abs.startsWith("\\\\?\\")) return "\\\\?\\" + abs;
  return abs;
}

function norm(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}《》【】\[\]（）()]/gu, "")
    .toLowerCase();
}

function bookLabel(filename) {
  return filename.replace(/(\.(pdf|docx?|txt))?\.epub$/i, "");
}

function metaFromName(filename) {
  return parseMeta(`${bookLabel(filename)}.txt`, "");
}

async function walkEpubs(dir, acc = []) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkEpubs(full, acc);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".epub")) acc.push(full);
  }
  return acc;
}

async function convertEncryptedPdf(phrases) {
  if (!PDF || !PDF_PASSWORD) return null;
  const destDir = path.join(OUT, path.dirname(PATHS.pdf));
  const dest = path.join(OUT, PATHS.pdf.replace(/\.pdf$/i, ".epub"));
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) {
    console.log("pdf epub already present");
    return dest;
  }
  const { stdout } = await execFileAsync(
    "python",
    [path.join(HERE, "extract_pdf.py"), PDF, PDF_PASSWORD],
    { maxBuffer: 80 * 1024 * 1024, encoding: "buffer" },
  );
  const text = stdout.toString("utf8");
  const han = (text.match(/\p{Script=Han}/gu) || []).length;
  if (han < 200) throw new Error(`PDF text unusable (${han} han)`);
  const prepared = await prepareText(text, path.basename(PDF), phrases, contextualConversion);
  const bytes = await buildEpub({ ...prepared, cover: null, idText: path.relative(ROOT, PDF) });
  await fsp.mkdir(destDir, { recursive: true });
  await fsp.writeFile(toLong(dest), bytes);
  if (prepared.matches.length) {
    const lines = prepared.matches
      .map((match) => `${path.relative(ROOT, PDF)}\t${match.line}\t${String(match.match).replace(/[\t\r\n]/g, " ")}\t${String(match.context).replace(/[\t\r\n]/g, " ")}`)
      .join("\n");
    await fsp.appendFile(path.join(ROOT, "removed_ads.log"), `${lines}\n`, "utf8");
  }
  console.log(`pdf converted chapters=${prepared.chapters.length} han=${han} ads=${prepared.matches.length}`);
  return dest;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Referer: "https://book.douban.com/",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function pickCover(results, title, author) {
  const want = norm(title);
  if (want.length < 2) return null;
  const exact = (Array.isArray(results) ? results : []).filter((item) => {
    const pic = String(item?.pic || "");
    return norm(item?.title) === want && /^https:\/\/([a-z0-9-]+\.)?doubanio\.com\//i.test(pic);
  });
  if (!exact.length) return null;
  const authorNorm = norm(author);
  if (authorNorm.length >= 2) {
    const matched = exact.filter((item) => {
      const names = String(item.author_name || "").split(/[/／、,，]/).map(norm).filter((name) => name.length >= 2);
      return names.some((name) => name === authorNorm);
    });
    return matched[0] || null;
  }
  const authors = new Set(exact.map((item) => norm(item.author_name || "")));
  if (authors.size > 1) return null;
  return exact[0];
}

function searchTitles(title) {
  const titles = [title];
  const volume = title.match(/^(.+?)(?:第?[0-9０-９一二三四五六七八九十百千]+卷)$/);
  if (volume && norm(volume[1]).length >= 2) titles.push(volume[1]);
  return titles;
}

async function resolveCover(title, author, cache) {
  const key = `${norm(title)}\n${norm(author)}`;
  if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
  let chosen = null;
  for (const query of searchTitles(title)) {
    try {
      const data = await fetchJson(`https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(query)}`);
      const hit = pickCover(data, query === title ? title : query, author);
      if (hit && (query === title || norm(author).length >= 2)) {
        chosen = { pic: hit.pic, matched: hit.title, author: hit.author_name || "" };
        break;
      }
    } catch (error) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      try {
        const data = await fetchJson(`https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(query)}`);
        const hit = pickCover(data, query === title ? title : query, author);
        if (hit && (query === title || norm(author).length >= 2)) {
          chosen = { pic: hit.pic, matched: hit.title, author: hit.author_name || "" };
          break;
        }
      } catch {
        cache[key] = null;
        return null;
      }
    }
  }
  cache[key] = chosen;
  return chosen;
}

function largerDouban(url) {
  return url.replace("/subject/s/public/", "/subject/l/public/");
}

async function downloadImage(url) {
  const candidates = [largerDouban(url), url];
  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate, {
        headers: { "User-Agent": "Mozilla/5.0", Referer: "https://book.douban.com/" },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 8000 || bytes.length > 5_000_000) continue;
      if (bytes[0] === 0xff && bytes[1] === 0xd8) return { bytes, ext: "jpg", media: "image/jpeg" };
      if (bytes[0] === 0x89 && bytes[1] === 0x50) return { bytes, ext: "png", media: "image/png" };
    } catch {
      // try the next URL
    }
  }
  return null;
}

async function embedCover(file, image) {
  const src = await JSZip.loadAsync(await fsp.readFile(toLong(file)));
  const opfPath = Object.keys(src.files).find((name) => name.endsWith("content.opf") && !src.files[name].dir);
  const coverPath = Object.keys(src.files).find((name) => name.endsWith("cover.xhtml") && !src.files[name].dir);
  if (!opfPath || !coverPath) return false;
  let opf = await src.file(opfPath).async("string");
  if (opf.includes("cover-image")) return false;
  let cover = await src.file(coverPath).async("string");
  const href = `images/cover.${image.ext}`;
  const tag = `<p class="cover"><img src="${href}" alt=""/></p>`;
  if (cover.includes("<body>\n")) cover = cover.replace("<body>\n", `<body>\n${tag}\n`);
  else cover = cover.replace("<body>", `<body>${tag}`);
  if (!opf.includes('name="cover"')) opf = opf.replace("</metadata>", `<meta name="cover" content="cover-image"/></metadata>`);
  opf = opf.replace(
    "</manifest>",
    `<item id="cover-image" href="${href}" media-type="${image.media}" properties="cover-image"/></manifest>`,
  );
  const out = new JSZip();
  out.file("mimetype", "application/epub+zip", { compression: "STORE" });
  for (const name of Object.keys(src.files)) {
    if (name === "mimetype" || src.files[name].dir) continue;
    let data = name === opfPath ? opf : name === coverPath ? cover : await src.file(name).async("uint8array");
    const alreadyImage = /\.(jpe?g|png|gif|webp)$/i.test(name);
    out.file(name, data, alreadyImage ? { compression: "STORE" } : { compression: "DEFLATE", compressionOptions: { level: 6 } });
  }
  const imagePath = coverPath.includes("/") ? `${coverPath.slice(0, coverPath.lastIndexOf("/"))}/${href}` : href;
  out.file(imagePath, image.bytes, { compression: "STORE" });
  const bytes = await out.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(toLong(tmp), bytes);
  await fsp.rm(toLong(file), { force: true });
  await fsp.rename(toLong(tmp), toLong(file));
  return true;
}

async function mapPool(items, limit, worker) {
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
}

function convertFileName(name) {
  if (!process.argv.includes("--convert-filenames")) return name;
  const ext = path.extname(name);
  if (ext === ".log" || ext === ".json") return name;
  const stem = path.basename(name, ext);
  const converted = convertPathSegment(stem, MODE, contextualConversion);
  return `${converted || stem}${ext}`;
}

async function mergeDirs(src, dest) {
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (fs.existsSync(to)) {
      if (entry.isDirectory()) await mergeDirs(from, to);
      continue;
    }
    await fsp.rename(toLong(from), toLong(to));
  }
  const left = await fsp.readdir(src);
  if (left.length === 0) await fsp.rmdir(src);
}

async function renameEntry(full, isFile) {
  const dir = path.dirname(full);
  const base = path.basename(full);
  const next = isFile ? convertFileName(base) : convertPathSegment(base, MODE, contextualConversion);
  if (!next || next === base) return;
  let dest = path.join(dir, next);
  if (path.resolve(dest).toLowerCase() === path.resolve(full).toLowerCase()) return;
  if (fs.existsSync(dest)) {
    if (!isFile) {
      await mergeDirs(full, dest);
      return;
    }
    const ext = path.extname(next);
    const stem = path.basename(next, ext);
    let n = 2;
    while (fs.existsSync(path.join(dir, `${stem} (${n})${ext}`))) n += 1;
    dest = path.join(dir, `${stem} (${n})${ext}`);
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rename(toLong(full), toLong(dest));
}

async function renameTree(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await renameTree(full);
    else await renameEntry(full, true);
  }
  if (path.resolve(dir) !== path.resolve(OUT)) await renameEntry(dir, false);
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const phrases = JSON.parse(await fsp.readFile(path.join(HERE, "..", "ads-library.json"), "utf8")).phrases;
  await convertEncryptedPdf(phrases);
  let files = await walkEpubs(OUT);
  if (checkOnly) {
    if (!files.length) throw new Error("no epub in output");
    files = [files[0]];
  }
  const groups = new Map();
  for (const file of files) {
    const meta = metaFromName(path.basename(file));
    const key = `${norm(meta.title)}\n${norm(meta.author)}`;
    if (!groups.has(key)) groups.set(key, { title: meta.title, author: meta.author, files: [] });
    groups.get(key).files.push(file);
  }
  console.log(`books ${files.length} unique ${groups.size}`);
  const cache = fs.existsSync(CACHE) ? JSON.parse(await fsp.readFile(CACHE, "utf8")) : {};
  let looked = 0;
  let saving = Promise.resolve();
  const entries = [...groups.values()];
  await mapPool(entries, 4, async (entry) => {
    entry.cover = await resolveCover(entry.title, entry.author, cache);
    looked += 1;
    if (looked % 100 === 0) {
      const snapshot = JSON.stringify(cache);
      saving = saving.then(() => fsp.writeFile(CACHE, snapshot));
      console.log(`looked ${looked}/${entries.length}`);
    }
  });
  await saving;
  await fsp.writeFile(CACHE, JSON.stringify(cache));
  const images = new Map();
  let embedded = 0;
  let missed = 0;
  let failed = 0;
  for (const entry of entries) {
    if (!entry.cover?.pic) {
      missed += entry.files.length;
      continue;
    }
    if (!images.has(entry.cover.pic)) images.set(entry.cover.pic, await downloadImage(entry.cover.pic));
    const image = images.get(entry.cover.pic);
    if (!image) {
      missed += entry.files.length;
      continue;
    }
    for (const file of entry.files) {
      try {
        if (await embedCover(file, image)) embedded += 1;
      } catch (error) {
        failed += 1;
        console.warn(`cover embed failed ${path.basename(file)} ${error.message || error}`);
      }
    }
    if (embedded % 50 === 0 && embedded > 0) console.log(`embedded ${embedded}`);
  }
  if (!checkOnly) {
    console.log("renaming output paths");
    await renameTree(OUT);
  }
  const summary = {
    books: files.length,
    uniqueTitles: groups.size,
    coversEmbedded: embedded,
    booksWithoutCover: missed,
    embedFailed: failed,
    cache: CACHE,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!checkOnly) await fsp.writeFile(path.join(OUT, "cover_summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
