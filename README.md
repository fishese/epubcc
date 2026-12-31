# epubcc

Browser, Windows desktop and local CLI tool that converts TXT and EPUB files to Traditional Chinese EPUBs. Everything runs locally — files are never uploaded.

Phrase conversion uses [OpenCC](https://github.com/BYVoid/OpenCC), so 后来 becomes 後來 and 王后 stays 王后.

## Conversion modes

- **`hk` (default):** 香港繁體（保留用詞） — keeps `吃`, preserves Mainland vocabulary, HK glyph standard.
- **`tw`:** 台灣正體（保留用詞） — keeps `吃`, preserves Mainland vocabulary, Taiwan glyph standard.
- **`twp`:** 台灣繁體（轉換用詞） — Taiwan glyph standard plus Taiwan vocabulary/idioms.
- **`t`:** 通用繁體（保留用詞，採用常見字形） — generic Traditional with the original vocabulary.

Generic mode prefers 吃、為、眾、偽、才、唇、秘、核、皂 in OpenCC character and phrase entries. This preserves historical characters already present in the source. For example, 我吃饭去喫茶店 becomes 我吃飯去喫茶店. The names 吃茶小舖 and 纯吃茶 still use 喫茶. Other generic conventions such as 麪條 remain in place.

All four modes protect 是不是只有 and 不是只有 by default. A classifier still works in 那是只猫 → 那是隻貓.

## Experimental word boundaries

Word boundaries are **on by default** in all four modes. Uncheck **使用中文分詞改善繁簡轉換（實驗性）** in the browser or Windows app, or pass `--no-contextual-conversion` on the CLI to opt out. The positive `--contextual-conversion` flag still works. The browser remembers your choice locally, including a previously saved opt-out. It applies to book text, titles, author metadata, navigation and any names you choose to convert.

When OpenCC phrases overlap, local Chinese word segmentation can help choose a reading, for example 叛亂發生 instead of 叛亂髮生. It can still misread ambiguous prose and adds processing time. Results depend on the runtime’s `Intl.Segmenter`. If it cannot segment 中国 as a word, overlap correction is skipped. Corrections require matching input and output lengths. In `twp`, a length-changing term such as 互联网 → 網際網路 only disqualifies its own line. Segmentation cannot see across separate XHTML text nodes. The separate 家什么 → 家什麼 rule works without segmentation and keeps genuine 家什 → 傢什.

## Output filenames

The browser, Windows app and CLI keep the original filename by default, with an `.epub` extension and unsafe characters removed. The book title and text still convert. Select **將輸出檔名轉為繁體** or pass `--convert-filenames` to convert the name with the same mode and word boundaries. The browser saves this preference. CLI subfolder conversion is independent and remains on unless you pass `--no-convert-dirs`.

## Windows desktop (Windows 10 and 11, x64)

[Windows download and instructions](https://epubcc.fishese.cc/windows/) · [Download portable ZIP](https://github.com/fishese/epubcc/releases/download/v1.3.0/epubcc-win-x64.zip)

Extract **epubcc-win-x64.zip** to a folder and double-click **epubcc.exe**. Keep `epubcc.exe.config` and the `runtime` folder next to the executable. The app includes Node.js 24 with ICU and checks a Chinese phrase before each batch when segmentation is on. No browser, Node installation or network connection is needed to convert books.

1. Drag in TXT files, EPUB files or folders. When the list already has items, choose **加入清單** (add), **取代清單** (replace) or **取消** (cancel). **清空清單** clears the queue without deleting any files.
2. Choose the conversion mode, punctuation, chapter detection and output location.
3. Click **開始轉換**, then **開啟輸出資料夾**. Each batch goes into the same `epubcc` subfolder under the selected location. Existing results are preserved and duplicate names receive a number. Recursive scans skip this output subfolder.

For sharp text at different monitor scales, keep the bundled configuration file with the executable. Per-monitor V2 scaling requires Windows 10 version 1703 or later and .NET Framework 4.7 or later.

The desktop app leaves originals alone, processes unmarked EPUBs without a separate prompt and skips marked EPUBs. Use the CLI for forced reconversion.

To build the portable ZIP on Windows, install official x64 Node.js 24, run `npm ci`, then `npm run build:windows`. The build uses the Windows .NET Framework compiler and fetches the matching Node license once if it is missing. The ZIP is written to `release/epubcc-win-x64.zip`.

## Supported TXT encodings

UTF-8, UTF-16 (LE/BE), and UTF-32 (LE/BE), with or without a byte-order mark. GB2312, GBK, and GB18030 are decoded as GB18030; Big5 (including HKSCS) is detected automatically when bytes are not valid UTF-8.

## TXT chapters

- A line of thirty ellipsis characters (`…`), with the chapter title on the next line.
- Or a heading line beginning with `第…章` / `回` / `節` / `卷` / `部` / `集` / `篇` / `話` / `幕`, or standalone `楔子`, `序章`, `尾聲`, `番外`, `後記`.

## Opt-in ad / watermark scanning

- **Web UI:** Click **掃描重複廣告（TXT）** to scan queued TXT files for within-file and cross-batch repeated ads/watermarks (such as `站名 www.site.com` or shared site headers). Nothing is removed automatically — only checked items are stripped.
- **Windows:** Click **掃描重複廣告／浮水印（TXT）**. Review the context, check candidates or add phrases manually, then click **套用至本批**. Changing the input list clears the selection. To reuse phrases, click **複製到下方** and **儲存字詞庫到本機**. The library stays in `%LOCALAPPDATA%\epubcc\phrases.txt`. Check **本批次也移除下方字詞** to apply it to a batch.
- **CLI:** Use `--scan-ads` and enter `1,3-5` for specific candidates or `h` for all high-confidence items. Enter alone adds no new removals. Saved CLI phrases apply automatically unless you use `--no-ads-library`. The CLI library is separate from Windows and browser preferences.

## Local CLI (recursive folder conversion)

[Download Windows CLI (x64)](https://github.com/fishese/epubcc/releases/download/v1.3.0/epubcc-cli-win-x64.zip) · [PowerShell and CMD examples](https://epubcc.fishese.cc/windows/#cli)

Extract the entire ZIP and open a terminal beside `epubcc.cmd`. The portable CLI includes its own runtime. Use `.\epubcc.cmd --help` to see the options. Build it from source with `npm run build:windows -- --cli`.

Use a separate output directory to keep results together. The CLI numbers conflicting names by default. With `--delete-source`, an EPUB can be replaced in place.

```sh
# Preview a recursive conversion, then write to a separate folder
.\epubcc.cmd "D:\Novels" -o "D:\Converted" --dry-run
.\epubcc.cmd "D:\Novels" -o "D:\Converted" --mode tw --punct vertical

# Convert filenames as well, keeping the original subfolder names
.\epubcc.cmd "D:\Novels" --convert-filenames --no-convert-dirs -o "D:\Named"

# Review repeated TXT ads and watermarks for this run only
.\epubcc.cmd ".\原書" --scan-ads --skip-epub --no-ads-library -o ".\去廣告版"

# Reuse a CLI phrase library and save newly confirmed removals
.\epubcc.cmd ".\原書" --scan-ads --skip-epub --ads-library ".\字詞庫.json" -o ".\去廣告版"

# From the source checkout with Node.js
node bin/epubcc.js "D:\Novels" --mode hk -o "D:\ConvertedHK"
```

- The CLI stamps converted EPUBs with internal OPF metadata (`epubcc:version`). Marked books are automatically skipped on future runs without modifying filenames.
- Existing unmarked `.epub` files trigger a warning prompt (`convert` / `skip` / `abort`) unless `--yes` or `--skip-epub` is passed.

## Reconvert older books

For best results, open the original Simplified TXT or EPUB again in the browser, or write a fresh copy to a separate directory with the CLI.

```sh
node bin/epubcc.js "original.txt" --mode t --contextual-conversion --out-dir "updated"
```

If only a marked EPUB remains, use `--force` with a separate output directory. The normal EPUB confirmation still applies. Changing the version or enabling the experiment alone does not bypass the CLI safeguard. Historical forms and incorrect readings already written by an earlier conversion may remain because the original Simplified characters are no longer available.

## Run locally

```sh
npm install
npm test
npm run dev
npm run build
```

## Site

The [web converter](https://epubcc.fishese.cc/) is published from `main` through GitHub Pages. The [original project URL](https://fishese.github.io/epubcc/) redirects to the custom domain. Keep build assets, manifest paths and service worker registration relative so the same build can run at either location.
