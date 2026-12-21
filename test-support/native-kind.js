/**
 * The native-kind suite mode (ADR-0044 item 1, #307): `CAUSET_KIND=native
 * npm test` runs every suite as usual and, after each test, imports every
 * Git repository the test left in its temporary directory into a native
 * repository. N1's commands then answer from the native copy, and their
 * answers must equal Git's on the original once Git's IDs are translated
 * through the import's alias map, a commit to its native commit (commits.md
 * §6):
 *
 * - `cst import --verify` rebuilds every imported object to its Git ID, so a
 *   store problem fails as such rather than as some command's mismatch;
 * - `cst for-each-ref` and `cst rev-parse` answer for the refs and HEAD;
 * - `cst cat-file --batch` answers for every imported object, its type, size
 *   and Git bytes, from one process per group of objects (#346);
 * - `cst ls-tree -r -t -l` answers for everything a ref names;
 * - N2's reads answer as the original does (ADR-0047 decision 17, #428):
 *   `cst branch`, `cst tag`, `cst log` and `cst show` as Git, the records
 *   `cst metadata`, `cst receipts` and `cst provenance` read as the
 *   Git-backed cst, by facts.md's rules, two refusals alike only by their
 *   envelope's `code`; and `cst op log`, `cst op show`, `cst branch`,
 *   `cst log` and `cst show`, each `--json`, at all; and a copy written,
 *   undone and restored answers so again, its records as before the probe.
 *
 * A difference between a copy and its original that is known is listed in
 * `KNOWN_DIFFERENCES` against the issue that closes it.
 *
 * A test's repositories are found by giving each test its own temporary
 * directory: `TMPDIR`, `TEMP` and `TMP` name it while the test runs, so
 * `os.tmpdir()` and every process the test starts write there. After a
 * suite file's last test, everything it made is looked at again, and any
 * repository whose refs or HEAD changed since it was compared is compared
 * again. A repository import refuses fails the test unless `REFUSALS` lists
 * it with its reason. The answers about refs and trees run as many at a time
 * as the host has cores, because each `cst` process opens the store again;
 * the objects are read a group at a time, one batch process on each side.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { aliases, names } from "./native-store.js";
import { PROCESS_LIMIT, bounded } from "./bounded-process.js";
import { cstCommand, cstPrefix } from "./cst-command.js";

/** Whether this run is the native-kind mode. */
export const nativeKind = process.env.CAUSET_KIND === "native";

// CAUSET_KIND_TIMING=1 prints one JSON line per suite file (#395). Measure
// only the mode's hooks, excluding tests that call compareCopy themselves.
// Each file has its own process. Within a pool the children overlap, so
// charge the union of their lifetimes to each side, including launch time.
let timing;

function sample(row) {
  row.count++;
  const since = performance.now();
  return () => { row.ms += performance.now() - since; };
}

// CAUSET_TRACE is --trace-git. Durations include session queries and
// cache hits, but only new processes contribute to the launch count.
function traceGit(row, result) {
  const trace = row.trace ??= { starts: 0, ms: 0, unavailable: 0, commands: {} };
  const pattern = /^\[cst trace\] ([\d.]+)ms git ([\w-]+) \((new process|new persistent process|reused persistent process|cache hit)\)\r?$/gm;
  let observed = false;
  for (const [, ms, command, detail] of result.stderr.toString().matchAll(pattern)) {
    observed = true;
    const item = trace.commands[command] ??= { starts: 0, calls: 0, ms: 0 };
    item.calls++;
    item.ms += Number(ms);
    trace.ms += Number(ms);
    if (detail.startsWith("new ")) {
      item.starts++;
      trace.starts++;
    }
  }
  if (!observed) trace.unavailable++;
}

function suiteTiming(file) {
  const phases = {};
  const imports = { phases: Object.create(null), unavailable: 0 };
  const prepare = { count: 0, ms: 0, git: 0, cst: 0, gitMs: 0, cstMs: 0 };
  const records = { prepare, gitBacked: {}, native: {} };
  const active = new Map();
  let totalMs = 0;
  let current;
  function start(key, row, field) {
    if (!active.has(key)) active.set(key, { since: performance.now(), count: 0 });
    const interval = active.get(key);
    interval.count++;
    return () => {
      if (--interval.count === 0) {
        row[field] += performance.now() - interval.since;
        active.delete(key);
      }
    };
  }
  function begin(name) {
    current = name;
    const row = phases[name] ??= { ms: 0, git: 0, cst: 0, gitMs: 0, cstMs: 0 };
    return start(name, row, "ms");
  }
  let endPhase;
  return {
    phase(name) {
      endPhase?.();
      endPhase = name && begin(name);
    },
    begin,
    prepare() {
      const before = { ...phases.records };
      const finish = sample(prepare);
      return () => {
        finish();
        for (const key of ["git", "cst", "gitMs", "cstMs"]) {
          prepare[key] += phases.records[key] - before[key];
        }
      };
    },
    record(backend, args) {
      const command = args.filter((arg) => !arg.startsWith("--")).join(" ");
      const row = records[backend][command] ??= { count: 0, ms: 0 };
      const finish = sample(row);
      return (result) => {
        finish();
        if (backend === "gitBacked") traceGit(row, result);
      };
    },
    imported(file, result) {
      traceGit(imports, result);
      let entries;
      try {
        entries = Object.entries(JSON.parse(fs.readFileSync(file, "utf8")).phases);
      } catch {
        // A refused or interrupted import may leave no complete report.
        entries = [];
      }
      // Validate the entire sample before adding any of its phases.
      if (!entries.length || entries.some(([, phase]) => !Number.isFinite(phase?.seconds) || phase.seconds < 0)) {
        imports.unavailable++;
        return;
      }
      for (const [name, { seconds }] of entries) {
        const phase = imports.phases[name] ??= { count: 0, ms: 0 };
        phase.count++;
        phase.ms += seconds * 1000;
      }
    },
    child(command) {
      const side = command === "git" ? "git" : "cst";
      const row = phases[current];
      row[side]++;
      return start(current + side, row, side + "Ms");
    },
    async measure(check, ...args) {
      const since = performance.now();
      timing = this;
      try {
        await check(...args);
      } finally {
        this.phase();
        timing = undefined;
        totalMs += performance.now() - since;
      }
    },
    print() {
      console.log("native-kind timing " + JSON.stringify({ file, totalMs, phases, records, imports }));
    },
  };
}

/**
 * The repositories the suites make that import refuses, each with why. A
 * refusal matches when its suite file and test name are these and its
 * message contains `refusal`; any other refusal fails the test.
 */
export const REFUSALS = [
  {
    file: "native-repository.test.js",
    test: "shallow, partial and grafted sources are refused before anything is written, each naming why",
    refusal: "is a shallow clone",
    reason: "a shallow clone lacks commits its history names (ADR-0045, decision 1); the test makes one",
  },
  {
    file: "native-repository.test.js",
    test: "shallow, partial and grafted sources are refused before anything is written, each naming why",
    refusal: "is a partial clone",
    reason: "a partial clone may lack objects its history names (ADR-0045, decision 1); the test makes three",
  },
  {
    file: "native-repository.test.js",
    test: "a symbolic ref whose name is not UTF-8 is refused by name before anything is written, whether or not it points at another symbolic ref",
    refusal: "whose name is not UTF-8: Git cannot be given that name to say which ref it points to",
    reason: "a symbolic ref so named has a one-step target Git cannot be asked (ADR-0045, decision 1; #398); the test makes two",
  },
  {
    file: "native-import.test.js",
    test: "an import into a native repository that fails leaves it as it was",
    refusal: "but does not hold it",
    reason: "the test deletes an object the source's history names, so that import fails",
  },
  {
    file: "notes-session.test.js",
    test: "a missing notes subtree preserves Git's failure result instead of a partial catalog",
    refusal: "but does not hold it",
    reason: "the test points the notes ref at a tree whose subtree is missing",
  },
  {
    file: "integration.test.js",
    test: "batched resolution catalog lists retained records newest-first and quarantines mismatched retention state",
    refusal: "an object it does not hold, so its history cannot be imported exactly",
    reason: "the test leaves a ref naming an object the repository does not hold",
  },
  {
    file: "rust-engine.test.js",
    test: "(outside any test)",
    refusal: "an object it does not hold, so its history cannot be imported exactly",
    reason: "the suite's shared repository has a ref naming an object it does not hold",
  },
  {
    file: "rust-engine.test.js",
    test: "(outside any test)",
    refusal: "is a shallow clone",
    reason: "the suite clones this checkout, which CI fetches one commit deep",
  },
];

/**
 * The differences between a copy's answers and its original's that are
 * known, each against the issue that closes it (#428). An entry names a
 * suite file and test, and `problems`, the kinds of difference its issue
 * makes there: a problem of that test is known when it contains one of
 * them, and any other fails the test. Each record difference is a problem
 * of its own, so an entry hides only what it names. A kind its test no
 * longer shows fails the test too, so the entry goes once its issue is
 * fixed. N2 cannot exit while any difference is listed (ADR-0047 decision
 * 17).
 */
export const KNOWN_DIFFERENCES = [
  {
    file: "notes-session.test.js",
    test: "duplicate attachments delegate the whole listing to Git's combined blob",
    problems: [
      "$.scopes.sharedPortable.notes.targetCount is 1 on the original and 2 on the copy",
      "$.summary.errors is 2 on the original and 4 on the copy",
      "$.diagnostics has 2 entries on the original and 4 on the copy",
    ],
    issue: 531,
    reason: "Git combines two spellings of one note's path into one note; import reads two",
  },
  ...[
    ["batched resolution catalog scans use a bounded number of Git processes as refs grow", 16],
    ["the metadata inventory shares notes discovery and object reads without adding empty-inventory processes", 4],
  ].map(([test, count]) => ({
    file: "integration.test.js",
    test,
    problems: [
      "the original exits 0, the copy 1",
      `$.scopes.sharedPortable.notes.acceptedCount is ${count} on the original and 0 on the copy`,
      `$.scopes.sharedPortable.notes.quarantinedCount is 0 on the original and ${count} on the copy`,
      ".valid is true on the original and false on the copy",
      "].diagnostics has 0 entries on the original and 1 on the copy: [] against [\"missing-referenced-object\"]",
      `$.scopes.sharedPortable.resolutions.acceptedRefCount is ${count} on the original and 0 on the copy`,
      `$.summary.errors is 0 on the original and ${count * 3} on the copy`,
      `$.summary.acceptedPortableRecords is ${count} on the original and 0 on the copy`,
      `$.summary.quarantinedPortableRecords is 0 on the original and ${count} on the copy`,
      `$.diagnostics has 0 entries on the original and ${count * 3} on the copy: [] against [{"code":"missing-referenced-object"`,
    ],
    issue: 532,
    reason: "the resolutions' stage blobs are loose objects no ref reaches, which the original finds and import does not carry",
  })),
  {
    file: "retention.test.js",
    test: "a resolution, its note, and object retention publish together across hard exits",
    problems: [
      "the original exits 0, the copy 1",
      "$.scopes.sharedPortable.resolutions.acceptedRefCount is 1 on the original and 0 on the copy",
      "$.summary.valid is true on the original and false on the copy",
      "$.summary.errors is 0 on the original and 1 on the copy",
      "$.diagnostics has 0 entries on the original and 2 on the copy: [] against [{\"code\":\"missing-resolution-record\"",
      // The resolution record is parked as missing-object, which the
      // comparison no longer puts back (#536).
      "$.scopes.sharedPortable.notes.acceptedCount is 1 on the original and 0 on the copy",
      "$.scopes.sharedPortable.notes.quarantinedCount is 0 on the original and 1 on the copy",
      "$.scopes.sharedPortable.notes.records[0].valid is true on the original and false on the copy",
      "$.scopes.sharedPortable.notes.records[0].diagnostics has 0 entries on the original and 1 on the copy: [] against [\"parked-fact\"]",
      "$.summary.warnings is 0 on the original and 1 on the copy",
      "$.summary.acceptedPortableRecords is 1 on the original and 0 on the copy",
      "$.summary.quarantinedPortableRecords is 0 on the original and 1 on the copy",
    ],
    issue: 532,
    reason: "the test deletes the retention ref, so the resolution's objects are loose objects no ref reaches, and import parks its record as missing-object",
  },
  {
    file: "rust-engine.test.js",
    test: "(outside any test)",
    problems: ["$.scopes.sharedPortable.notes.targetCount is 2 on the original and 1 on the copy"],
    issue: 533,
    reason: "the engine corpus's history holds an empty note container, which gives no fact",
  },
  {
    file: "integration.test.js",
    test: "missing note attachments remain errors with retention fetch recovery",
    problems: [
      "the original exits 1, the copy 0",
      "$.scopes.sharedPortable.notes.targetCount is 1 on the original and 0 on the copy",
      "$.summary.valid is false on the original and true on the copy",
      "$.summary.errors is 1 on the original and 0 on the copy",
      "$.diagnostics has 1 entries on the original and 0 on the copy: [{\"code\":\"missing-attachment\"",
    ],
    issue: 533,
    reason: "an empty note container on a missing commit gives no fact, so its attachment is never checked",
  },
];

/**
 * `KNOWN_DIFFERENCES`, or, for the mode's own tests, the list
 * `CAUSET_KIND_KNOWN_DIFFERENCES` holds as JSON in its place.
 */
function knownDifferences() {
  const replaced = process.env.CAUSET_KIND_KNOWN_DIFFERENCES;
  return replaced ? JSON.parse(replaced) : KNOWN_DIFFERENCES;
}

const TEMPORARY = ["TMPDIR", "TEMP", "TMP"];
const OPT_IN = { CAUSET_EXPERIMENTAL: "native" };

function point(directory) {
  for (const name of TEMPORARY) {
    process.env[name] = directory;
  }
}

/**
 * Installs the mode's hooks. `env` makes the suites' Git environment, so Git
 * and cst read no host configuration here either.
 */
export function installNativeKind({ beforeEach, afterEach, after, env }) {
  // Every directory the mode makes sits directly in the host's temporary
  // directory under a short name: Windows refuses paths over 259 characters,
  // and some suites already come within a dozen of that.
  const base = os.tmpdir();
  const made = [];
  const directory = () => {
    const at = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "ck")));
    made.push(at);
    return at;
  };
  const suite = directory();
  const copies = directory();
  const saved = Object.fromEntries(TEMPORARY.map((name) => [name, process.env[name]]));
  point(suite);
  process.on("exit", () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const each of made) {
      fs.rmSync(each, { recursive: true, force: true });
    }
  });

  // Each repository's refs and HEAD when it was last compared, by its common
  // directory: a repository is compared again whenever they have changed.
  const compared = new Map();
  const testDirectories = [];
  let copiesMade = 0;
  const file = path.basename(process.argv[1] ?? "");
  const report = process.env.CAUSET_KIND_TIMING === "1" ? suiteTiming(file) : null;

  const check = async (directories, testName) => {
    const problems = [];
    timing?.phase("discovery");
    for (const repository of directories.flatMap((each) => repositories(each, env))) {
      const state = fingerprint(repository, env);
      if (compared.get(repository.common) === state) continue;
      compared.set(repository.common, state);
      const destination = path.join(copies, String(++copiesMade));
      timing?.phase("import");
      problems.push(...await compare(repository, destination, { env, file, testName }));
      timing?.phase("cleanup");
      fs.rmSync(destination, { recursive: true, force: true, maxRetries: 3 });
      timing?.phase("discovery");
    }
    // A known difference is left out, and one its test no longer shows fails
    // it, so that the entry goes once its issue is fixed.
    const known = knownDifferences().filter((entry) => entry.file === file && entry.test === testName)
      .flatMap((entry) => entry.problems.map((kind) => ({ kind, issue: entry.issue })));
    const unknown = problems.filter((problem) => !known.some(({ kind }) => problem.includes(kind)));
    for (const { kind, issue } of known) {
      if (!problems.some((problem) => problem.includes(kind))) {
        unknown.push(`${file} › ${testName}: KNOWN_DIFFERENCES lists "${kind}" (#${issue}), which this test no longer shows: remove it`);
      }
    }
    if (unknown.length > 0) {
      throw new Error(`the native copy answers differently from its original:\n${unknown.slice(0, 20).join("\n")}`
        + (unknown.length > 20 ? `\n… and ${unknown.length - 20} more` : ""));
    }
  };

  const inspect = report ? report.measure.bind(report, check) : check;

  // A subtest runs these hooks too, inside its parent's, so each test's
  // directory and the one it replaced are kept on a stack.
  const running = [];
  beforeEach(() => {
    const own = directory();
    testDirectories.push(own);
    running.push({ own, outer: process.env.TMPDIR });
    point(own);
  });
  afterEach(async (t) => {
    const { own, outer } = running.pop();
    point(outer);
    await inspect([own], t.fullName);
  });
  // Last, everything the file made, inside a test or not, so a fixture one
  // test made and later tests changed is compared as they left it.
  after(() => inspect([suite, ...testDirectories], "(outside any test)"));
  if (report) after(() => report.print());
}

/** A repository's refs and HEAD, which are all an import of it reads from. */
function fingerprint(repository, env) {
  const refs = git(repository.path, ["for-each-ref", "--format=%(refname) %(objectname) %(symref)"], env);
  let head = "";
  try {
    head = fs.readFileSync(path.join(repository.common, "HEAD"), "latin1");
  } catch {
    // A repository without HEAD is compared, and fails, as Git reads it.
  }
  return `${refs.status} ${refs.stdout.toString("latin1")}\n${head}`;
}

/**
 * The Git repositories under `directory`, each once by its common directory:
 * a working tree's, a linked worktree's, or a bare repository.
 */
function repositories(directory, env) {
  const found = [];
  const walk = (at, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(entries.map((entry) => entry.name));
    if (names.has(".cst")) return;
    const bare = names.has("HEAD") && names.has("objects") && names.has("refs");
    if (names.has(".git") || bare) {
      const common = git(at, ["rev-parse", "--path-format=absolute", "--git-common-dir"], env);
      if (common.status === 0) {
        found.push({ path: at, common: common.stdout.toString().trim() });
      }
      if (bare) return;
    }
    if (depth === 0) return;
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules") {
        walk(path.join(at, entry.name), depth - 1);
      }
    }
  };
  walk(directory, 7);
  return found;
}

/**
 * A process's exit status and output, as `spawnSync` gives them. One that
 * runs past `PROCESS_LIMIT` is stopped, which fails its comparison.
 */
function run(command, args, { cwd, env, input, limit = PROCESS_LIMIT }) {
  const done = timing?.child(command);
  const result = new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, timeout: limit });
    const ending = bounded(child);
    const [stdout, stderr] = [[], []];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    // A process that cannot start is an answer that fails, not an exception
    // that would stop the other comparisons.
    child.on("error", (error) => resolve({ status: null, stdout: Buffer.alloc(0), stderr: Buffer.from(String(error)) }));
    child.on("close", (status, signal) => resolve({
      status, stdout: Buffer.concat(stdout), stderr: Buffer.concat([...stderr, Buffer.from(ending(signal))]),
    }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
  return done ? result.finally(done) : result;
}

/** Git as import reads a repository: every object as stored, no replacement. */
function git(cwd, args, env, input) {
  const done = timing?.child("git");
  const result = spawnSync("git", args, {
    cwd, env: env({ GIT_NO_REPLACE_OBJECTS: "1" }), input, encoding: "buffer", maxBuffer: 256 * 1024 * 1024,
  });
  done?.();
  return result;
}

function gitAsync(cwd, args, env, input, limit) {
  return run("git", args, { cwd, env: env({ GIT_NO_REPLACE_OBJECTS: "1" }), input, limit });
}

let gitless = null;

/**
 * `environment` with a `PATH` that holds no Git, so that a process started
 * in it fails if it starts Git: a native repository runs none (ADR-0044
 * item 2).
 */
export function withoutGit(environment) {
  if (gitless === null) {
    gitless = fs.mkdtempSync(path.join(os.tmpdir(), "cst-no-git-"));
    const made = gitless;
    process.on("exit", () => fs.rmSync(made, { recursive: true, force: true }));
  }
  const kept = Object.entries(environment).filter(([name]) => name.toUpperCase() !== "PATH");
  return { ...Object.fromEntries(kept), PATH: gitless };
}

/**
 * `cst` reading a native repository without Git, so each comparison also
 * shows that a native read runs no Git process.
 */
function read(cwd, args, env, limit, input) {
  return run(cstCommand, [...cstPrefix(), ...args], { cwd, env: withoutGit(env(OPT_IN)), limit, input });
}

/** Runs `jobs`, each a function returning a promise, `width` at a time. */
async function pool(jobs, width) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
    while (next < jobs.length) {
      await jobs[next++]();
    }
  }));
}

/** Imports one repository and compares N1's answers on the copy with Git's. */
async function compare(repository, destination, { env, file, testName }) {
  const where = `${file} › ${testName} › ${repository.path}`;
  // Each destination is unique under the suite's disposable copies directory.
  const cost = `${destination}-cost.json`;
  const options = timing ? { ...OPT_IN, CAUSET_TRACE: "1", CAUSET_TEST_IMPORT_REPORT: cost } : OPT_IN;
  const imported = await run(cstCommand, [...cstPrefix(), "import", repository.path, destination], {
    cwd: path.dirname(destination), env: env(options),
  });
  timing?.imported(cost, imported);
  if (imported.status !== 0) {
    const reason = imported.stderr.toString().trim();
    const listed = REFUSALS.some((refusal) => refusal.file === file && refusal.test === testName
      && reason.includes(refusal.refusal));
    return listed ? [] : [`${where}: import refused, and REFUSALS does not list it: ${reason}`];
  }
  return compareCopy(repository, destination, { env, where, undo: true });
}

/** At most how many bytes of Git's objects a comparison holds at once. */
const HELD = 64 * 1024 * 1024;

/**
 * N1's answers on `destination`, an import of `repository` (`{ path,
 * common }`), against Git's on it: the problems found, each starting with
 * `where`. `width` is how many of the ref and tree answers run at a time;
 * the object groups run one after another. `limit` bounds the
 * processes that read every object: the reconstruction check, and each
 * group's `cat-file --batch`. Every `cst` here runs without Git.
 */
export async function compareCopy(repository, destination, { env, where, width = os.availableParallelism(), limit, undo = false }) {
  timing?.phase("verify");
  const verified = await read(destination, ["import", "--verify"], env, limit);
  if (verified.status !== 0) {
    return [`${where}: import --verify failed: ${verified.stderr}`];
  }
  // Git answers for the common directory, so HEAD is the main worktree's,
  // which is the HEAD import records. It runs where no file is named like a
  // revision: inside a Git directory, `rev-parse HEAD` of an unborn branch
  // would name the file `HEAD` instead of failing.
  timing?.phase("refs");
  const inGit = (args) => ["--git-dir", repository.common, ...args];
  const neutral = path.dirname(destination);
  const format = git(neutral, inGit(["rev-parse", "--show-object-format"]), env).stdout.toString().trim();
  const rows = names(destination, format);
  const id = format === "sha1" ? "[0-9a-f]{40}" : "[0-9a-f]{64}";
  const swap = (pattern) => (text) => text.replace(pattern, (whole, before, git, after) =>
    rows.has(git) ? `${before}${rows.get(git)}${after}` : whole);
  // Only the IDs each answer names objects by are translated: a blob's bytes,
  // a commit's message and a tree entry's name stay Git's, whatever they hold.
  const entries = swap(new RegExp(`^(\\d+ \\w+ )(${id})([ \t])`, "gm"));
  const refs = swap(new RegExp(`^()(${id})( )`, "gm"));
  const lines = swap(new RegExp(`^()(${id})()$`, "gm"));
  const problems = [];
  const differs = (shown, expected, answered) => {
    // A panic or a signal is cst failing, whatever Git did.
    if (answered.status === null || answered.status === 101) {
      problems.push(`${where}: ${shown}: cst ended with ${answered.status ?? "a signal"}: ${answered.stderr}`);
      return;
    }
    if ((expected.status === 0) !== (answered.status === 0)) {
      problems.push(`${where}: ${shown}: git exits ${expected.status}, cst ${answered.status}: ${answered.stderr}`);
      return;
    }
    const wanted = expected.stdout.toString("latin1");
    const got = answered.stdout.toString("latin1");
    if (got !== wanted) {
      problems.push(`${where}: ${shown}: ${textDifference(wanted, got)}`);
    }
  };
  const jobs = [];
  const same = (gitArgs, cstArgs, translate) => jobs.push(async () => {
    // Ref and tree jobs share a pool. Both children start before the
    // first await, and retain their job's phase even if another starts.
    const done = timing?.begin(gitArgs[0] === "ls-tree" ? "trees" : "refs");
    const [expected, answered] = await Promise.all([gitAsync(neutral, inGit(gitArgs), env), read(destination, cstArgs, env)]);
    const answer = translate(expected.stdout.toString("latin1"));
    differs(`git ${gitArgs.join(" ")}`, { status: expected.status, stdout: Buffer.from(answer, "latin1") }, answered);
    done?.();
  });
  same(["for-each-ref"], ["for-each-ref"], refs);
  same(["rev-parse", "HEAD"], ["rev-parse", "HEAD"], lines);
  same(["rev-parse", "--symbolic-full-name", "HEAD"], ["rev-parse", "--symbolic-full-name", "HEAD"], (text) => text);
  same(["rev-parse", "--all"], ["rev-parse", "--all"], lines);
  // Each tree a ref names, listed whole: every tree object is also printed
  // on its own below, so listing every commit's would only repeat them.
  const tips = new Set(git(neutral, inGit(["rev-parse", "--all"]), env).stdout.toString().split("\n").filter(Boolean));
  for (const tip of tips) {
    if (rows.has(tip)) {
      same(["ls-tree", "-r", "-t", "-l", tip], ["ls-tree", "-r", "-t", "-l", rows.get(tip)], entries);
    }
  }
  timing?.phase();
  await pool(jobs.splice(0), width);
  timing?.phase("objects");
  // Every object's type, size and Git bytes, read by as few processes on
  // each side as hold at most `HELD` bytes each: one `git cat-file --batch`
  // and one `cst cat-file --batch` per group, compared object by object
  // before the next group is read (#346).
  const ids = [...rows.keys()];
  const sizes = ids.length === 0 ? { status: 0, stdout: Buffer.alloc(0) }
    : git(neutral, inGit(["cat-file", "--batch-check=%(objectsize)"]), env, Buffer.from(`${ids.join("\n")}\n`));
  const sized = (sizes.stdout ?? "").toString().split("\n").filter(Boolean).map(Number);
  if (sizes.status !== 0 || sized.length !== ids.length || sized.some((size) => !Number.isSafeInteger(size))) {
    problems.push(`${where}: git cat-file --batch-check sized ${sized.length} of the ${ids.length} objects the alias map names: ${sizes.error ?? sizes.stderr}`);
    return problems;
  }
  for (let at = 0; at < ids.length;) {
    const group = [];
    for (let held = 0; at < ids.length && (group.length === 0 || held + sized[at] <= HELD); at++) {
      group.push(ids[at]);
      held += sized[at];
    }
    const [listed, answered] = await Promise.all([
      gitAsync(neutral, inGit(["cat-file", "--batch", "--buffer"]), env, Buffer.from(`${group.join("\n")}\n`)),
      read(destination, ["cat-file", "--batch", "--buffer"], env, limit, Buffer.from(`${group.map((gitId) => rows.get(gitId)).join("\n")}\n`)),
    ]);
    const objects = listed.status === 0 ? parseBatch(listed.stdout) : [];
    if (objects.length !== group.length) {
      problems.push(`${where}: git cat-file --batch read ${objects.length} of ${group.length} objects the alias map names: ${listed.error ?? listed.stderr}`);
      return problems;
    }
    const shown = `cat-file --batch of ${group.length} objects from ${group[0]}`;
    if (answered.status !== 0) {
      problems.push(`${where}: ${shown}: cst ended with ${answered.status ?? "a signal"}: ${answered.stderr}`);
      return problems;
    }
    const native = parseBatch(answered.stdout);
    const quoted = (bytes) => JSON.stringify(bytes.toString("latin1").slice(0, SHOWN_BYTES));
    let differing = 0;
    for (let at = 0; at < objects.length && differing < SHOWN_OBJECTS; at++) {
      const { name: gitId, type, bytes } = objects[at];
      const got = native[at];
      if (!got || got.name !== rows.get(gitId) || got.type !== type || !got.bytes?.equals(bytes)) {
        differing += 1;
        const answer = got ? `${got.name} ${got.type} ${got.bytes?.length ?? ""} ${got.bytes ? quoted(got.bytes) : ""}`.trim() : "nothing";
        problems.push(`${where}: ${shown}: git answers ${gitId} as ${rows.get(gitId)} ${type} ${bytes.length} ${quoted(bytes)}, cst ${answer}`);
      }
    }
    if (differing === 0 && native.length !== objects.length) {
      problems.push(`${where}: ${shown}: cst answered ${native.length} objects, git ${objects.length}`);
    }
  }
  timing?.phase("history");
  problems.push(...await compareHistory({ repository, destination, env, where, width, limit, undo, rows, format, id, neutral, inGit, differs, refs, lines }));
  return problems;
}

/**
 * Every field `cst branch` and `cst tag --format` have, one name a line:
 * those of `cst for-each-ref` but `%(HEAD)`, which reads what is no name.
 * The fields that are IDs come last, between `%1e` and `%1f`, so that only
 * they are translated and a name holding an ID stays Git's.
 */
const NAME_FIELDS = "[%(refname)][%(refname:short)][%(refname:lstrip=1)][%(refname:rstrip=-2)][%(symref)][%(symref:short)]"
  + "[%(objecttype)][%(objectsize)][%(numparent)][%(*objecttype)]"
  + "%1e%(objectname) %(tree) %(parent) %(object) %(*objectname)%1f";

/**
 * The `log` and `show` template the comparison prints every commit with:
 * each placeholder that prints the same on every host, with full IDs only,
 * between `%x1e` and `%x1f`, so that only they are translated and a message
 * naming an ID stays Git's. Left out: abbreviations, whose length depends on
 * what else the repository holds (native-log.test.js compares them);
 * relative dates, which depend on the clock; `%B`, which Git reads past the
 * end of a commit with no message (#453); and padding, which cst refuses for
 * text that is not ASCII (#454).
 */
const HISTORY_FORMAT = "tformat:%x1e%H %T %P%x1f[%an][%ae][%al][%ad][%aD][%at][%ai][%aI][%as]"
  + "[%cn][%ce][%cl][%cd][%cD][%ct][%ci][%cI][%cs][%e][%s][%f]%n[%b][%(trailers)]%x1d";

/** How many revisions one `log` or `show` names, to keep within Windows' command line. */
const REVISIONS = 64;

/** The ref families whose records the Git-backed cst reads, current and legacy. */
const RECORD_REFS = ["refs/notes/causet", "refs/causet/", "refs/notes/vcs-lab", "refs/vcs-lab/"];

/**
 * The parked facts the validators accept that the copy may report unused
 * where the original uses them (facts.md §3.3, §5.6): a repeated copy, and a
 * record import cannot take because it is outside the canonical profile,
 * such as one holding a fraction, which the generator makes on purpose. A
 * reason-02 record of any other cause, or of none, is a difference: a
 * missing object means the store lacks what Git holds, an import bug.
 */
const PUT_BACK = [{ reason: "03" }, { reason: "02", cause: "non-canonical" }];

/** The copy's record reads the probe's restore must leave as they were. */
const PROBE_RECORD_READS = [
  ["metadata", "validate", "--json"],
  ["metadata", "status", "--json"],
  ["receipts", "--json"],
];

/** Who the probe's writes name: an operation's actor (ADR-0047 decisions 3 and 10). */
const PROBE_ACTOR = ["--actor", "Native Kind <native-kind@example.com>", "--kind", "agent"];

/**
 * N2's answers on `destination` against the original's (ADR-0047 decision
 * 17, #428): the names `cst branch` and `cst tag` list, the history `cst log`
 * walks and `cst show` shows, each against Git's, and the records `cst
 * metadata`, `cst receipts` and `cst provenance` read, against the
 * Git-backed cst's. `cst op log`, `cst op show`, and the `--json` forms of
 * `cst branch`, `cst log` and `cst show` have no original, so they need only
 * answer, in JSON. With `undo`, the copy is also written and undone, and
 * restored, and its names must then answer as the original's do again, and
 * its own record reads as they did before: the copy is left changed, so only
 * a caller that reads it no more asks for it.
 * Every `cst` here runs without Git.
 */
async function compareHistory({ repository, destination, env, where, width, limit, undo, rows, format, id, neutral, inGit, differs, refs, lines }) {
  const problems = [];
  const report = (problem) => problems.push(`${where}: ${problem}`);
  const translate = (text) => text.replace(new RegExp(`\\b${id}\\b`, "g"), (gitId) => rows.get(gitId) ?? gitId);
  // Only what sits between `%x1e` and `%x1f` is IDs.
  const translateIds = (text) => text.replace(/\x1e([^\x1f]*)\x1f/g, (whole, ids) => `\x1e${translate(ids)}\x1f`);
  const jobs = [];
  const compareNames = (stage = "") => {
    // Git's `branch` lists a detached HEAD as a line of its own, which is no
    // name (operations.md §2.3).
    const named = (text) => text.split("\n").filter((line) => !line.startsWith("[(")).join("\n");
    const pairs = [
      [["branch", "-a", `--format=${NAME_FIELDS}`], (text) => translateIds(named(text))],
      [["tag", `--format=${NAME_FIELDS}`], translateIds],
    ];
    return pairs.map(([args, shape]) => async () => {
      const [expected, answered] = await Promise.all([gitAsync(neutral, inGit(args), env), read(destination, args, env)]);
      differs(`git ${args.join(" ")}${stage}`, { status: expected.status, stdout: Buffer.from(shape(expected.stdout.toString("latin1")), "latin1") }, answered);
    });
  };
  jobs.push(...compareNames());

  // The commits and annotated tags the names reach, as Git names them.
  const listed = git(neutral, inGit(["for-each-ref", "--format=%(objectname) %(objecttype)", "refs/heads/", "refs/tags/", "refs/remotes/"]), env);
  const named = [...new Set(listed.stdout.toString().split("\n").filter(Boolean))].map((line) => line.split(" "));
  const peeled = named.length === 0 ? []
    : git(neutral, inGit(["cat-file", "--batch-check=%(objectname)"]), env, Buffer.from(named.map(([object]) => `${object}^{commit}\n`).join("")))
      .stdout.toString().split("\n").filter(Boolean);
  // `log` walks from each commit a name reaches, a tag's included; `show`
  // shows each annotated tag of a commit, since it refuses a tag of a tree
  // or a blob (reading.md §4).
  const commits = [];
  const tags = [];
  named.forEach(([object, type], at) => {
    if (!/^[0-9a-f]+$/.test(peeled[at] ?? "")) return;
    commits.push(peeled[at]);
    if (type === "tag") tags.push(object);
  });
  const walked = independent([...new Set(commits)], { env, neutral, inGit });
  for (const [command, objects] of [["log", walked], ["show", tags]]) {
    for (let at = 0; at < objects.length; at += REVISIONS) {
      const group = objects.slice(at, at + REVISIONS).filter((object) => rows.has(object));
      const args = command === "log" ? ["log", `--format=${HISTORY_FORMAT}`] : ["show", "-s", `--format=${HISTORY_FORMAT}`];
      jobs.push(async () => {
        const [expected, answered] = await Promise.all([
          gitAsync(neutral, inGit([...args, ...group]), env, undefined, limit),
          read(destination, [...args, ...group.map((object) => rows.get(object))], env, limit),
        ]);
        differs(`git ${command} of ${group.length} from ${group[0]}`, { status: expected.status, stdout: Buffer.from(translateIds(expected.stdout.toString("latin1")), "latin1") }, answered);
      });
    }
  }
  // The reads with no original need only answer, without Git, in JSON: the
  // operation log, the names, and the history from the tips and tags `log`
  // and `show` read above, as many at a time and as bounded.
  const mustAnswer = (args, shown = `cst ${args.join(" ")}`, bound) => jobs.push(async () => {
    const answered = await read(destination, args, env, bound);
    if (answered.status !== 0) {
      report(`${shown} exits ${answered.status ?? "with a signal"}: ${answered.stderr}`);
      return;
    }
    try {
      JSON.parse(answered.stdout.toString());
    } catch {
      report(`${shown} prints no JSON: ${JSON.stringify(answered.stdout.toString().slice(0, 300))}`);
    }
  });
  mustAnswer(["op", "log", "--json"]);
  mustAnswer(["op", "show", "--json"]);
  mustAnswer(["branch", "--json"]);
  for (const [command, objects] of [["log", walked], ["show", tags]]) {
    for (let at = 0; at < objects.length; at += REVISIONS) {
      const group = objects.slice(at, at + REVISIONS).filter((object) => rows.has(object));
      if (group.length === 0) continue;
      mustAnswer([command, "--json", ...group.map((object) => rows.get(object))], `cst ${command} --json of ${group.length} from ${group[0]}`, limit);
    }
  }
  await pool(jobs.splice(0), width);
  timing?.phase("records");
  problems.push(...await compareRecords({ repository, destination, env, where, format, rows, neutral, inGit }));

  if (undo && commits.length > 0) {
    timing?.phase("undo");
    let stage = "";
    const nameReads = () => {
      const reads = [];
      const same = (args, shape) => reads.push(async () => {
        const [expected, answered] = await Promise.all([gitAsync(neutral, inGit(args), env), read(destination, args, env)]);
        differs(`git ${args.join(" ")}${stage}`, { status: expected.status, stdout: Buffer.from(shape(expected.stdout.toString("latin1")), "latin1") }, answered);
      });
      same(["for-each-ref"], refs);
      same(["rev-parse", "--all"], lines);
      return [...reads, ...compareNames(stage)];
    };
    const write = async (args) => {
      const answered = await read(destination, args, env);
      if (answered.status !== 0) report(`cst ${args.join(" ")} exits ${answered.status}: ${answered.stderr}`);
      return answered.status === 0;
    };
    const taken = new Set(git(neutral, inGit(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"]), env).stdout.toString().split("\n"));
    let probe = "causet-native-kind-probe";
    while (taken.has(probe)) probe += "-";
    const at = rows.get(commits[0]);
    const operations = await read(destination, ["op", "log", "--json"], env);
    const imported = operations.status === 0 ? JSON.parse(operations.stdout.toString()).operations.at(-1)?.id : undefined;
    // An operation's view holds both fact-log chains' heads beside the names
    // (operations.md §3), so a restore puts back the records the copy read
    // before the probe, as it read them.
    const recordReads = () => Promise.all(PROBE_RECORD_READS.map((args) => read(destination, args, env)));
    const before = await recordReads();
    if (await write(["branch", ...PROBE_ACTOR, probe, at]) && await write(["op", "undo", ...PROBE_ACTOR])) {
      stage = ", after cst op undo";
      await pool(nameReads(), width);
    }
    if (imported && await write(["branch", ...PROBE_ACTOR, probe, at]) && await write(["op", "restore", ...PROBE_ACTOR, imported])) {
      stage = ", after cst op restore";
      await pool(nameReads(), width);
      (await recordReads()).forEach((after, index) => {
        const shown = `cst ${PROBE_RECORD_READS[index].join(" ")}${stage}`;
        if (after.status !== before[index].status) {
          report(`${shown}: exits ${before[index].status} before the probe and ${after.status} after: ${after.stderr}`);
        } else if (!after.stdout.equals(before[index].stdout)) {
          report(`${shown}: ${changed(before[index].stdout.toString("latin1"), after.stdout.toString("latin1"))}`);
        }
      });
    }
  }
  return problems;
}

/** At most how many differences of one record document a comparison reports. */
const SHOWN_DIFFERENCES = 50;

/**
 * The record reads compared, each a `cst` command run with `--json`. The
 * copy's `metadata validate` comes first: what it reports unused is what
 * `receipts` and `provenance` may leave out.
 */
const RECORD_READS = [
  ["metadata", "validate", "--json"],
  ["metadata", "status", "--json"],
  ["receipts", "--json"],
  ["provenance", "--all", "--json"],
];

/**
 * The records the copy reads against those the Git-backed cst reads on the
 * original, when the original has any ref of `RECORD_REFS`: `RECORD_READS`,
 * each `--json` document as the original's, by the rules facts.md gives the
 * copy (`asCopy`, `withEmptyDisputes`, `withoutParkedFacts`,
 * `sameRecords`). They are compared in Git's IDs, the copy's native IDs read
 * back as the Git IDs they stand for (`gitIds`): which of the original's Git
 * IDs a reader shows as native ones depends on the command, and a ref's name
 * may hold one. The Git-backed cst runs in a bare scratch repository that
 * borrows the original's objects and holds what import reads of it
 * (`borrow`), since even a read of it may write causet state: the original
 * stays as its test left it. A history only under the legacy names is read
 * as `cst migrate` leaves the scratch copy, since the Git-backed cst refuses
 * it unmigrated and a native repository reads it under the current names
 * (facts.md §5.6); one whose notes moved under both names since a migration
 * is not read, as the Git-backed cst reads it only once a person chooses.
 */
async function compareRecords({ repository, destination, env, where, format, rows, neutral, inGit }) {
  const listed = git(neutral, inGit(["for-each-ref", "--format=%(refname)", ...RECORD_REFS]), env);
  const recordRefs = listed.stdout.toString().split("\n").filter(Boolean);
  if (recordRefs.length === 0) return [];
  const problems = [];
  const report = (problem) => problems.push(`${where}: ${problem}`);
  const scratch = `${destination}-original`;
  const work = `${destination}-work`;
  // Include legacy migration in setup. Ref discovery and cleanup stay in
  // the enclosing records phase, even when there is no scratch copy.
  let prepared = timing?.prepare();
  try {
    borrow(repository, scratch, { env, format, neutral, inGit });
    fs.mkdirSync(work, { recursive: true });
    const original = (args) => run(cstCommand, [...cstPrefix(), ...args], {
      cwd: work, env: env({ GIT_DIR: scratch, GIT_WORK_TREE: work, GIT_NO_REPLACE_OBJECTS: "1",
        ...(timing && args[0] !== "migrate" && { CAUSET_TRACE: "1" }) }),
    });
    // The Git-backed cst refuses a history only under the legacy names until
    // it is migrated, and reads one with a ref under the current names too.
    const legacyOnly = recordRefs.every((name) => name.startsWith("refs/vcs-lab/") || name === "refs/notes/vcs-lab");
    if (legacyOnly) {
      const migrated = await original(["migrate"]);
      // A history whose notes moved under both names since a migration has
      // no original answer: the Git-backed cst reads its records only once
      // a person chooses between them.
      if (migrated.status !== 0 && migrated.stderr.toString().includes("cst migrate will not choose between them")) {
        return problems;
      }
      if (migrated.status !== 0) {
        report(`the Git-backed cst migrate of the original's copy exits ${migrated.status}: ${migrated.stderr}`);
        return problems;
      }
    }
    // The disputed copies whose ref names empty content, under the current
    // names, as the Git-backed cst reads them once migrated.
    const disputes = git(neutral, inGit(["for-each-ref", "--format=%(refname) %(objecttype) %(objectsize)",
      "refs/causet/quarantine/", "refs/vcs-lab/quarantine/"]), env);
    const emptyDisputes = new Set(disputes.stdout.toString().split("\n")
      .filter((line) => line.endsWith(" blob 0"))
      .map((line) => line.slice(0, -" blob 0".length).replace(/^refs\/vcs-lab\//, "refs/causet/")));
    const back = gitIds(destination, format, rows);
    // `HEAD` is no name, so a detached `HEAD`'s commit gets a native commit
    // only when a root reaches it (commits.md §5.1), and `provenance`, which
    // reads `HEAD`, refuses one no name reaches.
    const head = git(neutral, inGit(["rev-parse", "--verify", "-q", "HEAD^{commit}"]), env);
    const headUnnamed = head.status === 0 && git(neutral, inGit(["for-each-ref", "--count=1", "--format=%(refname)",
      "--contains", head.stdout.toString().trim(), "refs/heads/", "refs/tags/", "refs/remotes/"]), env).stdout.length === 0;
    let unused = null;
    prepared?.();
    prepared = undefined;
    for (const args of RECORD_READS) {
      if (args[0] === "provenance" && headUnnamed) continue;
      const shown = `cst ${args.join(" ")}`;
      // One at a time on the original's side, whose reads may write its state.
      const gitDone = timing?.record("gitBacked", args);
      const expected = await original(args);
      gitDone?.(expected);
      const nativeDone = timing?.record("native", args);
      const answered = await read(destination, args, env);
      nativeDone?.();
      if (answered.status === null || answered.status === 101) {
        report(`${shown}: cst ended with ${answered.status ?? "a signal"}: ${answered.stderr}`);
        continue;
      }
      const fromOriginal = outputOf(expected.stdout.toString());
      const fromCopy = outputOf(answered.stdout.toString());
      const originalDocument = fromOriginal.document;
      const got = back(fromCopy.document);
      // What the copy reports unused, whatever the original made of it.
      if (args[1] === "validate" && got !== null) unused = unusedRecords(structuredClone(got));
      if (originalDocument === null || got === null) {
        const said = `${expected.stderr}${expected.stdout.toString().slice(0, 300)} against ${answered.stderr}${answered.stdout.toString().slice(0, 300)}`;
        // Both refused: they agree when they fail for the same reason, which
        // is the envelope's `code`, though their messages need not read
        // alike.
        if (originalDocument === null && got === null && expected.status !== 0 && answered.status !== 0) {
          if (fromOriginal.code !== null && fromOriginal.code === fromCopy.code) continue;
          const shownCode = (code) => (code === null ? "no envelope" : `code ${code}`);
          report(`${shown}: both refuse, the original exiting ${expected.status} with ${shownCode(fromOriginal.code)}, the copy ${answered.status} with ${shownCode(fromCopy.code)}: ${said}`);
          continue;
        }
        report(`${shown}: the original exits ${expected.status}, the copy ${answered.status}: ${said}`);
        continue;
      }
      // Two documents are compared whatever their exit codes, each
      // difference a problem of its own, so that a known difference hides no
      // other.
      if (expected.status !== answered.status) report(`${shown}: the original exits ${expected.status}, the copy ${answered.status}`);
      const wanted = asCopy(originalDocument, got);
      if (args[0] === "metadata") {
        for (const found of differences(withEmptyDisputes(wanted, emptyDisputes), withoutParkedFacts(got), SHOWN_DIFFERENCES)) {
          report(`${shown}: ${found}`);
        }
      } else if (args[0] === "receipts") {
        problems.push(...sameRecords(wanted, got, (entry) => unused?.left(entry.attachedTo, entry.id) ?? false)
          .map((problem) => `${where}: ${shown}: ${problem}`));
      } else {
        const { entries: wantedEntries = [], ...wantedRest } = wanted ?? {};
        const { entries: gotEntries = [], ...gotRest } = got ?? {};
        for (const found of differences(wantedRest, gotRest, SHOWN_DIFFERENCES)) report(`${shown}: ${found}`);
        problems.push(...sameRecords(wantedEntries, gotEntries, (entry) => unused?.left(null, entry.id) ?? false)
          .map((problem) => `${where}: ${shown}: ${problem}`));
      }
    }
  } finally {
    prepared?.();
    for (const made of [scratch, work]) fs.rmSync(made, { recursive: true, force: true, maxRetries: 3 });
  }
  return problems;
}

/**
 * A record read's output, as a `document`, or as a refusal: a
 * `causet.error/v1` envelope, whose `code` is kept, or no JSON at all, which
 * has none. A metadata report that finds errors is still a document, and
 * exits 1.
 */
function outputOf(output) {
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    return { document: null, code: null };
  }
  if (value?.schema === "causet.error/v1") {
    return { document: null, code: typeof value.code === "string" ? value.code : null };
  }
  return { document: value, code: null };
}

/**
 * The copy's metadata report as the original makes it: facts.md §5.6 reports
 * a parked fact of reason `02` or `03` the validators accept, such as a
 * record holding a fraction, unused, with a `parked-fact` warning naming its
 * reason and, for `02`, its cause, where the original uses it. Each record
 * `PUT_BACK` names is put back as the original reports it, valid and counted
 * as accepted, and its warning removed; every other difference stays, a
 * `parked-fact` warning of any other reason or cause, or of none, included.
 */
export function withoutParkedFacts(report) {
  const parked = (report?.diagnostics ?? []).filter((diagnostic) => diagnostic.code === "parked-fact"
    && PUT_BACK.some((each) => each.reason === diagnostic.reason && each.cause === diagnostic.cause));
  if (parked.length === 0) return report;
  const notes = report.scopes?.sharedPortable?.notes;
  const adjust = (holder, name, by) => {
    if (holder && typeof holder[name] === "number") holder[name] += by;
  };
  const restored = new Set();
  for (const diagnostic of parked) {
    const record = notes?.records?.find((each) => each.attachment === diagnostic.attachment && each.id === diagnostic.subject
      && each.valid === false && isDeepStrictEqual(each.diagnostics, ["parked-fact"]));
    if (!record) continue;
    record.valid = true;
    record.diagnostics = [];
    adjust(notes, "acceptedCount", 1);
    adjust(notes, "quarantinedCount", -1);
    adjust(report.summary, "warnings", -1);
    adjust(report.summary, "acceptedPortableRecords", 1);
    adjust(report.summary, "quarantinedPortableRecords", -1);
    restored.add(diagnostic);
  }
  report.diagnostics = report.diagnostics.filter((diagnostic) => !restored.has(diagnostic));
  return report;
}

/**
 * The original's metadata report as the copy makes it for the disputed
 * copies in `empty`, the quarantine refs that name empty content: a fact of
 * reason `04` holds the ref's blob, so one that holds no bytes is reported
 * as a missing parked blob, whether its ref named no content or empty
 * content (facts.md §5.6), where the original reports empty content as a
 * malformed record.
 */
export function withEmptyDisputes(report, empty) {
  for (const diagnostic of report?.diagnostics ?? []) {
    if (diagnostic.scope === "shared-local" && empty.has(diagnostic.subject)
      && typeof diagnostic.message === "string" && diagnostic.message.endsWith("is not readable: malformed-record.")) {
      diagnostic.message = diagnostic.message.replace(/malformed-record\.$/, "missing-parked-blob.");
    }
  }
  return report;
}

/**
 * What the copy's `metadata validate --json` report says no reader may
 * take: `left(attachment, id)` is whether a record or note the copy leaves
 * out of `receipts` or `provenance` is one it reports unused. A record is
 * named by its ID, and its attachment when given; one with no ID by its
 * attachment, as an unused record there with no ID; a note that is no
 * container, which has no ID, by its attachment's `malformed-record`.
 */
export function unusedRecords(report) {
  const records = report?.scopes?.sharedPortable?.notes?.records ?? [];
  const malformed = new Set((report?.diagnostics ?? [])
    .filter((diagnostic) => diagnostic.code === "malformed-record")
    .map((diagnostic) => diagnostic.attachment ?? diagnostic.subject));
  return {
    left(attachment, id) {
      if (id === undefined || id === null) {
        return attachment !== null && (malformed.has(attachment) || records.some((record) => record.attachment === attachment
          && (record.id === undefined || record.id === null) && record.valid === false));
      }
      return records.some((record) => record.id === id && record.valid === false
        && (attachment === null || record.attachment === attachment));
    },
  };
}

/** `value` as JSON with its members in order, so equal values print alike. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The problems of `got`, the records the copy lists, against `wanted`, the
 * original's, in any order: the record source orders a subject's records by
 * `createdAt`, then by their bytes (facts.md §4.2). The copy lists only
 * records it took as facts, so each of the original's it leaves out must be
 * one `left` says no reader may take; it may list none the original does not.
 */
export function sameRecords(wanted, got, left) {
  if (!Array.isArray(wanted) || !Array.isArray(got)) return differences(wanted, got);
  const remaining = new Map();
  for (const entry of wanted) {
    const key = canonical(entry);
    remaining.set(key, [...(remaining.get(key) ?? []), entry]);
  }
  const problems = [];
  for (const entry of got) {
    const key = canonical(entry);
    const held = remaining.get(key);
    if (held?.length) held.pop();
    else problems.push(`the copy lists ${key.slice(0, 400)}, which the original does not`);
  }
  for (const entry of [...remaining.values()].flat()) {
    if (!left(entry)) problems.push(`the copy leaves out ${canonical(entry).slice(0, 400)}, which it does not report unused`);
  }
  return problems;
}

/**
 * A function giving a JSON value with each native ID of an imported object
 * in its strings as that object's Git ID, wherever in a string it stands: a
 * metadata report shows every Git ID it prints as a native ID, inside a
 * ref's name or a message too (facts.md §5.6), where a record shows one only
 * in a member its schema makes an object ID (§3.2). Through `rows`,
 * Git ID → native commit or tag where it has one, and the alias map of the
 * store at `destination`, Git ID → its object, for one whose native commit
 * a record does not name, such as a resolution's carrier (facts.md §5.5).
 */
function gitIds(destination, format, rows) {
  const reverse = new Map();
  for (const [gitId, native] of aliases(destination, format)) reverse.set(native, gitId);
  for (const [gitId, native] of rows) reverse.set(native, gitId);
  const back = (value) => {
    if (typeof value === "string") return value.replace(/\b[0-9a-f]{64}\b/g, (native) => reverse.get(native) ?? native);
    if (Array.isArray(value)) return value.map(back);
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, back(member)]));
    return value;
  };
  return back;
}

/** The shared-local files import reads, under the current names and the legacy ones. */
const SHARED_LOCAL_FILES = [["causet", "dispositions.json"], ["vcs-lab", "dispositions.json"]];

/**
 * Makes `scratch` a bare repository that reads `repository`'s objects
 * through its alternates and holds its refs and `HEAD`, symbolic ones as
 * symbolic, and the shared-local files import reads: what an import of it
 * reads.
 */
function borrow(repository, scratch, { env, format, neutral, inGit }) {
  const made = (args, input) => {
    const result = git(neutral, ["--git-dir", scratch, ...args], env, input);
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} for the original's copy: ${result.stderr}`);
    return result;
  };
  const init = git(neutral, ["init", "--bare", "--quiet", `--object-format=${format}`, scratch], env);
  if (init.status !== 0) throw new Error(`git init of the original's copy: ${init.stderr}`);
  fs.writeFileSync(path.join(scratch, "objects", "info", "alternates"), `${path.join(repository.common, "objects")}\n`);
  const refs = git(neutral, inGit(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)"]), env).stdout;
  const updates = [];
  for (const line of splitLines(refs)) {
    const [name, object, target] = splitAt(line, 0);
    if (target.length > 0) made(["symbolic-ref", name.toString("latin1"), target.toString("latin1")]);
    else updates.push(Buffer.concat([Buffer.from("update "), name, Buffer.from("\0"), object, Buffer.from("\0\0")]));
  }
  if (updates.length > 0) made(["update-ref", "-z", "--stdin"], Buffer.concat(updates));
  const symbolic = git(neutral, inGit(["symbolic-ref", "-q", "HEAD"]), env);
  if (symbolic.status === 0) {
    made(["symbolic-ref", "HEAD", symbolic.stdout.toString("latin1").trim()]);
  } else {
    const head = git(neutral, inGit(["rev-parse", "--verify", "-q", "HEAD"]), env);
    if (head.status === 0) made(["update-ref", "--no-deref", "HEAD", head.stdout.toString().trim()]);
  }
  for (const [runtime, name] of SHARED_LOCAL_FILES) {
    const from = path.join(repository.common, runtime, name);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.join(scratch, runtime), { recursive: true });
    fs.copyFileSync(from, path.join(scratch, runtime, name));
  }
}

/** `output`'s lines, as buffers, without their line feeds. */
function splitLines(output) {
  const lines = [];
  for (let at = 0; at < output.length;) {
    const end = output.indexOf(0x0a, at);
    lines.push(output.subarray(at, end < 0 ? output.length : end));
    at = end < 0 ? output.length : end + 1;
  }
  return lines;
}

/** `line` split at each `byte`. */
function splitAt(line, byte) {
  const parts = [];
  let at = 0;
  for (let end = line.indexOf(byte); end >= 0; end = line.indexOf(byte, at)) {
    parts.push(line.subarray(at, end));
    at = end + 1;
  }
  parts.push(line.subarray(at));
  return parts;
}

/**
 * The original's `--json` document as the copy gives it, `answered` being
 * the copy's: a metadata report names the copy's root, and what a native
 * repository does not have yet is reported empty, as facts.md §5.6 says:
 * worktree-private state and tracked specification manifests, which wait for
 * N3's working copy, and the workspace registry, which is not imported; and
 * the dispositions are a registry of `causet.dispositions/v1`; and no
 * migration warning arises.
 */
function asCopy(report, answered) {
  if (report?.schema?.startsWith?.("causet.metadata-") && report.repository && answered?.repository) {
    report.repository.root = answered.repository.root;
    // The sections a native repository reports empty, as native_metadata.rs
    // makes them: the copy's must be these.
    const empty = (holder, name, value) => {
      if (holder?.[name] !== undefined) holder[name] = value;
    };
    empty(report.scopes, "worktreePrivate", { worktreeCount: 0, pendingOperationCount: 0, forecastCount: 0, worktrees: [] });
    empty(report.scopes, "trackedPortable", { manifestCount: 0, bySchema: {}, consistentCount: 0, manifests: [] });
    empty(report.scopes?.sharedLocal, "workspaceRegistry", { present: false, schema: null, count: 0, workspaces: [] });
    // The copy's dispositions are a registry of `causet.dispositions/v1`,
    // whatever names the original's file was written under.
    empty(report.scopes?.sharedLocal?.dispositions, "schema", "causet.dispositions/v1");
    // No migration warning arises on a native repository, which has no
    // migration window.
    const migration = (report.diagnostics ?? []).filter((diagnostic) => diagnostic.code === "legacy-ref-advanced");
    if (migration.length > 0) {
      report.diagnostics = report.diagnostics.filter((diagnostic) => !migration.includes(diagnostic));
      if (typeof report.summary?.warnings === "number") report.summary.warnings -= migration.length;
    }
  }
  return report;
}

/**
 * Where JSON values `wanted`, the original's, and `got`, the copy's, differ:
 * at most `limit` differences, each a path and both values, none when they
 * are equal. Members are compared whatever their order.
 */
export function differences(wanted, got, limit = 5) {
  const found = [];
  const shown = (value) => (value === undefined ? "nothing" : JSON.stringify(value).slice(0, 300));
  const container = (value) => value !== null && typeof value === "object";
  const walk = (left, right, at) => {
    if (found.length >= limit || isDeepStrictEqual(left, right)) return;
    if (container(left) && container(right) && Array.isArray(left) === Array.isArray(right)) {
      if (Array.isArray(left) && left.length !== right.length) {
        found.push(`${at} has ${left.length} entries on the original and ${right.length} on the copy: ${shown(left)} against ${shown(right)}`);
        return;
      }
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        walk(left[key], right[key], Array.isArray(left) ? `${at}[${key}]` : `${at}.${key}`);
      }
      return;
    }
    found.push(`${at} is ${shown(left)} on the original and ${shown(right)} on the copy`);
  };
  walk(wanted, got, "$");
  return found;
}

/**
 * How `got`, cst's answer, differs from `wanted`, Git's: both from the first
 * line that differs, at most 300 characters of each.
 */
function textDifference(wanted, got) {
  const { left, right, from } = firstDifference(wanted, got);
  return `git answers ${left}, cst ${right}${from}`;
}

/**
 * How `after`, a copy's answer after the probe, differs from `before`, its
 * answer before it, as `textDifference` shows it.
 */
function changed(before, after) {
  const { left, right, from } = firstDifference(before, after);
  return `prints ${left} before the probe and ${right} after${from}`;
}

/** Both texts from the first line that differs, at most 300 characters of each, quoted. */
function firstDifference(left, right) {
  let start = 0;
  let line = 1;
  for (let at = 0; at < Math.min(left.length, right.length) && left[at] === right[at]; at++) {
    if (left[at] === "\n") {
      start = at + 1;
      line += 1;
    }
  }
  return {
    left: JSON.stringify(left.slice(start, start + 300)),
    right: JSON.stringify(right.slice(start, start + 300)),
    from: line > 1 ? ` (from line ${line})` : "",
  };
}

/**
 * The commits of `commits` that no other of them reaches, as Git names them:
 * `log` from these walks every commit `log` from all of them walks. One
 * `rev-list` reads what the commits' parents reach.
 */
function independent(commits, { env, neutral, inGit }) {
  if (commits.length < 2) return commits;
  const reached = git(neutral, inGit(["rev-list", "--stdin"]), env, Buffer.from(commits.map((commit) => `${commit}^@\n`).join("")));
  if (reached.status !== 0) return commits;
  const below = new Set(reached.stdout.toString().split("\n"));
  return commits.filter((commit) => !below.has(commit));
}

/** How many differing objects a group reports, and how many bytes of each. */
const SHOWN_OBJECTS = 10;
const SHOWN_BYTES = 200;

/**
 * `cat-file --batch` output, Git's or cst's: each entry's name, and either
 * its type and bytes or `missing` or `ambiguous` as its type, with no bytes.
 * With `contents` false it reads `--batch-check` output, sizes for bytes.
 */
export function parseBatch(output, { contents = true } = {}) {
  const entries = [];
  let at = 0;
  while (at < output.length) {
    const end = output.indexOf(0x0a, at);
    if (end < 0) break;
    const [name, type, size] = output.subarray(at, end).toString("latin1").split(" ");
    at = end + 1;
    if (type === "missing" || type === "ambiguous") {
      entries.push({ name, type });
      continue;
    }
    if (!/^\d+$/.test(size ?? "")) break;
    if (!contents) {
      entries.push({ name, type, size: Number(size) });
      continue;
    }
    entries.push({ name, type, bytes: output.subarray(at, at + Number(size)) });
    at += Number(size) + 1;
  }
  return entries;
}
