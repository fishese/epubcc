import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function localPaths() {
  const file = path.join(root, "local", "paths.json");
  if (!fs.existsSync(file)) {
    throw new Error("Missing local/paths.json. Add a root path there; that folder is gitignored.");
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
