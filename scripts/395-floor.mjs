import { execFileSync } from "node:child_process";
import os from "node:os";

const samples = [];
for (let i = 0; i < 32; i++) {
  const start = performance.now();
  execFileSync("git", ["rev-parse", "--git-dir"]);
  if (i) samples.push(performance.now() - start);
}
console.log("Raw Git median ms", samples.sort((a, b) => a - b)[15], "parallelism", os.availableParallelism());
