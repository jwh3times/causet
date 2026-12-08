/**
 * A process's peak memory, read from outside it (`test-support/peak-memory.js`,
 * #328): on Windows, where `cst` cannot read its own without unsafe code, the
 * real-repository check runs each import this way. Elsewhere the helper runs
 * the process as `spawnSync` does and reports no figure.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";
import { testEnv } from "../test-support/git-environment.js";
import { spawnMeasured } from "../test-support/peak-memory.js";

const windows = process.platform === "win32";

test("a process run measured keeps its arguments, output and status, and has its peak memory read", { skip: !windows && "only Windows reads it from outside" }, () => {
  const args = ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1))); process.stderr.write('to stderr'); process.exit(3)", "a b", 'q"uote', ""];
  const run = spawnMeasured(process.execPath, args, { env: testEnv() });
  assert.equal(run.status, 3);
  assert.deepEqual(JSON.parse(run.stdout.toString()), ["a b", 'q"uote', ""]);
  assert.equal(run.stderr.toString(), "to stderr");
  // Node's own peak working set is tens of megabytes.
  assert.ok(Number.isInteger(run.peakMemory) && run.peakMemory > 10_000_000, `peak ${run.peakMemory}`);
});

test("the peak read is the most a process held, not what it held as it ended", { skip: !windows && "only Windows reads it from outside" }, () => {
  const held = spawnMeasured(process.execPath, ["-e", "let held = Buffer.alloc(300 * 1024 * 1024, 1); held = null"], { env: testEnv() });
  assert.equal(held.status, 0, held.stderr.toString());
  assert.ok(held.peakMemory > 300 * 1024 * 1024, `peak ${held.peakMemory}`);
});

test("cst run measured answers, and has its peak memory read", { skip: !windows && "only Windows reads it from outside" }, () => {
  const run = spawnMeasured(cstCommand, [...cstPrefix(), "--version"], { env: testEnv() });
  assert.equal(run.status, 0, run.stderr.toString());
  assert.match(run.stdout.toString(), /^causet \d+\.\d+\.\d+/);
  assert.ok(Number.isInteger(run.peakMemory) && run.peakMemory > 1_000_000, `peak ${run.peakMemory}`);
});

test("a process run measured past its timeout is ended, with no status and an error", () => {
  const run = spawnMeasured(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { env: testEnv(), timeout: 2_000 });
  assert.equal(run.status, null);
  assert.ok(run.error, "an error says the timeout ended it");
});

test("off Windows, a process run measured reports no peak", { skip: windows && "Windows reads it" }, () => {
  const run = spawnMeasured(process.execPath, ["-e", "process.stdout.write('ok')"], { env: testEnv() });
  assert.equal(run.status, 0);
  assert.equal(run.stdout.toString(), "ok");
  assert.equal(run.peakMemory, null);
});
