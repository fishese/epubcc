import JSZip from "jszip";
import { stripAds } from "./ads.js";
import { splitChapters } from "./chapters.js";
import { convertText, DEFAULT_MODE } from "./convert.js";
import { horizontalPunct, HORIZONTAL_CSS, verticalParts, verticalPunct, VERTICAL_CSS } from "./punct.js";
import { decodeTextWithInfo } from "./text-decode.js";

const SKIP = new Set(["script", "style", "code", "pre", "rt", "rp"]);
const EPUBCC_PREFIX = "epubcc: https://github.com/epubcc#";
export const EPUBCC_VERSION = "1.1";
const ALREADY_COMPRESSED = /\.(?:jpe?g|png|gif|webp|avif|woff2?|mp3|mp4|m4a|ogg|zip)$/i;
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

let cachedLinkedom = null;

async function getDomTools() {
  if (typeof globalThis.DOMParser !== "undefined" && typeof globalThis.XMLSerializer !== "undefined") {
    return {
      parseXml: (str, type) => new globalThis.DOMParser().parseFromString(str, type),
      serializeXml: (doc) => new globalThis.XMLSerializer().serializeToString(doc),
      isNative: true,
    };
  }
  if (!cachedLinkedom) {
    cachedLinkedom = await import("linkedom");
  }
  const { DOMParser } = cachedLinkedom;
  return {
    parseXml: (str, type) => new DOMParser().parseFromString(str, type),
    serializeXml: (doc) => doc.toString(),
    isNative: false,
  };
}

function stripInvalidXml(value) {
  return String(value ?? "").replace(INVALID_XML_CHARS, "");
}

function escapeXml(value) {
  return stripInvalidXml(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function applyPunct(text, punct) {
  if (punct === "horizontal") return horizontalPunct(text);
  if (punct === "vertical") return verticalPunct(text);
  return text;
}

function transform(text, options, punct) {
  return applyPunct(convertText(text, options.mode, options.contextualConversion), punct);
}

function inlineHtml(text, punct) {
  const source = punct === "vertical" ? verticalParts(text) : [{ text }];
  return source
    .map((part) => {
      const html = escapeXml(part.text).replaceAll("\n", "<br/>");
      return part.upright ? `<span class="lat1">${html}</span>` : html;
    })
    .join("");
}

function paragraphs(body, punct) {
  const lines = body
    .split(/\n+/)
    .map((line) => line.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ""))
    .filter(Boolean);
  if (lines.length === 0) return "<p></p>";
  return lines.map((line) => `<p>${inlineHtml(line, punct)}</p>`).join("\n");
}

function page(title, bodyHtml, punct, { isNav = false } = {}) {
  const css =
    punct === "vertical"
      ? `<style type="text/css">${VERTICAL_CSS}</style>`
      : isNav
        ? ""
        : `<style type="text/css">${HORIZONTAL_CSS}</style>`;
  const heading = isNav ? escapeXml(title) : inlineHtml(title, punct);
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-Hant" lang="zh-Hant">
<head><title>${escapeXml(title)}</title>${css}</head>
<body>
<h1>${heading}</h1>
${bodyHtml}
</body>
</html>`;
}

export function extractBookMeta(filename, text) {
  let baseTitle = filename.replace(/\.txt$/i, "").trim() || "未命名";
  let author = "";

  // Check filename pattern: "《書名》作者：XXX" or "書名 作者：XXX"
  const fnAuthor = baseTitle.match(/^(.*?)\s*作者[:：]\s*(.+)$/);
  if (fnAuthor) {
    const candidateTitle = fnAuthor[1].replace(/^[《【\[]|[》】\]]$/g, "").trim();
    if (candidateTitle) baseTitle = candidateTitle;
    author = fnAuthor[2].trim();
  }

  // Scan opening lines for explicit 書名 / 作者 headers if author not yet found
  if (!author && text) {
    const headLines = text
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/, 40)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 20);
    for (const line of headLines) {
      if (!author) {
        const m = line.match(/^作者[:：]\s*(.{1,40})$/);
        if (m) author = m[1].trim();
      }
    }
  }

  return { title: baseTitle, author };
}

export async function txtToEpubWithInfo(filename, bytes, options = {}) {
  const mode = options.mode || DEFAULT_MODE;
  const punct = options.punct || "horizontal";
  const { text: decoded, encoding } = decodeTextWithInfo(bytes);
  const cleaned = options.removeAds?.length ? stripAds(decoded, options.removeAds) : decoded;
  const { title: rawTitle, author: rawAuthor } = extractBookMeta(filename, cleaned);
  const chapters = splitChapters(cleaned, rawTitle, options.chapters || "auto").map((chapter) => ({
    title: transform(chapter.title, options, punct),
    html: paragraphs(transform(chapter.body, options, punct), punct),
  }));
  const title = transform(rawTitle, options, punct);
  const author = rawAuthor ? convertText(rawAuthor, mode, options.contextualConversion) : "";
  const epubBytes = await packEpub(title, author, chapters, punct, mode);
  return {
    bytes: epubBytes,
    encoding,
    chapters: chapters.length,
    title,
    author,
  };
}

export async function txtToEpub(filename, bytes, options = {}) {
  const result = await txtToEpubWithInfo(filename, bytes, options);
  return result.bytes;
}

function localTagName(el) {
  const raw = el.localName || el.tagName || "";
  const idx = raw.indexOf(":");
  return (idx === -1 ? raw : raw.slice(idx + 1)).toLowerCase();
}

function elementsByLocalName(root, target) {
  const want = target.toLowerCase();
  const out = [];
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 1 && localTagName(node) === want) out.push(node);
    if (node.childNodes) {
      for (const child of node.childNodes) visit(child);
    }
  };
  visit(root);
  return out;
}

function resolveZipPath(baseDir, href) {
  const cleanHref = href.split("#")[0].split("?")[0];
  const combined = (baseDir + cleanHref).replace(/\\/g, "/");
  const segments = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      segments.pop();
    } else {
      try {
        segments.push(decodeURIComponent(part));
      } catch {
        segments.push(part);
      }
    }
  }
  return segments.join("/");
}

/**
 * Fast inspection of an EPUB's OPF metadata without decompressing chapters.
 */
export async function inspectEpubMeta(bytes) {
  try {
    const zip = await JSZip.loadAsync(bytes);
    if (zip.file("META-INF/encryption.xml")) {
      return { valid: true, encrypted: true, markedByEpubcc: false, mode: "", language: "", title: "" };
    }
    const container = await zip.file("META-INF/container.xml")?.async("string");
    if (!container) {
      return { valid: false, encrypted: false, markedByEpubcc: false, mode: "", language: "", title: "" };
    }
    const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
    if (!opfPath) {
      return { valid: false, encrypted: false, markedByEpubcc: false, mode: "", language: "", title: "" };
    }
    const opf = await zip.file(opfPath)?.async("string");
    if (!opf) {
      return { valid: false, encrypted: false, markedByEpubcc: false, mode: "", language: "", title: "" };
    }
    const markedByEpubcc =
      /property="epubcc:version"/i.test(opf) || /name="epubcc:version"/i.test(opf);
    const modeMatch =
      opf.match(/property="epubcc:mode"[^>]*>([^<]+)</i) ||
      opf.match(/name="epubcc:mode"[^>]*content="([^"]+)"/i);
    const langMatch = opf.match(/<(?:[\w-]+:)?language[^>]*>([^<]+)</i);
    const titleMatch = opf.match(/<(?:[\w-]+:)?title[^>]*>([^<]+)</i);
    return {
      valid: true,
      encrypted: false,
      markedByEpubcc,
      mode: modeMatch?.[1]?.trim() || "",
      language: langMatch?.[1]?.trim() || "",
      title: titleMatch?.[1]?.trim() || "",
    };
  } catch {
    return { valid: false, encrypted: false, markedByEpubcc: false, mode: "", language: "", title: "" };
  }
}

function stampOpfMetadata(doc, mode) {
  const pkg = elementsByLocalName(doc, "package")[0];
  const metadata = elementsByLocalName(doc, "metadata")[0];
  if (!pkg || !metadata) return;

  const version = pkg.getAttribute("version") || "3.0";
  const isEpub3 = version.trim().startsWith("3");

  // Remove any previous epubcc markers before stamping
  for (const meta of elementsByLocalName(metadata, "meta")) {
    const prop = meta.getAttribute("property") || "";
    const name = meta.getAttribute("name") || "";
    if (prop.startsWith("epubcc:") || name.startsWith("epubcc:")) {
      meta.parentNode?.removeChild(meta);
    }
  }

  if (isEpub3) {
    const existingPrefix = pkg.getAttribute("prefix") || "";
    if (!existingPrefix.includes("epubcc:")) {
      pkg.setAttribute("prefix", existingPrefix ? `${existingPrefix} ${EPUBCC_PREFIX}` : EPUBCC_PREFIX);
    }
    const vEl = doc.createElement("meta");
    vEl.setAttribute("property", "epubcc:version");
    vEl.textContent = EPUBCC_VERSION;
    const mEl = doc.createElement("meta");
    mEl.setAttribute("property", "epubcc:mode");
    mEl.textContent = mode;
    metadata.appendChild(vEl);
    metadata.appendChild(mEl);
  } else {
    const vEl = doc.createElement("meta");
    vEl.setAttribute("name", "epubcc:version");
    vEl.setAttribute("content", EPUBCC_VERSION);
    const mEl = doc.createElement("meta");
    mEl.setAttribute("name", "epubcc:mode");
    mEl.setAttribute("content", mode);
    metadata.appendChild(vEl);
    metadata.appendChild(mEl);
  }
}

export async function epubToEpubWithInfo(bytes, options = {}) {
  const mode = options.mode || DEFAULT_MODE;
  const punct = options.punct || "horizontal";
  const opts = { ...options, mode, punct };

  const zip = await JSZip.loadAsync(bytes);
  if (zip.file("META-INF/encryption.xml")) throw new Error("加密的 EPUB 不能轉換");
  const container = await zip.file("META-INF/container.xml")?.async("string");
  if (!container) throw new Error("不是 EPUB");
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error("找不到 OPF");
  const opf = await zip.file(opfPath)?.async("string");
  if (!opf) throw new Error("找不到 OPF");

  const dom = await getDomTools();
  const doc = dom.parseXml(opf, "application/xml");
  const manifest = new Map();
  const navPaths = new Set();
  const ncxPaths = new Set();
  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";

  for (const item of elementsByLocalName(doc, "item")) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    const mediaType = (item.getAttribute("media-type") || "").toLowerCase();
    const props = (item.getAttribute("properties") || "").split(/\s+/);
    if (id && href) manifest.set(id, { href, mediaType });
    if (href && props.includes("nav")) {
      navPaths.add(resolveZipPath(base, href));
    }
    if (href && mediaType === "application/x-dtbncx+xml") {
      ncxPaths.add(resolveZipPath(base, href));
    }
  }

  const convertedHtmlPaths = new Set();
  const modifiedFiles = new Map();
  let chapterCount = 0;

  // Convert spine items (deduplicated for #fragment references)
  for (const ref of elementsByLocalName(doc, "itemref")) {
    const entry = manifest.get(ref.getAttribute("idref"));
    if (!entry) continue;
    const path = resolveZipPath(base, entry.href);
    if (convertedHtmlPaths.has(path)) continue;
    const file = zip.file(path);
    if (!file) continue;
    convertedHtmlPaths.add(path);
    chapterCount++;
    const html = await file.async("string");
    modifiedFiles.set(path, convertHtml(html, opts, dom));
  }

  // Convert EPUB 3 nav documents that are not in <spine>
  for (const path of navPaths) {
    if (convertedHtmlPaths.has(path)) continue;
    const file = zip.file(path);
    if (!file) continue;
    convertedHtmlPaths.add(path);
    const html = await file.async("string");
    modifiedFiles.set(path, convertHtml(html, opts, dom));
  }

  // Convert EPUB 2 NCX Table of Contents files
  for (const path of ncxPaths) {
    const file = zip.file(path);
    if (!file) continue;
    const ncx = await file.async("string");
    modifiedFiles.set(path, convertNcx(ncx, opts, dom));
  }

  if (punct === "vertical") {
    for (const spine of elementsByLocalName(doc, "spine")) {
      spine.setAttribute("page-progression-direction", "rtl");
    }
  }

  for (const el of elementsByLocalName(doc, "language")) {
    el.textContent = "zh-Hant";
  }

  let title = "";
  for (const tag of ["title", "creator", "description"]) {
    for (const el of elementsByLocalName(doc, tag)) {
      el.textContent = transform(el.textContent || "", options, punct === "vertical" ? "none" : punct);
      if (tag === "title" && !title) title = el.textContent;
    }
  }

  stampOpfMetadata(doc, mode);
  modifiedFiles.set(opfPath, dom.serializeXml(doc));

  // Rebuild archive cleanly so `mimetype` is guaranteed first & uncompressed (STORE)
  const outZip = new JSZip();
  outZip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || name === "mimetype") continue;
    if (modifiedFiles.has(name)) {
      outZip.file(name, modifiedFiles.get(name), {
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });
    } else {
      const raw = await entry.async("uint8array");
      const store = ALREADY_COMPRESSED.test(name);
      outZip.file(
        name,
        raw,
        store ? { compression: "STORE" } : { compression: "DEFLATE", compressionOptions: { level: 6 } },
      );
    }
  }

  const outBytes = await outZip.generateAsync({
    type: "uint8array",
    mimeType: "application/epub+zip",
  });
  return { bytes: outBytes, chapters: chapterCount, title };
}

export async function epubToEpub(bytes, options = {}) {
  const result = await epubToEpubWithInfo(bytes, options);
  return result.bytes;
}

function convertNcx(ncx, options, dom) {
  const doc = dom.parseXml(ncx, "application/xml");
  const labelPunct = options.punct === "vertical" ? "none" : options.punct;
  for (const textEl of elementsByLocalName(doc, "text")) {
    textEl.textContent = transform(textEl.textContent || "", options, labelPunct);
  }
  return dom.serializeXml(doc);
}

function convertHtml(html, options, dom) {
  let root = dom.parseXml(html, "application/xhtml+xml");
  if (dom.isNative && root.querySelector("parsererror")) {
    root = dom.parseXml(html, "text/html");
  }
  const body = elementsByLocalName(root, "body")[0] || root.documentElement;
  walk(body, options);

  // Also convert <title> inside <head>
  const labelPunct = options.punct === "vertical" ? "none" : options.punct;
  for (const titleEl of elementsByLocalName(root, "title")) {
    titleEl.textContent = transform(titleEl.textContent || "", options, labelPunct);
  }

  if (options.punct === "vertical") {
    const head = elementsByLocalName(root, "head")[0] || root.documentElement;
    const style = root.createElement("style");
    style.setAttribute("type", "text/css");
    style.textContent = VERTICAL_CSS;
    head.appendChild(style);
  }
  const htmlEl = elementsByLocalName(root, "html")[0] || root.documentElement;
  if (htmlEl && typeof htmlEl.setAttribute === "function") {
    htmlEl.setAttribute("lang", "zh-Hant");
    htmlEl.setAttribute("xml:lang", "zh-Hant");
  }
  return dom.serializeXml(root);
}

function plainLabel(node) {
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (parent.nodeType === 1) {
      const name = localTagName(parent);
      if (name === "nav" || name === "title") return true;
    }
  }
  return false;
}

function walk(node, options) {
  if (!node) return;
  if (node.nodeType === 1 && SKIP.has(localTagName(node))) return;
  if (node.nodeType === 3) {
    const isPlain = plainLabel(node);
    const punct = isPlain && options.punct === "vertical" ? "none" : options.punct;
    const value = transform(node.nodeValue || "", options, punct);
    if (options.punct !== "vertical" || isPlain) {
      node.nodeValue = value;
      return;
    }
    const parent = node.parentNode;
    if (!parent) {
      node.nodeValue = value;
      return;
    }
    const owner = node.ownerDocument;
    const frag = owner.createDocumentFragment();
    for (const part of verticalParts(value)) {
      const text = owner.createTextNode(part.text);
      if (!part.upright) {
        frag.appendChild(text);
        continue;
      }
      const span =
        typeof owner.createElementNS === "function" && parent.namespaceURI
          ? owner.createElementNS(parent.namespaceURI, "span")
          : owner.createElement("span");
      span.setAttribute("class", "lat1");
      span.appendChild(text);
      frag.appendChild(span);
    }
    parent.replaceChild(frag, node);
    return;
  }
  if (node.childNodes) {
    for (const child of [...node.childNodes]) walk(child, options);
  }
}

async function packEpub(title, author, chapters, punct, mode) {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  const manifest = [`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`];
  const spine = [];
  const navItems = [];
  chapters.forEach((chapter, index) => {
    const id = `c${index + 1}`;
    const href = `${id}.xhtml`;
    zip.file(`OEBPS/${href}`, page(chapter.title, chapter.html, punct));
    manifest.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${id}"/>`);
    navItems.push(`<li><a href="${href}">${escapeXml(chapter.title)}</a></li>`);
  });
  zip.file(
    "OEBPS/nav.xhtml",
    page(
      "目錄",
      `<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><ol>${navItems.join("")}</ol></nav>`,
      punct,
      { isNav: true },
    ),
  );
  // The nav file is the reader menu. It is not a chapter: a menu of number-only
  // titles would otherwise be the first pages, ahead of the front matter.
  const progression = punct === "vertical" ? ` page-progression-direction="rtl"` : "";
  const creatorXml = author ? `\n<dc:creator>${escapeXml(author)}</dc:creator>` : "";
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf" unique-identifier="id" version="3.0" xml:lang="zh-Hant" prefix="${EPUBCC_PREFIX}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:${crypto.randomUUID()}</dc:identifier>
<dc:title>${escapeXml(title)}</dc:title>${creatorXml}
<dc:language>zh-Hant</dc:language>
<meta property="epubcc:version">${EPUBCC_VERSION}</meta>
<meta property="epubcc:mode">${escapeXml(mode)}</meta>
</metadata>
<manifest>${manifest.join("")}</manifest>
<spine${progression}>${spine.join("")}</spine>
</package>`,
  );
  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    mimeType: "application/epub+zip",
  });
}
