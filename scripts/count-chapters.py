import json
import os
import zipfile

paths_file = os.path.join(os.path.dirname(__file__), "..", "local", "paths.json")
root = json.loads(open(paths_file, encoding="utf-8").read())["root"]
out = os.path.join(root, "output")
dest = os.path.join(out, "chapter_counts.tsv")
rows = []
for dirpath, _dirnames, filenames in os.walk(out):
    for name in filenames:
        if not name.lower().endswith(".epub"):
            continue
        full = os.path.join(dirpath, name)
        rel = os.path.relpath(full, out)
        try:
            with zipfile.ZipFile(full) as zf:
                count = sum(
                    1
                    for info in zf.infolist()
                    if info.filename.startswith("OEBPS/c") and info.filename.endswith(".xhtml")
                )
        except Exception:
            count = -1
        rows.append(f"{count}\t{rel}")
        if len(rows) % 1000 == 0:
            print(f"counted {len(rows)}", flush=True)
with open(dest, "w", encoding="utf-8", newline="\n") as handle:
    handle.write("\n".join(rows) + "\n")
print(f"wrote {len(rows)} {dest}")
