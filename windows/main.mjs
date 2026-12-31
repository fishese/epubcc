import { convertBatch } from "./convert.mjs";

try {
  process.stdin.setEncoding("utf8");
  let request = "";
  for await (const chunk of process.stdin) request += chunk;
  // Keep user phrases separate from filenames and CLI flags.
  const end = request.indexOf("\n");
  const removeAds = JSON.parse(request.slice(0, end));
  const scan = process.argv[2] === "scan";
  const result = await convertBatch(request.slice(end + 1), console.error, { scan, removeAds });
  if (scan) process.stdout.write(JSON.stringify(result));
  else process.exitCode = result.exitCode;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
