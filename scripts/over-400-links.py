import base64
import html
import json
import os

paths_file = os.path.join(os.path.dirname(__file__), "..", "local", "paths.json")
root = json.loads(open(paths_file, encoding="utf-8").read())["root"]
out = os.path.join(root, "output")
flags = os.path.join(out, "chapter_flags.txt")
sections = []
current = None
for line in open(flags, encoding="utf-8"):
    line = line.rstrip("\n")
    if line.startswith("# over 400"):
        current = {"title": line[2:], "rows": []}
        sections.append(current)
        continue
    if line.startswith("# "):
        current = None
        continue
    if current is None or not line or line[0] not in "0123456789":
        continue
    count, rel = line.split("\t", 1)
    full = os.path.join(out, rel)
    sections[-1]["rows"].append((int(count), rel, full, os.path.isfile(full)))

ps1 = r"""param([Parameter(Mandatory = $true)][string]$PathB64)
$path = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($PathB64))
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ThoriumLaunch {
  public enum ActivateOptions { None = 0 }
  [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IApplicationActivationManager {
    IntPtr ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, ActivateOptions options, out uint processId);
    IntPtr ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
    IntPtr ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, out uint processId);
  }
  [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
  class ApplicationActivationManager {}
  public static void Open(string book) {
    var mgr = (IApplicationActivationManager)new ApplicationActivationManager();
    uint pid;
    mgr.ActivateApplication("EDRLab.ThoriumReader_r3hax6t39xm4t!EDRLab.ThoriumReader", "\"" + book + "\"", ActivateOptions.None, out pid);
  }
}
"@
[ThoriumLaunch]::Open($path)
"""
ps1_path = os.path.join(out, "open-in-thorium.ps1")
with open(ps1_path, "w", encoding="utf-8", newline="\n") as handle:
    handle.write(ps1)

parts = [
    "<html>",
    "<head>",
    '<meta charset="utf-8">',
    "<title>Over 400 chapters</title>",
    '<HTA:APPLICATION ID="over400" APPLICATIONNAME="Over 400 chapters" BORDER="thin" SCROLL="yes" SINGLEINSTANCE="yes" />',
    "<style>",
    "body{font:16px/1.45 sans-serif;max-width:920px;margin:32px auto;padding:0 16px}",
    "a{color:#0b57d0;cursor:pointer} li{margin:6px 0} .miss{color:#888}",
    "</style>",
    "<script>",
    "function openBook(b64) {",
    "  var sh = new ActiveXObject('WScript.Shell');",
    "  var cmd = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "
    + ps1_path.replace("\\", "\\\\")
    + " -PathB64 ' + b64;",
    "  sh.Run(cmd, 0, false);",
    "  return false;",
    "}",
    "</script>",
    "</head>",
    "<body>",
    "<h1>Books with more than 400 chapters</h1>",
    "<p>Click a title to open that EPUB in Thorium Reader.</p>",
]
missing = 0
total = 0
for sec in sections:
    parts.append(f"<h2>{html.escape(sec['title'])} ({len(sec['rows'])})</h2><ol>")
    for count, rel, full, ok in sec["rows"]:
        total += 1
        name = rel.replace("\\", "/").split("/")[-1]
        label = html.escape(f"{count}  {name}")
        if ok:
            b64 = base64.b64encode(full.encode("utf-16le")).decode("ascii")
            parts.append(f"<li><a href=\"#\" onclick=\"return openBook('{b64}')\">{label}</a></li>")
        else:
            missing += 1
            parts.append(f'<li class="miss">{label} (file not found)</li>')
    parts.append("</ol>")
parts.append("</body></html>")

hta_path = os.path.join(out, "over-400-chapters.hta")
with open(hta_path, "w", encoding="utf-8", newline="\n") as handle:
    handle.write("\n".join(parts))

html_path = os.path.join(out, "over-400-chapters.html")
with open(html_path, "w", encoding="utf-8", newline="\n") as handle:
    handle.write(
        "<!DOCTYPE html><meta charset=utf-8><title>Over 400 chapters</title>"
        "<p>Open <a href=\"over-400-chapters.hta\">over-400-chapters.hta</a> "
        "instead of this page. A browser can only download the EPUB. "
        "The .hta page opens each book in Thorium Reader.</p>"
    )
print(f"wrote {hta_path} links {total - missing} missing {missing}")
