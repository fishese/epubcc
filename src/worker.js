import { createAdScanner } from "./ads.js";
import { downloadName } from "./convert.js";
import { epubToEpubWithInfo, txtToEpubWithInfo } from "./epub.js";
import { decodeTextWithInfo } from "./text-decode.js";

self.addEventListener("message", async (event) => {
  const { id, type } = event.data;
  try {
    if (type === "scan-ads") {
      const scanner = createAdScanner();
      const files = event.data.files;
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        self.postMessage({ id, type: "progress", current: i + 1, total: files.length, name: file.name });
        const { text } = decodeTextWithInfo(new Uint8Array(file.bytes));
        scanner.addFile(file.name, text);
      }
      const candidates = scanner.finalize();
      self.postMessage({ id, ok: true, candidates });
      return;
    }

    if (type === "convert") {
      const { filename, bytes, options } = event.data;
      const input = new Uint8Array(bytes);
      const isTxt = filename.toLowerCase().endsWith(".txt");
      const result = isTxt
        ? await txtToEpubWithInfo(filename, input, options)
        : await epubToEpubWithInfo(input, options);
      const name = downloadName(filename, options.mode, options.contextualConversion);
      const buffer = result.bytes.buffer.slice(
        result.bytes.byteOffset,
        result.bytes.byteOffset + result.bytes.byteLength,
      );
      self.postMessage(
        {
          id,
          ok: true,
          name,
          bytes: buffer,
          info: {
            encoding: result.encoding || "EPUB",
            chapters: result.chapters,
            title: result.title,
            author: result.author || "",
          },
        },
        [buffer],
      );
    }
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
});
