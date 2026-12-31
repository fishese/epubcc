import { convertBatch } from "./convert.mjs";

try {
  process.stdin.setEncoding("utf8");
  let request = "";
  for await (const chunk of process.stdin) request += chunk;
  const result = await convertBatch(request);
  process.exitCode = result.exitCode;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
