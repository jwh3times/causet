/**
 * Every N1 check on the generated histories of `generated-histories.js`
 * (#308, ADR-0044 items 1, 4 and 5), on one history each:
 *
 * - Git reads what was generated, malformed objects included;
 * - the Git-backed `cst metadata validate` reports of each stage's records
 *   only what the generator meant it to (#427);
 * - equality: N1's and N2's commands on the copy answer as the original
 *   does (`compareCopy`, the comparison of the native-kind mode), after each
 *   stage, and the final history's full import, written, undone and
 *   restored, answers so again (#428);
 * - the reconstruction check, `cst import --verify`, and `cst fsck`;
 * - both import checks: two fresh imports write byte-identical stores, one
 *   from the history and one from a packed copy of it, and an import of the
 *   second stage into the first stage's copy holds what a full import of the
 *   final history holds, with its own earlier objects and alias rows, and
 *   the same record for each version both store as a delta;
 * - a history under the legacy names, checked again as `cst migrate` leaves
 *   a copy of it, holding both sets of names: the import, equality,
 *   reconstruction and incremental checks above, at each stage.
 *
 * Run as a script, it checks a shard of a corpus and prints one JSON line per
 * history, with the number of deltas the incremental import check compared.
 * `--seed <seed> --count <n> --shard <k> --of <shards>` checks the histories
 * whose index is `k` modulo `shards`. Each `cst` and `git` a check
 * starts is a process, and one Node process starts only about a thousand a
 * second whatever its concurrency, so a corpus is checked by several. The
 * environment it is given is the one every process it starts runs in.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cstCommand, cstPrefix } from "./cst-command.js";
import { PROCESS_LIMIT, bounded } from "./bounded-process.js";
import { history, skipReason } from "./generated-histories.js";
import { compareCopy, withoutGit } from "./native-kind.js";
import { sameAsFull, sameStores, storeState } from "./import-checks.js";

const OPT_IN = { CAUSET_EXPERIMENTAL: "native" };

/** A process's status and output, without holding the event loop. */
function run(command, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: PROCESS_LIMIT });
    const ending = bounded(child);
    const [stdout, stderr] = [[], []];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => resolve({ status: null, stdout: Buffer.alloc(0), stderr: String(error) }));
    child.on("close", (status, signal) => resolve({
      status, stdout: Buffer.concat(stdout), stderr: `${Buffer.concat(stderr)}${ending(signal)}`,
    }));
  });
}

/** Runs the Git-backed cst on the bare `repository`, with `work` as its empty work tree. */
function cstIn(repository, work, args, env) {
  fs.mkdirSync(work, { recursive: true });
  return run(cstCommand, [...cstPrefix(), ...args], { cwd: work, env: env({ GIT_DIR: repository, GIT_WORK_TREE: work }) });
}

/**
 * A copy of the history `made`, at `<root>/migrated`, as `cst migrate`
 * leaves it: its records under the current names, and still under the
 * legacy ones, since migrate deletes nothing. Every repository migrated from
 * the legacy names holds both. Made afresh for each stage.
 */
async function migratedCopy({ made, root, env }) {
  const copy = path.join(root, "migrated");
  fs.rmSync(copy, { recursive: true, force: true, maxRetries: 3 });
  fs.cpSync(made.path, copy, { recursive: true });
  const result = await cstIn(copy, path.join(root, "migrate"), ["migrate"], env);
  assert.equal(result.status, 0, `cst migrate of a copy: ${result.stderr}`);
  return copy;
}

/**
 * What the Git-backed cst's `metadata validate` reports of the records of
 * the history `made` at `stage`, beyond the diagnostics its generator made on
 * purpose (`made.diagnostics`): each problem a line. The history is bare, so
 * cst reads it through `GIT_DIR`, with an empty directory as its work tree.
 * The Git-backed cst refuses a history kept under the legacy names until it
 * is migrated, so such a history is validated as `repository`, its migrated
 * copy.
 */
export async function validateRecords({ made, repository = made.path, root, env, stage }) {
  const result = await cstIn(repository, path.join(root, `validate-${stage}`), ["metadata", "validate", "--json"], env);
  let report;
  try {
    report = JSON.parse(result.stdout.toString());
  } catch {
    report = null;
  }
  // A reply that is not its report, such as an error envelope, is a refusal.
  if (report?.schema !== "causet.metadata-validation/v1" || !Array.isArray(report.diagnostics)) {
    return [`cst metadata validate exited ${result.status} without its report: ${result.stdout}${result.stderr}`];
  }
  const seen = report.diagnostics.map(({ code, subject }) => `${code} ${subject}`).sort();
  const meant = made.diagnostics.map(({ code, subject }) => `${code} ${subject}`).sort();
  if (JSON.stringify(seen) === JSON.stringify(meant)) return [];
  return [`cst metadata validate of the records reports ${JSON.stringify(seen)}, where the generator made ${JSON.stringify(meant)}`];
}

/**
 * Checks history `index` of corpus `seed` in a new directory under `base`,
 * removed when it ends. `env` makes the environment of each process.
 * Resolves to the history's cases, format and ref storage and the problems
 * found, or, for a reftable history this host's Git cannot make, to the
 * reason it is skipped.
 */
export async function checkHistory({ seed, index, env, base = os.tmpdir() }) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "cg")));
  const made = history({ directory: path.join(root, "source"), seed, index, env });
  const { format, refStorage } = made;
  const skipped = await skipReason({ seed, index, env });
  if (skipped) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    return { index, format, refStorage, cases: [], problems: [], skipped };
  }
  const problems = [];
  let deltas = 0;
  const where = (stage) => `history ${index} of seed ${seed} (${stage})`;
  // Import reads Git; every other `cst` here reads the store, without Git.
  const cst = async (cwd, args) => {
    const environment = args[0] === "import" && args[1] !== "--verify" ? env(OPT_IN) : withoutGit(env(OPT_IN));
    const result = await run(cstCommand, [...cstPrefix(), ...args], { cwd, env: environment });
    assert.equal(result.status, 0, `cst ${args.join(" ")}: ${result.stderr}`);
  };
  // A history under the legacy names is checked twice at each stage: as
  // made, and as `cst migrate` leaves it, holding both sets of names.
  const legacy = () => made.cases.has("legacy-names");
  const records = async (stage) => {
    const migrated = legacy() ? await migratedCopy({ made, root, env }) : undefined;
    problems.push(...(await validateRecords({ made, repository: migrated, root, env, stage }))
      .map((problem) => `${where(`stage ${stage}`)}: ${problem}`));
    return migrated;
  };
  try {
    const repository = { path: made.path, common: made.path };
    await made.generate();
    const walked = await run("git", ["rev-list", "--objects", "--all"], { cwd: made.path, env: env({ GIT_NO_REPLACE_OBJECTS: "1" }) });
    assert.equal(walked.status, 0, `git rev-list --objects --all: ${walked.stderr}`);
    const migrated = await records(1);

    // The second fresh import reads a copy whose objects and refs are packed:
    // a store is the same whatever Git repository holds the history
    // (storage.md §7).
    const packed = path.join(root, "packed");
    fs.cpSync(made.path, packed, { recursive: true });
    for (const args of [["repack", "-adq"], ["pack-refs", "--all"]]) {
      const result = await run("git", args, { cwd: packed, env: env({ GIT_NO_REPLACE_OBJECTS: "1" }) });
      assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    }
    await cst(root, ["import", made.path, "first"]);
    await cst(root, ["import", packed, "second"]);
    const [first, second, full] = ["first", "second", "full"].map((name) => path.join(root, name));
    sameStores(first, second, "the fresh imports of the history and its packed copy");
    await cst(first, ["fsck"]);
    problems.push(...await compareCopy(repository, first, { env, where: where("stage 1"), width: 4 }));
    const before = storeState(first, made.format);
    const [migratedFirst, migratedFull] = ["migrated-first", "migrated-full"].map((name) => path.join(root, name));
    let migratedBefore;
    if (migrated) {
      await cst(root, ["import", migrated, "migrated-first"]);
      await cst(migratedFirst, ["fsck"]);
      problems.push(...await compareCopy({ path: migrated, common: migrated }, migratedFirst, { env, where: where("stage 1, migrated"), width: 4 }));
      migratedBefore = storeState(migratedFirst, made.format);
    }

    await made.advance();
    const migratedLater = await records(2);
    await cst(root, ["import", made.path, "first"]);
    await cst(root, ["import", made.path, "full"]);
    deltas = sameAsFull({ before, incremental: first, full, format: made.format });
    await cst(first, ["fsck"]);
    await cst(first, ["import", "--verify"]);
    problems.push(...await compareCopy(repository, full, { env, where: where("stage 2"), width: 4, undo: true }));
    if (migratedLater) {
      await cst(root, ["import", migratedLater, "migrated-first"]);
      await cst(root, ["import", migratedLater, "migrated-full"]);
      deltas += sameAsFull({ before: migratedBefore, incremental: migratedFirst, full: migratedFull, format: made.format });
      await cst(migratedFirst, ["fsck"]);
      await cst(migratedFirst, ["import", "--verify"]);
      problems.push(...await compareCopy({ path: migratedLater, common: migratedLater }, migratedFull, { env, where: where("stage 2, migrated"), width: 4, undo: true }));
    }

    // A copy given a symbolic ref whose name is not UTF-8, which Git cannot
    // be asked the one-step target of, is refused by that name, and nothing
    // is written (#398). The name prints as import prints it, lossily.
    for (const [k, refusal] of made.refusals.entries()) {
      const copy = path.join(root, `refused-${k}`);
      fs.cpSync(made.path, copy, { recursive: true });
      await refusal.write(copy);
      const result = await run(cstCommand, [...cstPrefix(), "import", copy, `refused-${k}-native`], { cwd: root, env: env(OPT_IN) });
      const name = refusal.name.toString();
      assert.ok(result.status === 1 && result.stderr.includes(`has the symbolic ref ${name}, whose name is not UTF-8`),
        `cst import of the history given the symbolic ref ${name} exited ${result.status}, not refusing it by name: ${result.stderr}`);
      assert.equal(fs.existsSync(path.join(root, `refused-${k}-native`)), false, `the import refusing ${name} wrote nothing`);
    }
  } catch (error) {
    problems.push(`${where("checks")}: ${error.message}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  return { index, format, refStorage, cases: [...made.cases], problems, deltas };
}

/** The script: a shard of a corpus, one JSON line per history. */
async function main(argv) {
  const options = {};
  for (let at = 0; at < argv.length; at += 2) {
    if (!argv[at].startsWith("--") || argv[at + 1] === undefined) throw new Error(`unexpected argument ${argv[at]}`);
    options[argv[at].slice(2)] = argv[at + 1];
  }
  const { seed, count, shard = "0", of = "1", only } = options;
  if (!seed || (!count && only === undefined)) throw new Error("--seed and --count (or --only) are required");
  const indexes = only !== undefined ? [Number(only)]
    : Array.from({ length: Number(count) }, (_, index) => index).filter((index) => index % Number(of) === Number(shard));
  const env = (overrides = {}) => ({ ...process.env, ...overrides });
  // Two histories at a time: while one waits on Git or a container read,
  // the other starts processes.
  let next = 0;
  await Promise.all([0, 1].map(async () => {
    while (next < indexes.length) {
      const result = await checkHistory({ seed, index: indexes[next++], env });
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
