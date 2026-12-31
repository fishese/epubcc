import { mkdir } from "node:fs/promises";
import path from "node:path";
import { runCli, scanTxtPaths } from "../src/cli.js";
import { convertText, MODES } from "../src/convert.js";

// One UTF-8 line per field. Windows paths cannot contain line breaks.
// Never parse arbitrary GUI text as command-line switches.
export async function convertBatch(request, log = console.log, { scan = false, removeAds = [] } = {}) {
  const [mode, punct, chapters, context, filenames, parent, ...inputs] = request.split(/\r?\n/);
  const files = inputs.filter(Boolean);
  if (!MODES.some(m => m.value === mode) || !["horizontal", "vertical", "none"].includes(punct)
    || !["auto", "heading", "ellipsis"].includes(chapters) || !["on", "off"].includes(context)
    || !["on", "off"].includes(filenames)
    || !parent || !path.isAbsolute(parent) || !files.length || !files.every(f => path.isAbsolute(f))) {
    throw new Error("請選擇來源檔案和輸出位置。");
  }
  const output = path.join(parent, "epubcc");
  if (scan) return scanTxtPaths(files, output, log);
  if (!Array.isArray(removeAds) || !removeAds.every(text => typeof text === "string" && text.trim())) {
    throw new Error("移除字詞格式錯誤。");
  }
  if (context === "on") {
    const ok = convertText("叛乱发生，那只能是这样了。", mode) === "叛亂發生，那只能是這樣了。";
    log(ok ? "中文分詞測試通過" : "注意：中文分詞測試未通過，部分多義字可能轉換錯誤。");
  }
  await mkdir(output, { recursive: true });
  log("輸出：" + output);
  const result = await runCli([
    "--mode", mode, "--punct", punct, "--chapters", chapters,
    context === "on" ? "--contextual-conversion" : "--no-contextual-conversion",
    ...(filenames === "on" ? ["--convert-filenames"] : []),
    "--no-ads-library", "--yes", "--out-dir", output, ...files,
  ], { log, warn: log, removeAds });
  return { ...result, output };
}
