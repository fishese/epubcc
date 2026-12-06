import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { scanBatchAds } from "./ads.js";
import { convertPathSegment, DEFAULT_MODE, downloadName } from "./convert.js";
import { epubToEpubWithInfo, inspectEpubMeta, txtToEpubWithInfo } from "./epub.js";
import { decodeTextWithInfo } from "./text-decode.js";

const SUPPORTED_RE = /\.(txt|epub)$/i;

export function parseArgs(argv) {
  const opts = {
    inputs: [],
    mode: DEFAULT_MODE,
    punct: "horizontal",
    chapters: "auto",
    recursive: true,
    deleteSource: false,
    convertDirs: true,
    outDir: "",
    scanAds: false,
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
    else if (arg === "--no-convert-dirs") opts.convertDirs = false;
    else if (arg === "--scan-ads") opts.scanAds = true;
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
  --punct <none|horizontal|vertical>  標點與排版（預設：horizontal）
  --chapters <auto|ellipsis|heading>  TXT 章節偵測（預設：auto）
  -r, --recursive               遞迴處理子資料夾（預設開啟）
  --no-recursive                只處理第一層，不進入子資料夾
  --delete-source               轉換驗證成功後刪除來源檔案
  -o, --out-dir <資料夾>        輸出到指定資料夾（保留轉換後的子目錄結構）
  --no-convert-dirs             不將子資料夾名稱轉成繁體
  --scan-ads                    先掃描 TXT 重複廣告／浮水印，經確認後才移除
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

async function collectEntries(inputPaths, recursive) {
  const files = [];
  const rootDirs = [];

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
            if (recursive) stack.push(full);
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
      // Destination already exists: if both are directories, recurse; otherwise keep existing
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

async function renameSubdirsBottomUp(rootDirs, mode, dryRun, log) {
  const subdirs = await collectSubdirsBottomUp(rootDirs, true);
  let renamed = 0;
  for (const dirPath of subdirs) {
    const base = path.basename(dirPath);
    const converted = convertPathSegment(base, mode);
    if (!converted || converted === base) continue;
    const targetPath = path.join(path.dirname(dirPath), converted);
    if (canonicalPath(dirPath) === canonicalPath(targetPath)) continue;

    if (dryRun) {
      log(`[預覽] 重新命名資料夾：${dirPath} -> ${targetPath}`);
      renamed++;
      continue;
    }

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
  }
  return renamed;
}

function buildTargetPath(fileEntry, opts) {
  const outName = downloadName(path.basename(fileEntry.filePath), opts.mode);
  if (!opts.outDir) {
    return path.join(path.dirname(fileEntry.filePath), outName);
  }
  const relDir = path.relative(fileEntry.rootDir, path.dirname(fileEntry.filePath));
  const convertedRelDir =
    relDir && opts.convertDirs
      ? relDir
          .split(path.sep)
          .map((seg) => convertPathSegment(seg, opts.mode) || seg)
          .join(path.sep)
      : relDir;
  return path.join(path.resolve(opts.outDir), convertedRelDir, outName);
}

let tempCounter = 0;

async function atomicWriteFile(targetPath, bytes) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.epubcc.tmp.${process.pid}.${++tempCounter}`;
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

async function selectAdsInteractive(txtEntries, io, log) {
  log(`正在掃描 ${txtEntries.length} 個 TXT 檔案的重複廣告／浮水印…`);
  const decoded = [];
  for (const entry of txtEntries) {
    const bytes = await fs.readFile(entry.filePath);
    decoded.push({ name: path.basename(entry.filePath), text: decodeTextWithInfo(bytes).text });
  }
  const candidates = scanBatchAds(decoded);
  if (candidates.length === 0) {
    log("未偵測到重複廣告或網址浮水印。");
    return [];
  }

  log(`\n偵測到 ${candidates.length} 個候選項目（不會自動移除）：`);
  candidates.forEach((c, idx) => {
    const badge = c.confidence === "high" ? "高機率" : "待確認";
    const scope = c.fileCount > 1 ? `跨 ${c.fileCount} 檔 / ${c.totalCount} 次` : `單檔 ${c.totalCount} 次`;
    log(`  [${idx + 1}] (${badge} | ${scope}) ${c.text}`);
  });
  const answer = await promptLine(
    "輸入要移除的編號（例如 1,3-5，輸入 h 全選高機率，直接 Enter 不移除）：",
    io,
  );
  if (!answer) return [];
  if (answer.toLowerCase() === "h") {
    return candidates.filter((c) => c.confidence === "high").map((c) => c.text);
  }
  const chosen = new Set();
  for (const token of answer.split(/[\s,，]+/)) {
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
  return [...chosen];
}

export async function runCli(argv, io = {}) {
  const log = io.log || ((msg) => console.log(msg));
  const warn = io.warn || ((msg) => console.warn(msg));
  const opts = parseArgs(argv);

  if (opts.help || opts.inputs.length === 0) {
    log(HELP_TEXT);
    return { exitCode: opts.help ? 0 : 1, converted: 0, skipped: 0, errors: 0, renamedDirs: 0 };
  }

  const { files, rootDirs } = await collectEntries(opts.inputs, opts.recursive);
  if (files.length === 0) {
    log("找不到任何 TXT 或 EPUB 檔案。");
    return { exitCode: 0, converted: 0, skipped: 0, errors: 0, renamedDirs: 0 };
  }

  // Classify EPUB files via fast OPF metadata inspection
  const workList = [];
  const unmarkedEpubs = [];
  let skipped = 0;

  for (const entry of files) {
    if (entry.filePath.toLowerCase().endsWith(".epub")) {
      const bytes = await fs.readFile(entry.filePath);
      const meta = await inspectEpubMeta(bytes);
      if (meta.markedByEpubcc && !opts.force) {
        log(`跳過（已由 epubcc 轉換）：${entry.filePath}`);
        skipped++;
        continue;
      }
      unmarkedEpubs.push({ entry, meta });
    } else {
      workList.push(entry);
    }
  }

  if (unmarkedEpubs.length > 0) {
    if (opts.skipEpub) {
      for (const { entry } of unmarkedEpubs) {
        log(`跳過現有 EPUB：${entry.filePath}`);
        skipped++;
      }
    } else if (opts.yes || opts.dryRun) {
      for (const { entry } of unmarkedEpubs) workList.push(entry);
    } else {
      warn(`\n發現 ${unmarkedEpubs.length} 個未含 epubcc 標記的 EPUB 檔案：`);
      unmarkedEpubs.slice(0, 15).forEach(({ entry, meta }) => {
        const lang = meta.language ? ` [${meta.language}]` : "";
        warn(`  - ${entry.filePath}${lang}`);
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

  // Opt-in ad scanning for TXT files
  let removeAds = [];
  if (opts.scanAds) {
    const txtEntries = workList.filter((e) => e.filePath.toLowerCase().endsWith(".txt"));
    if (txtEntries.length > 0) {
      removeAds = await selectAdsInteractive(txtEntries, io, log);
      if (removeAds.length > 0) {
        log(`將移除已勾選的 ${removeAds.length} 項重複文字。`);
      }
    }
  }

  let converted = 0;
  let errors = 0;

  for (const entry of workList) {
    const targetPath = buildTargetPath(entry, opts);
    const samePath = canonicalPath(entry.filePath) === canonicalPath(targetPath);

    if (opts.dryRun) {
      const delNote = opts.deleteSource ? (samePath ? "（原地覆蓋）" : "（完成後刪除來源）") : "";
      log(`[預覽] ${entry.filePath} -> ${targetPath}${delNote}`);
      converted++;
      continue;
    }

    try {
      const raw = await fs.readFile(entry.filePath);
      const isTxt = entry.filePath.toLowerCase().endsWith(".txt");
      const convOptions = {
        mode: opts.mode,
        punct: opts.punct,
        chapters: opts.chapters,
        removeAds,
      };
      const result = isTxt
        ? await txtToEpubWithInfo(path.basename(entry.filePath), raw, convOptions)
        : await epubToEpubWithInfo(raw, convOptions);

      await atomicWriteFile(targetPath, result.bytes);

      if (opts.deleteSource && !samePath) {
        // Double-check target exists and is non-empty before unlinking source
        const verifyStat = await fs.stat(targetPath);
        if (verifyStat.size > 0) {
          await fs.unlink(entry.filePath);
        }
      }

      const info = isTxt ? `${result.encoding} · ${result.chapters} 章` : `${result.chapters} 章`;
      log(`完成：${targetPath}（${info}）`);
      converted++;
    } catch (error) {
      warn(`失敗：${entry.filePath} — ${error.message || error}`);
      errors++;
    }
  }

  // Convert subfolder names bottom-up when converting in-place (not --out-dir)
  let renamedDirs = 0;
  if (opts.convertDirs && !opts.outDir && rootDirs.length > 0 && opts.recursive) {
    renamedDirs = await renameSubdirsBottomUp(rootDirs, opts.mode, opts.dryRun, log);
  }

  log(`\n統計：成功 ${converted}、略過 ${skipped}、失敗 ${errors}` + (renamedDirs ? `、重命名資料夾 ${renamedDirs}` : ""));
  return { exitCode: errors > 0 ? 1 : 0, converted, skipped, errors, renamedDirs };
}
