import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, parentPort, workerData } from "node:worker_threads";
import JSZip from "jszip";
import { convertPathSegment } from "../src/convert.js";
import { decodeTextWithInfo } from "../src/text-decode.js";
import { buildEpub, prepareText } from "./batch-temp.mjs";
import { localPaths } from "./local-paths.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = localPaths().root;
const OUT = path.join(ROOT, "output");
const COUNTS = path.join(OUT, "chapter_counts.tsv");
const FLAGS = path.join(OUT, "chapter_flags.txt");
const MODE = "hk";
const contextualConversion = workerData?.contextualConversion ?? !process.argv.includes("--no-contextual-conversion");

function toLong(p) {
  const abs = path.resolve(p);
  if (process.platform === "win32" && abs.length >= 240 && !abs.startsWith("\\\\?\\")) return "\\\\?\\" + abs;
  return abs;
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

function outputRel(src) {
  const rel = path.relative(ROOT, src);
  const parts = rel.split(path.sep);
  const file = parts.pop();
  const stem = file.replace(/\.txt$/i, "");
  const converted = parts.map((segment) => convertPathSegment(segment, MODE, contextualConversion));
  const outputStem = process.argv.includes("--convert-filenames") ? convertPathSegment(stem, MODE, contextualConversion) : stem;
  converted.push(`${outputStem}.epub`);
  return converted.join(path.sep);
}

async function walkTxt(dir, acc = []) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path.resolve(full) === path.resolve(OUT) || entry.name === "_epub_work" || entry.name === "_moon") continue;
      await walkTxt(full, acc);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".txt")) {
      acc.push(full);
    }
  }
  return acc;
}

function loadCounts() {
  const map = new Map();
  const over = [];
  const text = fs.readFileSync(COUNTS, "utf8");
  for (const line of text.split(/\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const count = Number(line.slice(0, tab));
    const rel = line.slice(tab + 1);
    map.set(rel.toLowerCase(), { count, rel });
    if (count > 400) over.push({ count, rel });
  }
  return { map, over };
}

async function embeddedCover(epubPath) {
  try {
    const zip = await JSZip.loadAsync(await fsp.readFile(toLong(epubPath)));
    const name = Object.keys(zip.files).find((item) => /\/images\/cover\.(jpe?g|png|gif|webp)$/i.test(item));
    if (!name) return null;
    const bytes = await zip.file(name).async("nodebuffer");
    const info = imageInfo(bytes);
    return info ? { bytes, ...info } : null;
  } catch {
    return null;
  }
}

function localCover(src) {
  const dir = path.dirname(src);
  const stem = path.basename(src, path.extname(src));
  for (const ext of [".jpg", ".jpeg", ".png", ".webp", ".gif"]) {
    const candidate = path.join(dir, `${stem}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function convertJob(job, phrases) {
  const bytes = await fsp.readFile(toLong(job.src));
  const decoded = decodeTextWithInfo(bytes);
  const prepared = await prepareText(decoded.text, path.basename(job.src), phrases, contextualConversion);
  let cover = null;
  const local = localCover(job.src);
  if (local) {
    const image = await fsp.readFile(toLong(local));
    const info = imageInfo(image);
    if (info) cover = { bytes: image, ...info };
  }
  if (!cover) cover = await embeddedCover(job.dest);
  const epub = await buildEpub({
    title: prepared.title,
    author: prepared.author,
    intro: prepared.intro,
    chapters: prepared.chapters,
    cover,
    idText: path.relative(ROOT, job.src),
  });
  await fsp.mkdir(path.dirname(job.dest), { recursive: true });
  const tmp = `${job.dest}.${process.pid}.tmp`;
  await fsp.writeFile(toLong(tmp), epub);
  await fsp.rm(toLong(job.dest), { force: true });
  await fsp.rename(toLong(tmp), toLong(job.dest));
  const titles = prepared.chapters.map((chapter) => chapter.title);
  return {
    chapters: titles.length,
    ads: prepared.matches.length,
    cover: Boolean(cover),
    titles: [...titles.slice(0, 4), ...(titles.length > 5 ? titles.slice(-1) : [])],
  };
}

function writeFlags({ overKept, results, unmatched }) {
  const stillShort = results.filter((item) => item.ok && item.chapters < 3);
  const overNew = results.filter((item) => item.ok && item.chapters > 400);
  const failed = results.filter((item) => !item.ok);
  const lines = [
    `Reconverted TXT books whose EPUB had fewer than 3 chapters. Books with 3–400 chapters were left as they were.`,
    `reconverted ${results.filter((item) => item.ok).length}  failed ${failed.length}  still_under_3 ${stillShort.length}  over_400_new ${overNew.length}  over_400_kept ${overKept.length}  unmatched_short ${unmatched.length}`,
    "",
    "# over 400 chapters, existing EPUB left in place",
  ];
  for (const item of overKept.sort((a, b) => b.count - a.count)) lines.push(`${item.count}\t${item.rel}`);
  lines.push("", "# over 400 chapters after reconvert (new chapter rules)");
  for (const item of overNew.sort((a, b) => b.chapters - a.chapters)) lines.push(`${item.chapters}\t${item.rel}`);
  lines.push("", "# still under 3 chapters after reconvert");
  for (const item of stillShort.sort((a, b) => a.chapters - b.chapters || a.rel.localeCompare(b.rel, "zh"))) {
    lines.push(`${item.chapters}\t${item.rel}`);
  }
  lines.push("", "# failed");
  for (const item of failed) lines.push(`${item.rel}\t${item.error}`);
  lines.push("", "# EPUB under 3 chapters with no matching TXT path");
  for (const item of unmatched) lines.push(`${item.count}\t${item.rel}`);
  fs.writeFileSync(FLAGS, `${lines.join("\n")}\n`, "utf8");
}

async function main() {
  const { map, over } = loadCounts();
  const phrases = JSON.parse(await fsp.readFile(path.join(HERE, "..", "ads-library.json"), "utf8")).phrases;
  const txts = await walkTxt(ROOT);
  const jobs = [];
  const matchedShort = new Set();
  let matched = 0;
  for (const src of txts) {
    const rel = outputRel(src);
    const found = map.get(rel.toLowerCase());
    if (!found) continue;
    matched += 1;
    if (found.count < 3) {
      matchedShort.add(found.rel.toLowerCase());
      jobs.push({ src, dest: path.join(OUT, found.rel), rel: found.rel, oldChapters: found.count });
    }
  }
  const unmatched = [];
  for (const item of map.values()) {
    if (item.count < 3 && !matchedShort.has(item.rel.toLowerCase())) unmatched.push(item);
  }
  const overKept = over.filter((item) => !matchedShort.has(item.rel.toLowerCase()));
  const limitFlag = process.argv.indexOf("--limit");
  const limit = limitFlag >= 0 ? Number(process.argv[limitFlag + 1]) || 0 : 0;
  let queue = jobs;
  if (limit > 0 && limit < queue.length) {
    const step = queue.length / limit;
    queue = Array.from({ length: limit }, (_, index) => queue[Math.floor(index * step)]);
  }
  console.log(`txt ${txts.length} matched ${matched} reconvert ${queue.length} of ${jobs.length} unmatched_short ${unmatched.length} over400_kept ${overKept.length}`);
  if (!queue.length) {
    if (!limit) writeFlags({ overKept, results: [], unmatched });
    return;
  }
  const workerCount = Math.min(4, Math.max(1, os.cpus().length - 2));
  const results = [];
  const started = Date.now();
  const pool = [];
  await new Promise((resolve, reject) => {
    let cursor = 0;
    let inflight = 0;
    let settled = false;
    const finishIfDone = () => {
      if (!settled && cursor >= queue.length && inflight === 0) {
        settled = true;
        resolve();
      }
    };
    for (let i = 0; i < workerCount; i++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { phrases, contextualConversion } });
      pool.push(worker);
      const pump = () => {
        if (cursor >= queue.length) {
          finishIfDone();
          return;
        }
        inflight += 1;
        worker.postMessage({ type: "job", job: queue[cursor++] });
      };
      worker.on("message", (msg) => {
        if (msg.type === "ready") {
          pump();
          return;
        }
        if (msg.type !== "done") return;
        inflight -= 1;
        results.push(msg);
        const done = results.length;
        if (done % 25 === 0 || done === queue.length) {
          const sec = Math.max(1, (Date.now() - started) / 1000);
          const ok = results.filter((item) => item.ok).length;
          console.log(`done ${ok} fail ${done - ok} / ${queue.length} ${(ok / sec).toFixed(2)}/s`);
          if (!limit) writeFlags({ overKept, results, unmatched });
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
  await Promise.all(pool.map((worker) => worker.terminate()));
  if (limit) {
    const samplePath = path.join(OUT, "chapter_sample.txt");
    const lines = results.map((item) => {
      const titles = (item.titles || []).join(" | ");
      return `${item.ok ? item.chapters : "FAIL"}\twas ${item.oldChapters}\t${item.rel}\t${titles}${item.error ? "\t" + item.error : ""}`;
    });
    await fsp.writeFile(samplePath, `${lines.join("\n")}\n`, "utf8");
    console.log(samplePath);
  } else {
    writeFlags({ overKept, results, unmatched });
  }
  const ok = results.filter((item) => item.ok);
  const still = ok.filter((item) => item.chapters < 3).length;
  const overNew = ok.filter((item) => item.chapters > 400).length;
  console.log(`finished ok ${ok.length} fail ${results.length - ok.length} still_under_3 ${still} over_400_new ${overNew}`);
  console.log(FLAGS);
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  if (parentPort && workerData?.phrases) {
    parentPort.postMessage({ type: "ready" });
    parentPort.on("message", async (msg) => {
      if (msg.type !== "job") return;
      try {
        const result = await convertJob(msg.job, workerData.phrases);
        parentPort.postMessage({ type: "done", ok: true, rel: msg.job.rel, oldChapters: msg.job.oldChapters, ...result });
      } catch (error) {
        parentPort.postMessage({
          type: "done",
          ok: false,
          rel: msg.job?.rel || "",
          oldChapters: msg.job?.oldChapters,
          error: error.stack || error.message || String(error),
        });
      }
    });
  } else {
    main().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  }
}
