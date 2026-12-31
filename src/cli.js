import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { createAdScanner } from "./ads.js";
import { convertPathSegment, DEFAULT_MODE, downloadName } from "./convert.js";
import { epubToEpubWithInfo, inspectEpubMeta, txtToEpubWithInfo } from "./epub.js";
import { decodeTextWithInfo } from "./text-decode.js";

const SUPPORTED_RE = /\.(txt|epub)$/i;
const DEFAULT_ADS_LIBRARY_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "ads-library.json",
);

export function parseArgs(argv) {
  const opts = {
    inputs: [],
    mode: DEFAULT_MODE,
    contextualConversion: true,
    punct: "horizontal",
    chapters: "auto",
    recursive: true,
    deleteSource: false,
    convertDirs: true,
    convertFilenames: false,
    outDir: "",
    scanAds: false,
    adsLibraryPath: DEFAULT_ADS_LIBRARY_PATH,
    useAdsLibrary: true,
    batchSize: 1000,
    force: false,
    skipEpub: false,
    yes: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "-r" || arg === "--recursive") opts.recursive = true;
    else if (arg === "--no-recursive") opts.recursive = false;
    else if (arg === "--delete-source" || arg === "--remove-source") opts.deleteSource = true;
    else if (arg === "--convert-filenames") opts.convertFilenames = true;
    else if (arg === "--no-convert-dirs") opts.convertDirs = false;
    else if (arg === "--contextual-conversion") opts.contextualConversion = true;
    else if (arg === "--no-contextual-conversion") opts.contextualConversion = false;
    else if (arg === "--scan-ads") opts.scanAds = true;
    else if (arg === "--no-ads-library") opts.useAdsLibrary = false;
    else if (arg === "--ads-library" && argv[i + 1]) opts.adsLibraryPath = path.resolve(argv[++i]);
    else if (arg.startsWith("--ads-library=")) opts.adsLibraryPath = path.resolve(arg.slice("--ads-library=".length));
    else if (arg === "--batch-size" && argv[i + 1]) opts.batchSize = Math.max(0, Number(argv[++i]) || 0);
    else if (arg.startsWith("--batch-size=")) opts.batchSize = Math.max(0, Number(arg.slice("--batch-size=".length)) || 0);
    else if (arg === "--force") opts.force = true;
    else if (arg === "--skip-epub") opts.skipEpub = true;
    else if (arg === "-y" || arg === "--yes") opts.yes = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (arg.startsWith("--mode=")) opts.mode = arg.slice("--mode=".length);
    else if (arg === "--punct" && argv[i + 1]) opts.punct = argv[++i];
    else if (arg.startsWith("--punct=")) opts.punct = arg.slice("--punct=".length);
    else if (arg === "--chapters" && argv[i + 1]) opts.chapters = argv[++i];
    else if (arg.startsWith("--chapters=")) opts.chapters = arg.slice("--chapters=".length);
    else if ((arg === "-o" || arg === "--out-dir") && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith("--out-dir=")) opts.outDir = arg.slice("--out-dir=".length);
    else if (arg.startsWith("-")) throw new Error(`未知選項：${arg}`);
    else opts.inputs.push(arg);
  }
  return opts;
}

export const HELP_TEXT = `用法：epubcc [選項] <檔案或資料夾...>

選項：
  --mode <hk|tw|twp|t>          轉換模式（預設：hk 香港繁體保留用詞）
                                tw 台灣正體保留用詞，twp 台灣繁體轉換用詞，t 通用繁體保留用詞、採用常見字形
  --contextual-conversion       使用中文分詞改善繁簡轉換（實驗性，預設開啟，仍可能誤判）
  --no-contextual-conversion    關閉中文分詞，保留基本詞組轉換
  --punct <none|horizontal|vertical>  標點與排版（預設：horizontal）
  --chapters <auto|ellipsis|heading>  TXT 章節偵測（預設：auto）
  -r, --recursive               遞迴處理子資料夾（預設開啟）
  --no-recursive                只處理第一層，不進入子資料夾
  --delete-source               轉換驗證成功後刪除來源檔案
  -o, --out-dir <資料夾>        輸出到指定資料夾（保留轉換後的子目錄結構）
  --convert-filenames           將輸出檔名轉為繁體（預設保留原檔名）
  --no-convert-dirs             不將子資料夾名稱轉成繁體
  --scan-ads                    先掃描 TXT 重複廣告／浮水印，經確認後才移除並存入字詞庫
  --ads-library <路徑>          指定已確認移除字詞庫 JSON 路徑（預設：ads-library.json）
  --no-ads-library              不使用也不寫入已確認移除字詞庫
  --batch-size <數量>           每批處理的檔案上限，避免大型資料夾佔用過多記憶體（預設：1000，0 為不分批）
  --skip-epub                   略過所有未標記的現有 EPUB，只轉 TXT
  --force                       強制重新轉換已含 epubcc 標記的 EPUB
  -y, --yes                     遇到未標記 EPUB 時不詢問直接轉換
  --dry-run                     預覽預計處理的檔案與資料夾，不實際寫入或刪除
  -h, --help                    顯示說明
`;

function canonicalPath(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export async function loadAdsLibrary(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.phrases) ? parsed.phrases : [];
    return [...new Set(list.filter((s) => typeof s === "string" && s.trim().length > 0))];
  } catch {
    return [];
  }
}

export async function saveAdsLibrary(filePath, phrases) {
  const unique = [...new Set(phrases.filter((s) => typeof s === "string" && s.trim().length > 0))];
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify({ phrases: unique }, null, 2)}\n`, "utf8");
  return unique;
}

function fitTerminalWidth(message) {
  const cols = process.stdout.columns || 100;
  const maxWidth = Math.max(20, cols - 2);
  let width = 0;
  let out = "";
  for (const ch of message) {
    const code = ch.codePointAt(0);
    const charWidth = code > 0xff ? 2 : 1;
    if (width + charWidth > maxWidth - 1) {
      return `${out}…`;
    }
    out += ch;
    width += charWidth;
  }
  return out;
}

function createProgressWriter(io) {
  const isTty = !io?.log && Boolean(process.stdout.isTTY);
  let lastWidth = 0;

  return {
    update(message) {
      if (isTty) {
        const fitted = fitTerminalWidth(message);
        let width = 0;
        for (const ch of fitted) width += ch.codePointAt(0) > 0xff ? 2 : 1;
        const pad = width < lastWidth ? " ".repeat(lastWidth - width) : "";
        lastWidth = width;
        process.stdout.write(`\r${fitted}${pad}`);
      } else if (io?.progress) {
        io.progress(message);
      } else {
        (io?.log || console.log)(message);
      }
    },
    done(finalMessage) {
      if (isTty) {
        if (lastWidth > 0) process.stdout.write(`\r${" ".repeat(lastWidth)}\r`);
        lastWidth = 0;
      }
      if (finalMessage) (io?.log || console.log)(finalMessage);
    },
  };
}

function pct(current, total) {
  if (!total) return 100;
  return Math.round((current / total) * 100);
}

async function collectEntries(inputPaths, recursive, outDir) {
  const files = [];
  const rootDirs = [];
  const excluded = outDir && canonicalPath(outDir);

  for (const rawInput of inputPaths) {
    const resolved = path.resolve(rawInput);
    const stat = await fs.stat(resolved);
    if (stat.isFile()) {
      if (SUPPORTED_RE.test(resolved)) {
        files.push({ filePath: resolved, rootDir: path.dirname(resolved), isFromDir: false });
      }
      continue;
    }
    if (stat.isDirectory()) {
      rootDirs.push(resolved);
      const stack = [resolved];
      while (stack.length > 0) {
        const current = stack.pop();
        const entries = await fs.readdir(current, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (recursive && (!excluded || canonicalPath(full) !== excluded)) stack.push(full);
          } else if (entry.isFile() && SUPPORTED_RE.test(entry.name)) {
            files.push({ filePath: full, rootDir: resolved, isFromDir: true });
          }
        }
      }
    }
  }
  return { files, rootDirs };
}

async function collectSubdirsBottomUp(rootDirs, recursive) {
  if (!recursive) return [];
  const dirs = [];
  for (const rootDir of rootDirs) {
    const stack = [{ dir: rootDir, depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop();
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const child = path.join(dir, entry.name);
        dirs.push({ dir: child, depth: depth + 1 });
        stack.push({ dir: child, depth: depth + 1 });
      }
    }
  }
  dirs.sort((a, b) => b.depth - a.depth);
  return dirs.map((d) => d.dir);
}

async function mergeAndRemoveDir(srcDir, dstDir) {
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    try {
      await fs.access(dst);
      if (entry.isDirectory()) {
        await mergeAndRemoveDir(src, dst);
      }
    } catch {
      await fs.rename(src, dst);
    }
  }
  const remaining = await fs.readdir(srcDir);
  if (remaining.length === 0) {
    await fs.rmdir(srcDir);
  }
}

async function renameSubdirsBottomUp(rootDirs, { mode, contextualConversion, dryRun }, log, warn) {
  const subdirs = await collectSubdirsBottomUp(rootDirs, true);
  let renamed = 0;
  for (const dirPath of subdirs) {
    const base = path.basename(dirPath);
    const converted = convertPathSegment(base, mode, contextualConversion);
    if (!converted || converted === base) continue;
    const targetPath = path.join(path.dirname(dirPath), converted);
    if (canonicalPath(dirPath) === canonicalPath(targetPath)) continue;

    if (dryRun) {
      log(`[預覽] 重新命名資料夾：${dirPath} -> ${targetPath}`);
      renamed++;
      continue;
    }

    try {
      try {
        await fs.access(targetPath);
        await mergeAndRemoveDir(dirPath, targetPath);
        log(`已合併資料夾：${base} -> ${converted}`);
        renamed++;
      } catch {
        await fs.rename(dirPath, targetPath);
        log(`已重命名資料夾：${base} -> ${converted}`);
        renamed++;
      }
    } catch (err) {
      (warn || log)(`略過資料夾重命名（保留原名）：${dirPath} — ${err.message || err}`);
    }
  }
  return renamed;
}

function buildTargetPath(fileEntry, opts) {
  const outName = downloadName(path.basename(fileEntry.filePath), opts);
  if (!opts.outDir) {
    return path.join(path.dirname(fileEntry.filePath), outName);
  }
  const relDir = path.relative(fileEntry.rootDir, path.dirname(fileEntry.filePath));
  const convertedRelDir =
    relDir && opts.convertDirs
      ? relDir
          .split(path.sep)
          .map((seg) => convertPathSegment(seg, opts.mode, opts.contextualConversion) || seg)
          .join(path.sep)
      : relDir;
  return path.join(path.resolve(opts.outDir), convertedRelDir, outName);
}

let tempCounter = 0;

async function atomicWriteFile(targetPath, bytes) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  // Keep temp filename short so long Chinese paths don't exceed Windows MAX_PATH
  const tmpPath = path.join(dir, `.epubcc.${process.pid}.${++tempCounter}.tmp`);
  try {
    await fs.writeFile(tmpPath, bytes);
    const stat = await fs.stat(tmpPath);
    if (stat.size <= 0) throw new Error("輸出檔案為空");
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function promptLine(question, io) {
  if (io?.prompt) return io.prompt(question);
  if (!process.stdin.isTTY) return "";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

export function parseAdSelection(answer, candidates) {
  if (!answer || !answer.trim()) return [];
  const chosen = new Set();
  const excluded = new Set();

  for (const rawToken of answer.trim().split(/[\s,，]+/)) {
    if (!rawToken) continue;
    const token = rawToken.toLowerCase();
    if (token === "h") {
      for (const c of candidates) {
        if (c.confidence === "high") chosen.add(c.text);
      }
      continue;
    }
    const excludeMatch = token.match(/^-(\d+)(?:-(\d+))?$/);
    if (excludeMatch) {
      const a = Number(excludeMatch[1]);
      const b = excludeMatch[2] ? Number(excludeMatch[2]) : a;
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) {
        if (candidates[n - 1]) excluded.add(candidates[n - 1].text);
      }
      continue;
    }
    const range = token.match(/^(\d+)-(\d+)$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) {
        if (candidates[n - 1]) chosen.add(candidates[n - 1].text);
      }
    } else if (/^\d+$/.test(token)) {
      const n = Number(token);
      if (candidates[n - 1]) chosen.add(candidates[n - 1].text);
    }
  }

  for (const text of excluded) chosen.delete(text);
  return [...chosen];
}

export async function scanTxtPaths(inputs, outDir, log) {
  const { files } = await collectEntries(inputs, true, outDir);
  const paths = new Map();
  for (const file of files) {
    if (/\.txt$/i.test(file.filePath)) paths.set(canonicalPath(file.filePath), file);
  }
  return scanTxtEntries([...paths.values()], createProgressWriter({ log }));
}

async function scanTxtEntries(txtEntries, progress) {
  const scanner = createAdScanner();
  const total = txtEntries.length;
  for (let i = 0; i < total; i++) {
    const entry = txtEntries[i];
    const name = path.basename(entry.filePath);
    progress.update(`掃描廣告 [${i + 1}/${total}] (${pct(i + 1, total)}%)：${name}`);
    const bytes = await fs.readFile(entry.filePath);
    scanner.addFile(name, decodeTextWithInfo(bytes).text);
  }
  progress.update(`整理掃描結果（共 ${total} 個檔案）…`);
  const allCandidates = scanner.finalize();
  progress.done(`廣告掃描完成（共 ${total} 個 TXT 檔案）。`);
  return allCandidates;
}

async function selectAdsInteractive(txtEntries, savedPhrases, io, log, progress) {
  const allCandidates = await scanTxtEntries(txtEntries, progress);
  const savedSet = new Set(savedPhrases);
  const candidates = allCandidates.filter((c) => !savedSet.has(c.text));

  if (candidates.length === 0) {
    log(
      allCandidates.length > 0
        ? "偵測到的重複廣告皆已在字詞庫中。"
        : "未偵測到重複廣告或網址浮水印。",
    );
    return [];
  }

  log(`\n偵測到 ${candidates.length} 個新候選項目（不會自動移除）：`);
  candidates.forEach((c, idx) => {
    const badge = c.confidence === "high" ? "高機率" : "待確認";
    const scope = c.fileCount > 1 ? `跨 ${c.fileCount} 檔 / ${c.totalCount} 次` : `單檔 ${c.totalCount} 次`;
    log(`  [${idx + 1}] (${badge} | ${scope}) ${c.text}`);
  });
  const answer = await promptLine(
    "輸入要移除的編號（例如 1,3-5 或 h,8；h 為高機率，-編號可排除，直接 Enter 不移除）：",
    io,
  );
  return parseAdSelection(answer, candidates);
}

export async function runCli(argv, io = {}) {
  const log = io.log || ((msg) => console.log(msg));
  const warn = io.warn || ((msg) => console.warn(msg));
  const progress = createProgressWriter(io);
  const opts = parseArgs(argv);
  // TXT and EPUB inputs can share a stem. Only replace an input in place
  // when the user explicitly requested source removal.
  const reserved = new Set();
  function outputPath(candidate, source) {
    const inPlace = opts.deleteSource && canonicalPath(candidate) === canonicalPath(source);
    const taken = target => reserved.has(canonicalPath(target)) || (existsSync(target) && !(inPlace && target === candidate));
    let target = candidate;
    for (let i = 2; taken(target); i++) {
      target = candidate.slice(0, -5) + " (" + i + ").epub";
    }
    reserved.add(canonicalPath(target));
    return target;
  }

  if (opts.help || opts.inputs.length === 0) {
    log(HELP_TEXT);
    return { exitCode: opts.help ? 0 : 1, converted: 0, skipped: 0, errors: 0, renamedDirs: 0 };
  }

  const { files, rootDirs } = await collectEntries(opts.inputs, opts.recursive, opts.outDir);
  if (files.length === 0) {
    log("找不到任何 TXT 或 EPUB 檔案。");
    return { exitCode: 0, converted: 0, skipped: 0, errors: 0, renamedDirs: 0 };
  }

  // Load previously confirmed ad phrases from ads-library.json
  let savedAds = [];
  if (opts.useAdsLibrary) {
    savedAds = await loadAdsLibrary(opts.adsLibraryPath);
    if (savedAds.length > 0) {
      log(`已載入已確認移除字詞庫（${savedAds.length} 項，來源：${path.basename(opts.adsLibraryPath)}）`);
    }
  }

  // Classify EPUB files via fast OPF metadata inspection
  const workList = [];
  const unmarkedEpubs = [];
  let skipped = 0;
  const epubEntries = files.filter((e) => e.filePath.toLowerCase().endsWith(".epub"));
  let checkedEpubs = 0;

  for (const entry of files) {
    if (entry.filePath.toLowerCase().endsWith(".epub")) {
      checkedEpubs++;
      if (epubEntries.length > 5) {
        progress.update(`檢查 EPUB 標記 [${checkedEpubs}/${epubEntries.length}]…`);
      }
      const bytes = await fs.readFile(entry.filePath);
      const meta = await inspectEpubMeta(bytes);
      if (meta.markedByEpubcc && !opts.force) {
        progress.done();
        log(`跳過（已由 epubcc 轉換）：${entry.filePath}`);
        skipped++;
        continue;
      }
      unmarkedEpubs.push({ entry, meta });
    } else {
      workList.push(entry);
    }
  }
  progress.done();

  if (unmarkedEpubs.length > 0) {
    if (opts.skipEpub) {
      for (const { entry } of unmarkedEpubs) {
        log(`跳過現有 EPUB：${entry.filePath}`);
        skipped++;
      }
    } else if (opts.yes || opts.dryRun) {
      for (const { entry } of unmarkedEpubs) workList.push(entry);
    } else {
      warn(`\n發現 ${unmarkedEpubs.length} 個待確認的 EPUB 檔案：`);
      unmarkedEpubs.slice(0, 15).forEach(({ entry, meta }) => {
        const lang = meta.language ? ` [${meta.language}]` : "";
        warn(`  - ${entry.filePath}${lang}${meta.markedByEpubcc ? " [已由 epubcc 轉換]" : ""}`);
      });
      if (unmarkedEpubs.length > 15) {
        warn(`  … 以及另外 ${unmarkedEpubs.length - 15} 個 EPUB`);
      }
      const answer = (
        await promptLine("請選擇：[c] 一併轉換、[s] 略過這些 EPUB 只轉 TXT、[a] 中止 (c/s/a)：", io)
      ).toLowerCase();
      if (answer === "c") {
        for (const { entry } of unmarkedEpubs) workList.push(entry);
      } else if (answer === "s") {
        skipped += unmarkedEpubs.length;
      } else {
        log("已中止，未修改任何檔案。");
        return { exitCode: 0, converted: 0, skipped, errors: 0, renamedDirs: 0, aborted: true };
      }
    }
  }

  // Split large runs into manageable batches to keep memory bounded and save progress incrementally
  const chunkSize = opts.batchSize > 0 ? opts.batchSize : workList.length || 1;
  const batches = [];
  for (let start = 0; start < workList.length; start += chunkSize) {
    batches.push(workList.slice(start, start + chunkSize));
  }

  let converted = 0;
  let errors = 0;
  let globalIndex = 0;
  const totalWork = workList.length;

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    if (batches.length > 1) {
      log(`\n=== 第 ${b + 1}/${batches.length} 批（本批 ${batch.length} 個檔案，共 ${totalWork} 個） ===`);
    }

    // Opt-in ad scanning per batch (reuses & updates saved ads-library.json across batches)
    let newlyConfirmedAds = [];
    if (opts.scanAds) {
      const txtEntries = batch.filter((e) => e.filePath.toLowerCase().endsWith(".txt"));
      if (txtEntries.length > 0) {
        newlyConfirmedAds = await selectAdsInteractive(txtEntries, savedAds, io, log, progress);
        if (newlyConfirmedAds.length > 0) {
          log(`將移除本次新確認的 ${newlyConfirmedAds.length} 項重複文字。`);
          if (opts.useAdsLibrary && !opts.dryRun) {
            const merged = await saveAdsLibrary(opts.adsLibraryPath, [...savedAds, ...newlyConfirmedAds]);
            savedAds = merged;
            log(`已更新字詞庫：${opts.adsLibraryPath}（共 ${merged.length} 項）`);
          }
        }
      }
    }

    const removeAds = [...new Set([...savedAds, ...newlyConfirmedAds, ...(io.removeAds || [])])];

    for (let i = 0; i < batch.length; i++) {
      globalIndex++;
      const entry = batch[i];
      const targetPath = outputPath(buildTargetPath(entry, opts), entry.filePath);
      const samePath = canonicalPath(entry.filePath) === canonicalPath(targetPath);

      if (opts.dryRun) {
        const delNote = opts.deleteSource ? (samePath ? "（原地覆蓋）" : "（完成後刪除來源）") : "";
        log(`[預覽 ${globalIndex}/${totalWork}] ${entry.filePath} -> ${targetPath}${delNote}`);
        converted++;
        continue;
      }

      progress.update(
        `轉換中 [${globalIndex}/${totalWork}] (${pct(globalIndex, totalWork)}%)：${path.basename(entry.filePath)}`,
      );

      try {
        const raw = await fs.readFile(entry.filePath);
        const isTxt = entry.filePath.toLowerCase().endsWith(".txt");
        const convOptions = {
          mode: opts.mode,
          contextualConversion: opts.contextualConversion,
          punct: opts.punct,
          chapters: opts.chapters,
          removeAds,
        };
        const result = isTxt
          ? await txtToEpubWithInfo(path.basename(entry.filePath), raw, convOptions)
          : await epubToEpubWithInfo(raw, convOptions);

        let finalTargetPath = targetPath;
        try {
          await atomicWriteFile(finalTargetPath, result.bytes);
        } catch (writeErr) {
          // If converted filename fails OS path validation, fall back to original filename stem
          const fallbackName = `${path.basename(entry.filePath).replace(/\.(txt|epub)$/i, "")}.epub`;
          const fallback = path.join(path.dirname(targetPath), fallbackName);
          if (canonicalPath(fallback) !== canonicalPath(targetPath)) {
            const fallbackPath = outputPath(fallback, entry.filePath);
            await atomicWriteFile(fallbackPath, result.bytes);
            finalTargetPath = fallbackPath;
          } else {
            throw writeErr;
          }
        }

        const finalSamePath = canonicalPath(entry.filePath) === canonicalPath(finalTargetPath);
        if (opts.deleteSource && !finalSamePath) {
          const verifyStat = await fs.stat(finalTargetPath);
          if (verifyStat.size > 0) {
            await fs.unlink(entry.filePath);
          }
        }

        const info = isTxt ? `${result.encoding} · ${result.chapters} 章` : `${result.chapters} 章`;
        progress.done(`[${globalIndex}/${totalWork}] 完成：${finalTargetPath}（${info}）`);
        converted++;
      } catch (error) {
        progress.done();
        warn(`[${globalIndex}/${totalWork}] 失敗：${entry.filePath} — ${error.message || error}`);
        errors++;
      }
    }
  }

  // Convert subfolder names bottom-up when converting in-place (not --out-dir)
  let renamedDirs = 0;
  if (opts.convertDirs && !opts.outDir && rootDirs.length > 0 && opts.recursive) {
    renamedDirs = await renameSubdirsBottomUp(rootDirs, opts, log, warn);
  }

  log(`\n統計：成功 ${converted}、略過 ${skipped}、失敗 ${errors}` + (renamedDirs ? `、重命名資料夾 ${renamedDirs}` : ""));
  return { exitCode: errors > 0 ? 1 : 0, converted, skipped, errors, renamedDirs };
}
