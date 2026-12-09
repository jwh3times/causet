/**
 * A process run to completion with its peak memory read from outside it
 * (#328). On Windows a process cannot read its own peak without unsafe code,
 * which cst forbids, so `peak-memory.ps1` runs it under PowerShell 7, keeps
 * its handle, and reads its peak working set once it has ended. Elsewhere the
 * process runs as `spawnSync` runs it and no figure is read: on Linux
 * `cst import` reports its own (`CAUSET_TEST_IMPORT_REPORT`).
 *
 * The figure is reported, never checked. Under PowerShell the process gets
 * the environment `pwsh` passes on, which adds its own `PSModulePath`. It
 * reads no input.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./peak-memory.ps1", import.meta.url));

/**
 * Runs `command` with `args` in `cwd` with `env`, ended after `timeout`
 * milliseconds if it is given. Returns its `status` (null when the timeout
 * ended it), its `stdout` and `stderr` as buffers, an `error` when the
 * timeout ended it, and `peakMemory`: its peak working set in bytes on
 * Windows, otherwise null.
 */
export function spawnMeasured(command, args, { cwd = process.cwd(), env = process.env, timeout } = {}) {
  if (process.platform !== "win32") {
    const result = spawnSync(command, args, { cwd, env, timeout, encoding: "buffer", maxBuffer: 1024 * 1024 * 1024 });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error, peakMemory: null };
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "causet-peak-"));
  try {
    const files = {
      stdout: path.join(directory, "stdout"),
      stderr: path.join(directory, "stderr"),
      result: path.join(directory, "result.json"),
    };
    const request = path.join(directory, "request.json");
    fs.writeFileSync(request, JSON.stringify({ command, args, cwd, timeout: timeout ?? -1, ...files }));
    const shell = spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", SCRIPT, "-Request", request], {
      env, encoding: "buffer",
    });
    if (!fs.existsSync(files.result)) {
      throw new Error(`pwsh could not run ${path.basename(command)} measured: ${shell.error ?? shell.stderr}`);
    }
    const { status, peakMemory } = JSON.parse(fs.readFileSync(files.result, "utf8"));
    return {
      status,
      stdout: fs.readFileSync(files.stdout),
      stderr: fs.readFileSync(files.stderr),
      error: status === null ? new Error(`${path.basename(command)} ran past ${timeout} ms and was ended`) : undefined,
      peakMemory,
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
