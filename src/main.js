import JSZip from "jszip";
import { downloadName } from "./convert.js";
import { epubToEpub, txtToEpub } from "./epub.js";

const files = document.querySelector("#files");
const drop = document.querySelector("#drop");
const count = document.querySelector("#count");
const shield = document.querySelector("#drop-shield");
const go = document.querySelector("#go");
const list = document.querySelector("#list");
const zipButton = document.querySelector("#zip");
const results = [];
let dragHide = 0;

files.addEventListener("change", () => {
  const chosen = files.files.length;
  go.disabled = chosen === 0;
  count.hidden = chosen === 0;
  count.textContent = chosen === 0 ? "" : `已加入 ${chosen} 個檔案`;
});

function draggingFiles(event) {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function showDropTarget() {
  window.clearTimeout(dragHide);
  drop.classList.add("hot");
  shield.hidden = false;
  dragHide = window.setTimeout(hideDropTarget, 500);
}

function hideDropTarget() {
  window.clearTimeout(dragHide);
  drop.classList.remove("hot");
  shield.hidden = true;
}

function chooseFiles(list) {
  const transfer = new DataTransfer();
  for (const file of list) transfer.items.add(file);
  files.files = transfer.files;
  files.dispatchEvent(new Event("change"));
}

function droppedFiles(event) {
  chooseFiles(event.dataTransfer.files);
}

async function loadSharedFiles() {
  if (!window.caches) return;
  const cache = await caches.open("epubcc-share");
  const keys = (await cache.keys())
    .filter((request) => new URL(request.url).pathname.includes("/shared-file/"))
    .sort((a, b) => sharedIndex(a.url) - sharedIndex(b.url));
  const chosen = [];
  for (const request of keys) {
    const response = await cache.match(request);
    await cache.delete(request);
    if (!response) continue;
    const name = decodeURIComponent(new URL(request.url).pathname.split("/").pop() || "shared.txt");
    chosen.push(new File([await response.blob()], name, { type: response.headers.get("Content-Type") || "application/octet-stream" }));
  }
  if (chosen.length) chooseFiles(chosen);
}

function sharedIndex(url) {
  const match = new URL(url).pathname.match(/\/shared-file\/(\d+)\//);
  return match ? Number(match[1]) : 0;
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
loadSharedFiles();

window.addEventListener("dragenter", (event) => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  showDropTarget();
}, true);

window.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!draggingFiles(event)) return;
  showDropTarget();
  event.dataTransfer.dropEffect = "copy";
}, true);

window.addEventListener("drop", (event) => {
  event.preventDefault();
  const accept = draggingFiles(event) && event.dataTransfer.files.length > 0;
  hideDropTarget();
  if (accept) droppedFiles(event);
}, true);

window.addEventListener("dragend", hideDropTarget);

go.addEventListener("click", async () => {
  go.disabled = true;
  list.replaceChildren();
  results.length = 0;
  zipButton.hidden = true;
  const options = {
    mode: document.querySelector("#mode").value,
    punct: document.querySelector("#punct").value,
    chapters: document.querySelector("#chapters").value,
  };
  for (const file of files.files) {
    const item = document.createElement("li");
    item.textContent = `${file.name} …`;
    list.append(item);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const epub = file.name.toLowerCase().endsWith(".txt")
        ? await txtToEpub(file.name, bytes, options)
        : await epubToEpub(bytes, options);
      const name = downloadName(file.name, options.mode);
      const blob = new Blob([epub], { type: "application/epub+zip" });
      results.push({ name, blob });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.textContent = name;
      item.replaceChildren(link);
    } catch (error) {
      item.textContent = `${file.name}：${error.message || error}`;
      item.className = "error";
    }
  }
  zipButton.hidden = results.length === 0;
  go.disabled = false;
});

zipButton.addEventListener("click", async () => {
  const zip = new JSZip();
  for (const result of results) zip.file(result.name, result.blob);
  const blob = await zip.generateAsync({ type: "blob" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "epubcc.zip";
  link.click();
});
