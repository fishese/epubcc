# epubcc

Browser and local CLI tool that converts TXT and EPUB files to Traditional Chinese EPUBs. Everything runs locally — files are never uploaded.

Phrase conversion uses [OpenCC](https://github.com/BYVoid/OpenCC), so 后来 becomes 後來 and 王后 stays 王后.

## Conversion modes

- **`hk` (default):** 香港繁體（保留用詞） — keeps `吃`, preserves Mainland vocabulary, HK glyph standard.
- **`tw`:** 台灣正體（保留用詞） — keeps `吃`, preserves Mainland vocabulary, Taiwan glyph standard.
- **`twp`:** 台灣繁體（轉換用詞） — Taiwan glyph standard plus Taiwan vocabulary/idioms.
- **`t`:** 繁體（保留用詞，傳統字形如喫） — OpenCC orthodox Traditional forms.

## Supported TXT encodings

UTF-8, UTF-16 (LE/BE), and UTF-32 (LE/BE), with or without a byte-order mark. GB2312, GBK, and GB18030 are decoded as GB18030; Big5 (including HKSCS) is detected automatically when bytes are not valid UTF-8.

## TXT chapters

- A line of thirty ellipsis characters (`…`), with the chapter title on the next line.
- Or a heading line beginning with `第…章` / `回` / `節` / `卷` / `部` / `集` / `篇` / `話` / `幕`, or standalone `楔子`, `序章`, `尾聲`, `番外`, `後記`.

## Opt-in ad / watermark scanning

- **Web UI:** Click **掃描重複廣告（TXT）** to scan queued TXT files for within-file and cross-batch repeated ads/watermarks (such as `站名 www.site.com` or shared site headers). Nothing is removed automatically — only checked items are stripped.
- **CLI:** Pass `--scan-ads` to interactively select candidates before converting.

## Local CLI (recursive folder conversion)

```sh
# Preview conversion, folder renames, and source deletion without modifying files
node bin/epubcc.js "D:\Novels" --delete-source --dry-run

# Convert recursively in-place, rename subfolders to Traditional Chinese, and delete sources
node bin/epubcc.js "D:\Novels" --mode hk --punct horizontal --delete-source

# Or on Windows PowerShell / CMD with UTF-8 console output:
.\epubcc.cmd "D:\Novels" --mode tw --punct vertical --delete-source
```

- Already-converted EPUBs are stamped with internal OPF metadata (`epubcc:version`) and automatically skipped on future runs without modifying filenames.
- Existing unmarked `.epub` files trigger a warning prompt (`convert` / `skip` / `abort`) unless `--yes` or `--skip-epub` is passed.

## Run locally

```sh
npm install
npm test
npm run dev
npm run build
```

## Site

Published with GitHub Pages from the `main` branch build.
