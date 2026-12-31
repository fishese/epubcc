import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { convertText } from "../src/convert.js";

if (process.platform !== "win32" || process.arch !== "x64" || process.versions.node.split(".")[0] !== "24") {
  throw new Error("Build on Windows with the official x64 Node.js 24 runtime.");
}
if (convertText("叛乱发生，那只能是这样了。") !== "叛亂發生，那只能是這樣了。") {
  throw new Error("Chinese word segmentation unavailable in the selected Node runtime.");
}

const cli = process.argv.includes("--cli");
const out = cli ? "release/epubcc-cli-win-x64" : "release/epubcc-win-x64";
const runtime = out + "/runtime";
await fs.mkdir(runtime, { recursive: true });
const zip = new JSZip();
// Package only explicitly selected files, never local preferences or book data.
async function include(name, bytes) {
  await fs.writeFile(out + "/" + name, bytes);
  zip.file(name, bytes);
}

const license = "release/node-" + process.version + "-LICENSE";
try {
  await fs.access(license);
} catch {
  const response = await fetch("https://raw.githubusercontent.com/nodejs/node/" + process.version + "/LICENSE");
  if (!response.ok) throw new Error("Could not retrieve Node license: " + response.status);
  await fs.writeFile(license, await response.text());
}
const notices = [await fs.readFile(license, "utf8")];
const bundle = await build({
  entryPoints: [cli ? "bin/epubcc.js" : "windows/main.mjs"], platform: "node", target: "node24",
  format: "esm", bundle: true, write: false, metafile: true,
  banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);' },
});
await include(cli ? "runtime/cli.mjs" : "runtime/main.mjs", bundle.outputFiles[0].contents);
const packages = new Set();
for (const file of Object.keys(bundle.metafile.inputs)) {
  const folder = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/);
  if (folder) packages.add(folder[0]);
}
for (const folder of packages) {
  const files = (await fs.readdir(folder)).filter(name => /^(?:licen[cs]e|third_party_licenses|notice)(\.|$)/i.test(name));
  if (folder.endsWith("/opencc-js")) files.push("LICENSES/Apache-2.0.txt");
  if (folder.endsWith("/isarray")) files.push("README.md");
  if (!files.length) throw new Error("Missing license for " + folder);
  for (const file of files) notices.push(folder + "/" + file + "\n" + await fs.readFile(folder + "/" + file, "utf8"));
}
await include("THIRD-PARTY.txt", notices.join("\n\n"));
await include("runtime/node.exe", await fs.readFile(process.execPath));

if (cli) {
  await include("epubcc.cmd", [
    "@echo off",
    "chcp 65001 >nul",
    '"%~dp0runtime\\node.exe" "%~dp0runtime\\cli.mjs" %*',
    "exit /b %errorlevel%",
    "",
  ].join("\r\n"));
} else {
  const compiler = path.join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  execFileSync(compiler, [
    "/nologo", "/target:winexe", "/platform:x64", "/codepage:65001", "/optimize+",
    "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll", "/reference:System.Web.Extensions.dll",
    "/win32manifest:" + path.resolve("windows/epubcc.manifest"),
    "/out:" + path.resolve(out, "epubcc.exe"), path.resolve("windows/Epubcc.cs"), path.resolve("windows/RemovalDialog.cs"),
  ], { stdio: "inherit" });
  zip.file("epubcc.exe", await fs.readFile(out + "/epubcc.exe"));
  await include("epubcc.exe.config", await fs.readFile("windows/app.config"));
}
await fs.writeFile(out + ".zip", await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
console.log(out + ".zip");
