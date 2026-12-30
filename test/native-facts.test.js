/**
 * Native facts and the fact log (#419; ADR-0047 decisions 5-8,
 * docs/native-history/facts.md): import reads the history of
 * `refs/notes/causet` into the fact log, one entry per notes commit, each
 * record a fact with its object IDs translated to native ones. On the native
 * copy, `cst provenance` and `cst receipts` read those facts through the
 * record source and answer as they answer on the Git-backed original, IDs
 * translated, without running Git; and recording a fact changes no native
 * commit's ID.
 */

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { isDeepStrictEqual, promisify } from "node:util";
import { testEnv } from "../test-support/git-environment.js";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";
import { CASES, history as generatedHistory, stream } from "../test-support/generated-histories.js";
import { registry } from "../test-support/model-probe.js";
import { TYPES, addContainer, containers, heldBodies, names, readContainer } from "../test-support/native-store.js";

const created = [];

after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function scratch() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-native-facts-")));
  created.push(parent);
  return parent;
}

const OPT_IN = { CAUSET_EXPERIMENTAL: "native" };

function cst(cwd, args, env = OPT_IN) {
  return spawnSync(cstCommand, [...cstPrefix(), ...args], { cwd, env: testEnv(env), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** The options that run `cst` with no Git on `PATH`, so any Git process it started would fail. */
function withoutGit(cwd) {
  const noGit = fs.mkdtempSync(path.join(scratch(), "no-git-"));
  const env = Object.fromEntries(Object.entries(testEnv(OPT_IN)).filter(([name]) => name.toUpperCase() !== "PATH"));
  env.PATH = noGit;
  return { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
}

/** `cst` with no Git. */
function cstWithoutGit(cwd, args) {
  return spawnSync(cstCommand, [...cstPrefix(), ...args], withoutGit(cwd));
}

/** What each of several reads prints, run side by side with no Git; each must succeed. */
function readsWithoutGit(cwd, reads) {
  const run = promisify(execFile);
  return Promise.all(reads.map(async (args) => (await run(cstCommand, [...cstPrefix(), ...args], withoutGit(cwd))).stdout));
}

/**
 * A Git-backed repository whose records the Git-backed cst wrote: commits
 * with declared actors, a compact landing that carries its source's
 * provenance, a declaration made after its commit, a note removed, and a
 * plain commit with no record. Each write is a notes
 * commit, so `refs/notes/causet` has a history.
 */
function makeHistory(format = "sha1") {
  const root = scratch();
  const repo = path.join(root, "source");
  fs.mkdirSync(repo);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: repo, env: testEnv({}), encoding: "utf8" });
    assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const git = (...args) => run("git", args);
  const original = (...args) => run(cstCommand, [...cstPrefix(), ...args]);
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  git("init", "-q", "-b", "main", `--object-format=${format}`);
  git("config", "user.name", "C O Mitter");
  git("config", "user.email", "committer@example.com");
  write("a.txt", "base\n");
  git("add", "-A");
  original("commit", "-m", "base", "--authored-by", "A U Thor <author@example.com>");
  original("init");
  git("switch", "-q", "-c", "feature");
  write("b.txt", "feature\n");
  git("add", "-A");
  original("commit", "-m", "feature work", "--generated-by", "claude-opus-5-5");
  git("switch", "-q", "main");
  write("c.txt", "main\n");
  git("add", "-A");
  original("commit", "-m", "main work");
  original("merge", "feature", "--compact", "-m", "land feature");
  original("provenance", "declare", "HEAD~1", "--reviewed-by", "R E Viewer <reviewer@example.com>");
  // A notes commit that drops a note: its entry retires the record's fact.
  const base = git("rev-list", "--max-parents=0", "HEAD");
  git("notes", "--ref=causet", "remove", base);
  // A commit with no record, for a declaration after import.
  write("d.txt", "plain\n");
  git("add", "-A");
  git("commit", "-q", "-m", "plain");
  const imported = cst(root, ["import", "source", "native"]);
  assert.equal(imported.status, 0, imported.stderr);
  return { root, repo, native: path.join(root, "native"), format, git, original };
}

/** Git's IDs, whole and as the 12-digit prefixes cst prints, as the native copy names them. */
function translator(history) {
  const full = names(history.native, history.format);
  const short = new Map([...full].map(([git, native]) => [git.slice(0, 12), native.slice(0, 12)]));
  const width = history.format === "sha1" ? 40 : 64;
  return (text) => text
    .replace(new RegExp(`\\b[0-9a-f]{${width}}\\b`, "g"), (id) => full.get(id) ?? id)
    .replace(/\b[0-9a-f]{12}\b/g, (id) => short.get(id) ?? id);
}

/** What the original answers, translated, and what the copy answers without Git. */
function both(history, translate, args) {
  const expected = cst(history.repo, args, {});
  assert.equal(expected.status, 0, `the original's ${args.join(" ")}: ${expected.stderr}`);
  const answered = cstWithoutGit(history.native, args);
  assert.equal(answered.status, 0, `the copy's ${args.join(" ")}: ${answered.stderr}`);
  return { expected: translate(expected.stdout), answered: answered.stdout };
}

for (const format of ["sha1", "sha256"]) {
  test(`cst provenance and cst receipts on the native copy answer as on the original, IDs translated, without Git (${format})`, () => {
    const history = makeHistory(format);
    const translate = translator(history);
    for (const args of [
      ["provenance", "--json"],
      ["provenance", "HEAD~1", "--json"],
      ["provenance", "HEAD~2", "--json"],
      ["provenance", "feature", "--json"],
      ["provenance", "main", "--all", "--json"],
      ["receipts", "--json"],
    ]) {
      const { expected, answered } = both(history, translate, args);
      assert.deepEqual(JSON.parse(answered), JSON.parse(expected), args.join(" "));
    }
    for (const args of [["provenance"], ["provenance", "--all"], ["provenance", "HEAD~2"], ["receipts"]]) {
      const { expected, answered } = both(history, translate, args);
      assert.equal(answered, expected, args.join(" "));
    }
  });
}

test("cst provenance of a revision that names no commit, an unborn HEAD's included, with --all or not, refuses alike on the original and the copy", () => {
  const history = makeHistory();
  // A repository whose HEAD names a branch with no commit, as some suites
  // leave one: its notes ref holds records, its HEAD nothing.
  const unborn = path.join(history.root, "unborn");
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: unborn, env: testEnv({}), encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  fs.mkdirSync(unborn);
  git("init", "-q", "-b", "main", `--object-format=${history.format}`);
  git("fetch", "-q", history.repo, "refs/notes/causet:refs/notes/causet", "main:refs/heads/kept");
  git("symbolic-ref", "HEAD", "refs/heads/nothing");
  const imported = cst(history.root, ["import", "unborn", "unborn-native"]);
  assert.equal(imported.status, 0, imported.stderr);
  const cases = [
    [unborn, path.join(history.root, "unborn-native"), "HEAD", []],
    [unborn, path.join(history.root, "unborn-native"), "HEAD", ["--all"]],
    [history.repo, history.native, "nosuch", ["nosuch"]],
    [history.repo, history.native, "nosuch", ["nosuch", "--all"]],
  ];
  for (const [original, copy, revision, args] of cases) {
    const shown = ["provenance", ...args, "--json"].join(" ");
    const expected = cst(original, ["provenance", ...args, "--json"], {});
    const answered = cstWithoutGit(copy, ["provenance", ...args, "--json"]);
    for (const [side, result] of [["original", expected], ["copy", answered]]) {
      assert.equal(result.status, 1, `${side}: ${shown}: ${result.stdout}${result.stderr}`);
      const envelope = JSON.parse(result.stdout);
      assert.equal(envelope.code, "revision-not-resolved", `${side}: ${shown}`);
      assert.equal(envelope.message, `Git revision '${revision}' did not resolve to a commit.`, `${side}: ${shown}`);
    }
    // A person reads the same refusal, naming the revision.
    const human = (cwd, read) => read(cwd, ["provenance", ...args]).stderr;
    const told = human(original, (cwd, rest) => cst(cwd, rest, {}));
    assert.match(told, new RegExp(`Git revision '${revision}' did not resolve to a commit\\.`), shown);
    assert.equal(human(copy, cstWithoutGit), told, shown);
  }
});

test("cst provenance reads the facts naming each commit from a catalog, rebuilt when deleted and rewritten when damaged", () => {
  // ADR-0047 decision 14 (#421). A catalog derived from objects the store
  // no longer holds alone is covered by "recording a fact changes no native
  // commit's ID": its second provenance read follows an import.
  const history = makeHistory();
  const translate = translator(history);
  const catalogs = path.join(history.native, ".cst", "catalogs");
  const catalog = path.join(catalogs, "by-object");
  const answers = () => [["provenance", "HEAD~1", "--json"], ["provenance", "feature", "--json"], ["provenance", "main", "--all", "--json"]].map((args) => {
    const { expected, answered } = both(history, translate, args);
    assert.deepEqual(JSON.parse(answered), JSON.parse(expected), args.join(" "));
    return answered;
  });
  assert.equal(fs.existsSync(catalogs), false, "import writes no catalog");
  const first = answers();
  assert.equal(fs.existsSync(catalog), true, "cst provenance writes the catalog it reads");
  const fresh = fs.readFileSync(catalog);

  fs.rmSync(catalogs, { recursive: true });
  assert.deepEqual(answers(), first);
  assert.ok(fs.readFileSync(catalog).equals(fresh), "the deleted catalog is rebuilt as it was");

  const damaged = Buffer.from(fresh);
  damaged[damaged.length >> 1] ^= 0x01;
  fs.writeFileSync(catalog, damaged);
  assert.deepEqual(answers(), first);
  assert.ok(fs.readFileSync(catalog).equals(fresh), "the damaged catalog is rewritten from the objects");
});

/** The distinct objects of one type a store holds, by their IDs in hex. */
function heldOfType(store, type) {
  const found = new Set();
  for (const file of containers(store)) {
    for (const object of readContainer(file).objects) {
      if (object.type === type) found.add(object.name.toString("hex"));
    }
  }
  return found;
}

test("import writes one fact-log entry for each notes commit, and a fact for each record any notes commit held", () => {
  const history = makeHistory();
  const notesCommits = Number(history.git("rev-list", "--count", "refs/notes/causet"));
  assert.ok(notesCommits >= 5, `the history has ${notesCommits} notes commits`);
  assert.equal(heldOfType(history.native, TYPES.factLogEntry).size, notesCommits);
  // The removed note's record stays held, retired, beside every current one.
  const records = JSON.parse(history.original("receipts", "--json"));
  assert.equal(heldOfType(history.native, TYPES.fact).size, records.length + 1);
  // The store with its facts verifies, and still rebuilds every Git object.
  for (const args of [["fsck"], ["import", "--verify"]]) {
    const answered = cst(history.native, args);
    assert.equal(answered.status, 0, `${args.join(" ")}: ${answered.stderr}${answered.stdout}`);
  }
});

test("cst provenance and cst receipts in a native repository refuse what they do not implement, and need the opt-in", () => {
  const history = makeHistory();
  // Declaring is a native write (#426, test/native-writes.test.js): it
  // needs its actor.
  const declared = cst(history.native, ["provenance", "declare", "HEAD", "--authored-by", "A U Thor <author@example.com>", "--json"]);
  assert.equal(declared.status, 1);
  assert.equal(JSON.parse(declared.stdout).code, "usage-missing-argument");
  assert.match(JSON.parse(declared.stdout).message, /no actor was declared/);
  const unknown = cst(history.native, ["receipts", "--bogus"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /--bogus/);
  for (const command of ["provenance", "receipts"]) {
    const withoutOptIn = cst(history.native, [command], {});
    assert.equal(withoutOptIn.status, 1);
    assert.match(withoutOptIn.stderr, /CAUSET_EXPERIMENTAL=native/);
  }
});

test("recording a fact changes no native commit's ID, and the next import adds it to the fact log", () => {
  const history = makeHistory();
  const commits = () => {
    const answered = cstWithoutGit(history.native, ["log", "main", "feature", "--format=%H %s"]);
    assert.equal(answered.status, 0, answered.stderr);
    return answered.stdout;
  };
  const before = commits();
  const provenanceOf = (revision) => JSON.parse(cstWithoutGit(history.native, ["provenance", revision, "--json"]).stdout).entries;
  assert.equal(provenanceOf("HEAD").length, 0);
  history.original("provenance", "declare", "HEAD", "--authored-by", "A U Thor <author@example.com>");
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(commits(), before);
  assert.equal(provenanceOf("HEAD").length, 1);
  const translate = translator(history);
  const { expected, answered } = both(history, translate, ["receipts", "--json"]);
  assert.deepEqual(JSON.parse(answered), JSON.parse(expected));
});

/** A native ID as a fact's binary fields hold it: its algorithm, then one byte repeated. */
const binaryId = (byte) => Buffer.concat([Buffer.from([0x01]), Buffer.alloc(32, byte)]);

/**
 * The body of a fact of state 00 with no actor and no subject (facts.md
 * §3.1), whose `names` are these IDs and whose record is this text.
 */
const recordFact = (schema, names, record) => Buffer.concat([
  Buffer.from([0x00, schema.length]), Buffer.from(schema), Buffer.from([0x00, 0x00, names.length]), ...names, Buffer.from(record),
]);

test("fsck finds a fact that names what the store does not hold, and an entry that retires a fact never current", () => {
  const history = makeHistory();
  // Its record in canonical JSON names one object no container holds.
  const fact = recordFact("causet.provenance/v1", [binaryId(0xab)], `{"commit":"${"ab".repeat(32)}","schema":"causet.provenance/v1"}`);
  // A shared entry with no parents that retires a fact nothing added.
  const entry = Buffer.concat([Buffer.from([0x01, 0x00, 0x00, 0x01]), binaryId(0xcd), Buffer.from([0x00, 0x00])]);
  addContainer(history.native, [{ type: TYPES.fact, body: fact }, { type: TYPES.factLogEntry, body: entry }]);
  const found = cst(history.native, ["fsck"]);
  assert.equal(found.status, 1);
  assert.match(found.stderr, /the fact [0-9a-f]{64}: it names (ab){32}, which the store does not hold/);
  assert.match(found.stderr, /the fact-log entry [0-9a-f]{64}: it retires (cd){32}, which is not current at its parents/);
});

test("fsck finds a fact whose names leave out an object its record requires, or list one its record does not hold", () => {
  const history = makeHistory();
  const facts = [
    recordFact("causet.provenance/v1", [], `{"commit":"${"ac".repeat(32)}","schema":"causet.provenance/v1"}`),
    // A disposition requires its attachment.
    recordFact("causet.disposition/v1", [], `{"attachment":"${"ae".repeat(32)}","schema":"causet.disposition/v1"}`),
    recordFact("causet.resolution/v1", [binaryId(0xad)], '{"originatingCommit":"not an ID","schema":"causet.resolution/v1"}'),
  ];
  addContainer(history.native, facts.map((body) => ({ type: TYPES.fact, body })));
  const found = cst(history.native, ["fsck"]);
  assert.equal(found.status, 1);
  assert.equal(found.stderr.match(/the fact [0-9a-f]{64}: its names are not its record's object IDs and its subject/g)?.length, facts.length, found.stderr);
});

test("fsck finds a parked fact of reason 02 that holds no cause, or one that is no cause", () => {
  const history = makeHistory();
  // State 01, reason 02, then the cause: none at all, and 09. The second
  // goes on to an empty place and no ID.
  const causeless = Buffer.from([0x01, 0x02]);
  const unknown = Buffer.from([0x01, 0x02, 0x09, 0x00, 0x00]);
  addContainer(history.native, [{ type: TYPES.fact, body: causeless }, { type: TYPES.fact, body: unknown }]);
  const found = cst(history.native, ["fsck"]);
  assert.equal(found.status, 1);
  assert.match(found.stderr, /the fact [0-9a-f]{64}: a parked fact of reason 02 has no cause/);
  assert.match(found.stderr, /the fact [0-9a-f]{64}: a parked fact of reason 02 has the cause 09, which is not one/);
});

test("fsck finds a parked fact of reason 03 that holds no copy number, or one below 2", () => {
  const history = makeHistory();
  // State 01, reason 03, then the number: none at all, and 1, the copy that
  // gave the fact itself. The second goes on to an empty place and no ID.
  const numberless = Buffer.from([0x01, 0x03]);
  const first = Buffer.from([0x01, 0x03, 0x01, 0x00, 0x00]);
  addContainer(history.native, [{ type: TYPES.fact, body: numberless }, { type: TYPES.fact, body: first }]);
  const found = cst(history.native, ["fsck"]);
  assert.equal(found.status, 1);
  assert.match(found.stderr, /the fact [0-9a-f]{64}: a parked fact of reason 03 has no copy number/);
  assert.match(found.stderr, /the fact [0-9a-f]{64}: a parked fact of reason 03 has the copy number 1, /);
});

test("a record import cannot take is a parked fact, held and handed to no reader", () => {
  const history = makeHistory();
  const heldFacts = heldOfType(history.native, TYPES.fact).size;
  const listed = () => JSON.parse(cstWithoutGit(history.native, ["receipts", "--json"]).stdout).length;
  const before = listed();
  // A record of a version this build does not know, on the plain commit.
  const head = history.git("rev-parse", "HEAD");
  const note = JSON.stringify({
    schema: "causet.note/v1",
    records: [{ schema: "causet.provenance/v9", type: "provenance", id: "prov_unknown", commit: head, createdAt: "2026-01-01T00:00:00.000Z" }],
  });
  history.git("notes", "--ref=causet", "add", "-m", note, head);
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  // The original lists it, as it lists every record a note holds; the copy
  // holds it as a parked fact, which no reader is handed.
  assert.equal(JSON.parse(history.original("receipts", "--json")).length, before + 1);
  assert.equal(listed(), before);
  assert.equal(heldOfType(history.native, TYPES.fact).size, heldFacts + 1);
});

/**
 * A Git-backed repository with disputes (ADR-0030): a peer clone altered two
 * provenance records under their IDs and exported them, this repository
 * imported the envelope with `--park-conflicts`, which parked both copies
 * under `refs/causet/quarantine/`, and settled the first with `--keep-local`,
 * which removed its parked copy and recorded a disposition. One dispute stays
 * open, so its record and the parked copy are both unused.
 */
function makeDisputes(format = "sha1") {
  const root = scratch();
  const peer = path.join(root, "peer");
  const repo = path.join(root, "source");
  fs.mkdirSync(peer);
  const runIn = (cwd, command, args, input) => {
    const result = spawnSync(command, args, { cwd, env: testEnv({}), encoding: "utf8", input });
    assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout.trim();
  };
  const gitIn = (cwd, ...args) => runIn(cwd, "git", args);
  const cstIn = (cwd, ...args) => runIn(cwd, cstCommand, [...cstPrefix(), ...args]);
  const configure = (cwd) => {
    gitIn(cwd, "config", "user.name", "C O Mitter");
    gitIn(cwd, "config", "user.email", "committer@example.com");
  };
  gitIn(peer, "init", "-q", "-b", "main", `--object-format=${format}`);
  configure(peer);
  cstIn(peer, "init");
  for (const name of ["a", "b"]) {
    fs.writeFileSync(path.join(peer, `${name}.txt`), `${name}\n`);
    gitIn(peer, "add", "-A");
    cstIn(peer, "commit", "-m", `add ${name}`, "--authored-by", "A U Thor <author@example.com>");
  }
  gitIn(root, "clone", "--no-local", "--quiet", peer, repo);
  configure(repo);
  gitIn(repo, "fetch", "-q", "origin", "refs/notes/causet:refs/notes/causet");
  cstIn(repo, "init");
  // The peer's copies now say something else under the same IDs.
  const ids = [];
  for (const commit of [gitIn(peer, "rev-parse", "HEAD~1"), gitIn(peer, "rev-parse", "HEAD")]) {
    const container = JSON.parse(gitIn(peer, "notes", "--ref=causet", "show", commit));
    container.records = container.records.map((record) => ({ ...record, createdAt: "2001-01-01T00:00:00.000Z" }));
    ids.push(container.records[0].id);
    runIn(peer, "git", ["notes", "--ref=causet", "add", "-f", "-F", "-", commit], `${JSON.stringify(container, null, 2)}\n`);
  }
  const envelope = path.join(root, "envelope");
  cstIn(peer, "metadata", "export", envelope);
  cstIn(repo, "metadata", "import", envelope, "--apply", "--park-conflicts");
  cstIn(repo, "metadata", "dispose", ids[0], "--keep-local", "--reason", "the peer altered our record");
  // A checkpoint ref, which the inventory reads from the snapshot.
  gitIn(repo, "update-ref", "refs/causet/checkpoints/ws_one", gitIn(repo, "rev-parse", "HEAD"));
  const imported = cst(root, ["import", "source", "native"]);
  assert.equal(imported.status, 0, imported.stderr);
  return {
    root, repo, native: path.join(root, "native"), format, ids,
    git: (...args) => gitIn(repo, ...args), original: (...args) => cstIn(repo, ...args),
  };
}

/** A fact's body, read as facts.md §3.1 lays it out, enough to tell its kind. */
function factOf(body) {
  const bytesAt = (at) => {
    const [length, start] = varintAt(body, at);
    return [body.subarray(start, start + length), start + length];
  };
  if (body[0] === 0x00) return { state: 0, schema: bytesAt(1)[0].toString() };
  // Reason 02 holds its cause before its place, and reason 03 its copy number.
  const reason = body[1];
  const [copy, afterCopy] = reason === 0x03 ? varintAt(body, 2) : [null, reason === 0x02 ? 3 : 2];
  const [place, next] = bytesAt(afterCopy);
  return { state: 1, reason, copy, place: place.toString(), id: body[next] === 1 ? bytesAt(next + 1)[0].toString() : null };
}

/** The varint at `at`, and where it ends. */
function varintAt(body, at) {
  let value = 0;
  let shift = 0;
  for (;;) {
    const byte = body[at++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (byte < 0x80) return [value, at];
  }
}

/**
 * The facts current in a store's shared chain, by ID in order, each with its
 * body: what its entries add and later retire (facts.md §4.1), from the
 * first to the last. The chain must be a line, as a notes ref nobody rewrote
 * or merged gives.
 */
function currentShared(store) {
  const following = new Map();
  for (const [id, body] of heldBodies(store, TYPES.factLogEntry)) {
    if (body[0] !== 0x01) continue;
    let at = 1;
    const [parents, adds, retires] = [0, 1, 2].map(() => {
      const [count, start] = varintAt(body, at);
      at = start + count * 33;
      return Array.from({ length: count }, (_, k) => body.subarray(start + k * 33 + 1, start + (k + 1) * 33).toString("hex"));
    });
    assert.ok(parents.length < 2 && !following.has(parents[0]), "the shared chain is a line");
    following.set(parents[0], { id, adds, retires });
  }
  const current = new Set();
  for (let entry = following.get(undefined); entry; entry = following.get(entry.id)) {
    for (const fact of entry.retires) assert.ok(current.delete(fact), `${fact} was current when it was retired`);
    for (const fact of entry.adds) current.add(fact);
  }
  const facts = heldBodies(store, TYPES.fact);
  return new Map([...current].sort().map((id) => [id, facts.get(id)]));
}

test("import writes the local chain: a parked fact for each disputed copy, a fact for each disposition, and one entry with no parents", () => {
  const history = makeDisputes();
  const facts = [...heldBodies(history.native, TYPES.fact).values()].map(factOf);
  const disputed = facts.filter((fact) => fact.state === 1 && fact.reason === 0x04);
  // The open dispute's copy, parked under the peer's lineage; the settled
  // one's copy was removed when it was disposed of.
  assert.equal(disputed.length, 1);
  assert.equal(disputed[0].id, history.ids[1]);
  assert.match(disputed[0].place, new RegExp(`^lineage_[0-9a-f]{64}/${history.ids[1]}$`));
  assert.equal(facts.filter((fact) => fact.state === 0 && fact.schema === "causet.disposition/v1").length, 1);
  const local = [...heldBodies(history.native, TYPES.factLogEntry).values()].filter((body) => body[0] === 0x02);
  assert.equal(local.length, 1);
  assert.equal(local[0][1], 0x00, "the local entry has no parents");
  for (const args of [["fsck"], ["import", "--verify"]]) {
    const answered = cst(history.native, args);
    assert.equal(answered.status, 0, `${args.join(" ")}: ${answered.stderr}${answered.stdout}`);
  }
});

/**
 * Moves a repository's records to the names used before causet: its notes
 * ref, the refs under `refs/causet/`, and its shared-local directory, as a
 * build older than causet kept them, so the Git-backed cst refuses it until
 * `cst migrate`.
 */
function toLegacyNames(history) {
  const listed = history.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/notes/causet", "refs/causet/");
  for (const line of listed.split("\n").filter(Boolean)) {
    const [name, id] = line.split(" ");
    const legacy = name.replace(/^refs\/notes\/causet$/, "refs/notes/vcs-lab").replace(/^refs\/causet\//, "refs/vcs-lab/");
    history.git("update-ref", legacy, id);
    history.git("update-ref", "-d", name);
  }
  const common = path.join(history.repo, ".git");
  fs.renameSync(path.join(common, "causet"), path.join(common, "vcs-lab"));
}

/** Every fact and fact-log entry a store holds, by ID. */
function factLog(store) {
  return {
    facts: [...heldBodies(store, TYPES.fact).keys()].sort(),
    entries: [...heldBodies(store, TYPES.factLogEntry).keys()].sort(),
  };
}

test("a repository with the legacy names gives the facts and fact log its current names give", () => {
  const history = makeDisputes();
  const current = factLog(history.native);
  assert.ok(current.facts.length > 3 && current.entries.length > 3);
  toLegacyNames(history);
  const refused = cst(history.repo, ["receipts"], {});
  assert.equal(refused.status, 1, "the Git-backed cst refuses the legacy names");
  const imported = cst(history.root, ["import", "source", "legacy"]);
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(factLog(path.join(history.root, "legacy")), current);
});

test("refs/causet/retention stays in the snapshot, and nothing is derived from it", () => {
  const history = makeDisputes();
  const before = factLog(history.native);
  // It updates the ref, and exits 1 for the open dispute's diagnostics.
  cst(history.repo, ["metadata", "retain", "--apply"], {});
  const retained = history.git("rev-parse", "refs/causet/retention");
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(factLog(history.native), before);
  const listed = cstWithoutGit(history.native, ["rev-parse", "--git-id", "refs/causet/retention"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout.trim(), retained);
});

/** What the original answers and its exit status, translated, and what the copy answers without Git. */
function bothWithStatus(history, translate, args) {
  const expected = cst(history.repo, args, {});
  const answered = cstWithoutGit(history.native, args);
  assert.equal(answered.status, expected.status, `${args.join(" ")}: ${answered.stderr}${answered.stdout}`);
  return { expected: translate(expected.stdout), answered: answered.stdout };
}

/**
 * The original's report as the copy gives it: the copy's root, and no
 * worktree-private state, since a native repository has no working copy
 * until N3 (facts.md §5.4).
 */
function asCopy(report, history) {
  report.repository.root = history.native;
  report.scopes.worktreePrivate = { worktreeCount: 0, pendingOperationCount: 0, forecastCount: 0, worktrees: [] };
  return report;
}

for (const format of ["sha1", "sha256"]) {
  test(`cst metadata status and validate on the native copy answer as on the original, IDs translated, without Git (${format})`, () => {
    const history = makeDisputes(format);
    const translate = translator(history);
    for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), history), args.join(" "));
    }
    for (const args of [["metadata", "status"], ["metadata", "validate"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      assert.equal(answered, expected.replace(`repository   ${history.repo}`, `repository   ${history.native}`), args.join(" "));
    }
  });
}

/** Makes `text`, byte for byte, the note on `commit` of the original, and imports the original again. */
function noteAndImport(history, commit, text) {
  const git = (args, input) => {
    const result = spawnSync("git", args, { cwd: history.repo, env: testEnv({}), input, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(["notes", "--ref=causet", "add", "-f", "-C", git(["hash-object", "-w", "--stdin"], text), commit]);
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
}

test("parked notes and records are reported on the native copy as the original reports them", () => {
  const history = makeHistory();
  // A note that is not JSON, and one holding a record of an unknown version.
  noteAndImport(history, history.git("rev-parse", "HEAD"), "not json\n");
  const unknown = {
    schema: "causet.note/v1",
    records: [{ schema: "causet.provenance/v9", type: "provenance", id: "prov_unknown", commit: history.git("rev-parse", "HEAD~1"), createdAt: "2026-01-01T00:00:00.000Z" }],
  };
  noteAndImport(history, history.git("rev-parse", "HEAD~1"), `${JSON.stringify(unknown)}\n`);
  // A note holding the same record twice: one fact, and a repeated copy that
  // keeps its ID conflicted, as the original counts both.
  const twice = JSON.parse(history.git("notes", "--ref=causet", "show", "HEAD~2"));
  const repeated = { ...twice, records: [twice.records[0], twice.records[0]] };
  noteAndImport(history, history.git("rev-parse", "HEAD~2"), `${JSON.stringify(repeated)}\n`);
  const translate = translator(history);
  for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
    const { expected, answered } = bothWithStatus(history, translate, args);
    const report = JSON.parse(answered);
    assert.deepEqual(report, asCopy(JSON.parse(expected), history), args.join(" "));
    assert.ok(report.diagnostics.some((item) => item.code === "malformed-record"));
    assert.ok(report.diagnostics.some((item) => item.code === "unknown-schema"));
    assert.ok(report.diagnostics.some((item) => item.code === "record-id-conflict"));
  }
});

test("every copy of a record its note repeats is counted on the native copy as on the original, whether or not import can take the record", () => {
  const history = makeHistory();
  const head = history.git("rev-parse", "HEAD");
  const provenance = {
    schema: "causet.provenance/v1", type: "provenance", id: "prov_repeated", commit: head, changeId: null, origin: "declared",
    carriedFrom: [], actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }], createdAt: "2026-01-01T00:00:00.000Z",
  };
  const { id, ...unnamed } = { ...provenance, schema: "causet.provenance/v9" };
  // A record import can take, then one it cannot for each cause, and one
  // with no ID to conflict. The exit status is the original's alone: a
  // conflicted ID is an error, and an unknown version only a warning (#568).
  const kinds = [
    { name: "taken", record: provenance, status: 1 },
    { name: "invalid", record: { ...unnamed, id }, status: 1 },
    { name: "non-canonical", record: { ...provenance, weight: 0.5 }, status: 1 },
    {
      name: "missing-object", status: 1,
      record: {
        schema: "causet.application/v1", type: "application", id: "app_repeated", originCommit: "1".repeat(40), appliedCommit: head,
        targetBefore: head, originChangeId: "ch_x", appliedChangeId: "ch_x", relation: "causal",
      },
    },
    { name: "no ID", record: unnamed, status: 0 },
  ];
  const validate = ["metadata", "validate", "--json"];
  for (const [k, { name, record, status }] of kinds.entries()) {
    // Copies come and go with the note: the second import adds one, and the
    // third retires it.
    for (const [step, copies] of [2, 3, 2].entries()) {
      const where = `${name}, ${copies} copies`;
      noteAndImport(history, head, `${JSON.stringify({ schema: "causet.note/v1", records: Array(copies).fill(record) })}\n`);
      const translate = translator(history);
      for (const args of [["metadata", "status", "--json"], validate]) {
        const { expected, answered } = bothWithStatus(history, translate, args);
        assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), history), `${where}: ${args.join(" ")}`);
      }
      const answered = cstWithoutGit(history.native, validate);
      const report = JSON.parse(answered.stdout);
      const noted = report.scopes.sharedPortable.notes.records.filter((each) => each.attachment === translate(head));
      assert.equal(noted.length, copies, where);
      assert.equal(answered.status, status, where);
      const conflicts = report.diagnostics.filter((item) => item.code === "record-id-conflict").map((item) => item.subject);
      assert.deepEqual(conflicts, record.id ? [record.id] : [], where);
      // The copies after the first are numbered in turn, and a fresh import
      // leaves the same facts current as the incremental ones did.
      const current = currentShared(history.native);
      const numbers = [...current.values()].map(factOf).filter((fact) => fact.reason === 0x03 && fact.place === head).map((fact) => fact.copy);
      assert.deepEqual(numbers.sort(), copies === 3 ? [2, 3] : [2], where);
      const fresh = `fresh-${k}-${step}`;
      const imported = cst(history.root, ["import", "source", fresh]);
      assert.equal(imported.status, 0, imported.stderr);
      assert.deepEqual([...currentShared(path.join(history.root, fresh)).keys()], [...current.keys()], `${where}: a fresh import`);
    }
  }
  const checked = cst(history.native, ["fsck"]);
  assert.equal(checked.status, 0, checked.stderr);
});

test("a note path holding no regular file, a tree or a symbolic link, gives no fact, so the copy reports it as the original does, while an empty note is still reported", () => {
  const history = makeHistory();
  const noted = new Set(history.git("notes", "--ref=causet", "list").split("\n").map((line) => line.split(" ")[1]));
  const [treeAt, emptyAt, linkAt] = history.git("rev-list", "--all").split("\n").filter((commit) => !noted.has(commit));
  assert.ok(treeAt && emptyAt && linkAt, "three commits with no note");
  const run = (args, input) => {
    const result = spawnSync("git", args, { cwd: history.repo, env: testEnv({}), input, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  // A tree on one commit, as Git's notes never write but a notes tree may
  // hold (#420), a symbolic link on another, which Git reads as no note
  // (notes.c reads only regular files), and an empty blob on a third.
  const blob = run(["hash-object", "-w", "--stdin"], "a note as a tree\n");
  const tree = run(["mktree"], `100644 blob ${blob}\tnote\n`);
  const empty = run(["hash-object", "-w", "--stdin"], "");
  const target = run(["hash-object", "-w", "--stdin"], "not json, and no note\n");
  const entries = run(["ls-tree", "refs/notes/causet"]);
  const notes = run(["mktree"], `${entries}\n040000 tree ${tree}\t${treeAt}\n100644 blob ${empty}\t${emptyAt}\n120000 blob ${target}\t${linkAt}\n`);
  run(["update-ref", "refs/notes/causet", run(["commit-tree", notes, "-p", "refs/notes/causet", "-m", "notes"])]);
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  const translate = translator(history);
  const { expected, answered } = bothWithStatus(history, translate, ["metadata", "validate", "--json"]);
  const report = JSON.parse(answered);
  assert.deepEqual(report, asCopy(JSON.parse(expected), history));
  const subjects = report.diagnostics.map((item) => `${item.code} ${item.subject}`);
  const shown = names(history.native, history.format);
  assert.ok(subjects.includes(`malformed-record ${shown.get(emptyAt)}`), subjects.join("\n"));
  for (const at of [treeAt, linkAt]) {
    assert.ok(!subjects.some((subject) => subject.endsWith(shown.get(at))), subjects.join("\n"));
  }
});

/**
 * A repository of `count` commits whose notes ref names one tree holding
 * `notes(commits, write)`, each `[path, text]`, so that one attachment's note
 * may be held at several spellings of its path, which `git notes` never writes
 * and Git reads as one note (facts.md §5.2). `write(text)` gives the ID of the
 * blob holding `text`. The repository's native copy is `native`.
 */
function makeSpelledNotes(format, count, notes) {
  const root = scratch();
  const repo = path.join(root, "source");
  fs.mkdirSync(repo);
  const run = (args, input, env = {}) => {
    const result = spawnSync("git", ["-c", "core.ignorecase=false", ...args], { cwd: repo, env: testEnv(env), input, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout;
  };
  const git = (...args) => run(args).toString().trim();
  git("init", "-q", "-b", "main", `--object-format=${format}`);
  git("config", "user.name", "C O Mitter");
  git("config", "user.email", "committer@example.com");
  const empty = run(["mktree"], "").toString().trim();
  const commits = [];
  for (let k = 0; k < count; k++) {
    commits.push(git("commit-tree", empty, "-m", `commit ${k}`, ...commits.slice(-1).flatMap((parent) => ["-p", parent])));
  }
  git("update-ref", "refs/heads/main", commits.at(-1));
  const blobs = new Map();
  const write = (text) => {
    if (!blobs.has(text)) blobs.set(text, run(["hash-object", "-w", "--stdin"], text).toString().trim());
    return blobs.get(text);
  };
  const rows = notes(commits, write).map(([at, text]) => `100644 ${write(text)}\t${at}\0`);
  const index = { GIT_INDEX_FILE: path.join(root, "notes-index") };
  run(["update-index", "--add", "-z", "--index-info"], rows.join(""), index);
  const tree = run(["write-tree"], undefined, index).toString().trim();
  git("update-ref", "refs/notes/causet", git("commit-tree", tree, "-m", "notes"));
  const imported = cst(root, ["import", "source", "native"]);
  assert.equal(imported.status, 0, imported.stderr);
  return { root, repo, native: path.join(root, "native"), format, git, run };
}

/** `id` with its first `depth` pairs of digits each a fan-out directory. */
const fanned = (id, depth) => [...Array.from({ length: depth }, (_, k) => id.slice(2 * k, 2 * k + 2)), id.slice(2 * depth)].join("/");

const EMPTY_CONTAINER = '{"schema":"causet.note/v1","records":[]}';

/** A note's text: a container holding one provenance record of `commit`. */
const holding = (id, commit, end = "\n") => JSON.stringify({
  schema: "causet.note/v1",
  records: [{
    schema: "causet.provenance/v1", type: "provenance", id, commit, changeId: null,
    actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }], origin: "declared", carriedFrom: [], createdAt: "2005-04-07T22:13:13.000Z",
  }],
}) + end;

/** The reasons of the parked facts a store holds, with their places, in order. */
function parkedAt(store) {
  return [...heldBodies(store, TYPES.fact).values()].map(factOf).filter((fact) => fact.state === 1).map((fact) => [fact.reason, fact.place]).sort();
}

for (const format of ["sha1", "sha256"]) {
  test(`one attachment's notes under several spellings of its path are the one note Git combines them into, on the copy as on the original (${format})`, () => {
    // Each case's notes on its commit, in byte order of path, where the `/`
    // of a fan-out directory sorts before every digit.
    const cases = [
      ["a record alone", (at) => [[at, holding("prov_alone", at)]]],
      ["two texts", (at) => [[fanned(at, 1), "other\n"], [at, "note\n"]]],
      ["two containers", (at) => [[fanned(at, 1), holding("prov_one", at)], [at, holding("prov_two", at)]]],
      ["one record in two containers", (at) => [[fanned(at, 1), holding("prov_same", at)], [at, holding("prov_same", at, "\n\n")]]],
      ["one container twice", (at) => [[fanned(at, 1), holding("prov_twice", at)], [at, holding("prov_twice", at)]]],
      ["a container, then an empty note", (at) => [[fanned(at, 1), holding("prov_first", at)], [at, ""]]],
      ["an empty note, then a container", (at) => [[fanned(at, 1), ""], [at, holding("prov_last", at)]]],
      ["three spellings", (at) => [[fanned(at, 2), "one"], [fanned(at, 1), "two\n"], [at, "three\n"]]],
      ["one empty container twice", (at) => [[fanned(at, 1), EMPTY_CONTAINER], [at, EMPTY_CONTAINER]]],
      ["an empty note, then an empty container", (at) => [[fanned(at, 1), ""], [at, EMPTY_CONTAINER]]],
      ["an empty container, then a record's", (at) => [[fanned(at, 1), EMPTY_CONTAINER], [at, holding("prov_after", at)]]],
    ];
    const history = makeSpelledNotes(format, cases.length, (commits) => cases.flatMap(([, notes], k) => notes(commits[k])));
    const translate = translator(history);
    for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), history), args.join(" "));
    }
    for (const [k, [name]] of cases.entries()) {
      const { expected, answered } = both(history, translate, ["provenance", `HEAD~${cases.length - 1 - k}`, "--json"]);
      assert.deepEqual(JSON.parse(answered), JSON.parse(expected), name);
    }
    // What Git combined is no container where two of them met, so only the
    // records Git leaves whole are read.
    const read = JSON.parse(cst(history.native, ["receipts", "--json"]).stdout).map((record) => record.id).sort();
    assert.deepEqual(read, ["prov_alone", "prov_first", "prov_last", "prov_twice"]);
    // The reason each case's note is parked for, if it is: 01 where Git's note
    // is no container, and 05 where it is an empty one.
    const reasons = new Map(parkedAt(history.native).map(([reason, place]) => [place, reason]));
    const parked = cases.map(([name], k) => [name, reasons.get(history.git("rev-parse", `HEAD~${cases.length - 1 - k}`))]);
    assert.deepEqual(parked.filter(([, reason]) => reason !== undefined), [
      ["two texts", 1],
      ["two containers", 1],
      ["one record in two containers", 1],
      ["three spellings", 1],
      ["one empty container twice", 5],
      ["an empty note, then an empty container", 5],
      ["an empty container, then a record's", 1],
    ]);
  });

  test(`a note held under generated spellings of its path has the bytes Git gives it (${format})`, () => {
    // A fixed sequence, so a failure is the same on every run.
    const { int: below, pick } = stream("note spellings");
    const texts = ["", "\n", "\n\n", "one\n", "one", "two\n", "two\n\n", "three", "one\n\ntwo\n"];
    const cased = (text) => pick([text, text.toUpperCase(), [...text].map((digit) => pick([digit, digit.toUpperCase()])).join("")]);
    const width = format === "sha1" ? 40 : 64;
    const held = new Map();
    for (let k = 0; k < 120; k++) {
      // Few first bytes, so attachments share fan-out directories. The digit
      // after them is never 0: Git holds a fan-out directory it has not read
      // yet under the directory's digits and then zeros, and in a tree with
      // directories in both cases an ID that goes on with zeros too can make
      // `git notes` abort (`BUG: notes.c`).
      const at = pick(["ab", "cd", "1f"]) + pick(["ab", "ef"]) + k.toString(16).padStart(4, "7").repeat(width / 4 - 1);
      const spelled = new Map();
      for (let n = 1 + below(5); n > 0; n--) spelled.set(cased(fanned(at, below(3))), pick(texts));
      held.set(at, spelled);
    }
    const counted = (which) => [...held.values()].filter((spelled) => which([...spelled.values()])).length;
    assert.ok(counted((notes) => notes.length >= 3) > 20, "attachments with three or more notes");
    assert.ok(counted((notes) => notes.length > 1 && notes.includes("")) > 5, "attachments with an empty note among others");
    assert.ok(counted((notes) => new Set(notes).size < notes.length) > 5, "attachments with one note twice");

    const history = makeSpelledNotes(format, 1, () => [...held.values()].flatMap((spelled) => [...spelled]));
    const listed = history.git("notes", "--ref=causet", "list").split("\n").map((line) => line.split(" "));
    assert.deepEqual(listed.map(([, at]) => at).sort(), [...held.keys()].sort(), "Git reads one note for each attachment");
    // Each blob as `cat-file --batch` prints it: a header line whose last
    // word is its size, its bytes, and a line feed.
    let output = history.run(["cat-file", "--batch"], listed.map(([blob]) => `${blob}\n`).join("")).toString("latin1");
    const combined = listed.map(([, at]) => {
      const start = output.indexOf("\n") + 1;
      const end = start + Number(output.slice(0, start - 1).split(" ").at(-1));
      const text = output.slice(start, end);
      output = output.slice(end + 1);
      return [at, text];
    });
    // No text is a container, so each note is one parked fact (facts.md
    // §3.1): state 01, reason 01, its place, no logical ID, and its bytes.
    const parked = [...heldBodies(history.native, TYPES.fact).values()].map((body) => {
      assert.deepEqual([...body.subarray(0, 3), body[3 + width]], [1, 1, width, 0], body.toString("latin1"));
      return [body.toString("latin1", 3, 3 + width), body.toString("latin1", 4 + width)];
    });
    assert.deepEqual(parked.sort(), combined.sort());
  });
}

for (const format of ["sha1", "sha256"]) {
  test(`an empty note container is counted and its attachment checked on the copy as on the original (${format})`, () => {
    const missing = "ab".repeat(format === "sha1" ? 20 : 32);
    let blob;
    const history = makeSpelledNotes(format, 5, (commits, write) => {
      blob = write(EMPTY_CONTAINER);
      return [
        [commits[0], EMPTY_CONTAINER],
        [commits[1], '{"schema":"vcs-lab.note/v1","records":[]}\n'],
        [commits[2], '{\n  "records": [],\n  "extra": {"kept": 1.5},\n  "schema": "causet.note/v1"\n}\n'],
        [commits[3], holding("prov_beside", commits[3])],
        [missing, EMPTY_CONTAINER],
        [blob, EMPTY_CONTAINER],
        // A byte order mark is no part of a note's text (facts.md §5.2, #563).
        [commits[4], `\ufeff${EMPTY_CONTAINER}`],
      ];
    });
    const translate = translator(history);
    for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      const report = JSON.parse(answered);
      assert.deepEqual(report, asCopy(JSON.parse(expected), history), args.join(" "));
      assert.equal(report.scopes.sharedPortable.notes.targetCount, 7);
      assert.equal(report.scopes.sharedPortable.notes.recordCount, 1);
      const shown = names(history.native, format);
      assert.deepEqual(
        report.diagnostics.filter((item) => item.code === "missing-attachment").map((item) => item.subject).sort(),
        [missing, shown.get(blob)].sort(),
        "only the attachments that are no commit are reported",
      );
    }
    for (const args of [["provenance", "--all", "--json"], ["receipts", "--json"]]) {
      const { expected, answered } = both(history, translate, args);
      assert.deepEqual(JSON.parse(answered), JSON.parse(expected), args.join(" "));
    }
  });

  test(`a note emptied or filled since the last import, and provenance declared beside an empty container, leave the copy counting what the original counts (${format})`, () => {
    const history = makeHistory(format);
    const agree = (when) => {
      const { expected, answered } = bothWithStatus(history, translator(history), ["metadata", "validate", "--json"]);
      assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), history), when);
      return JSON.parse(answered).scopes.sharedPortable.notes;
    };
    const head = history.git("rev-parse", "HEAD");
    const before = agree("before");
    noteAndImport(history, head, EMPTY_CONTAINER);
    assert.equal(agree("an empty container").targetCount, before.targetCount + 1);
    assert.deepEqual(parkedAt(history.native), [[5, head]]);
    noteAndImport(history, head, holding("prov_filled", head));
    assert.equal(agree("filled since").recordCount, before.recordCount + 1);
    noteAndImport(history, head, EMPTY_CONTAINER);
    assert.equal(agree("emptied again").recordCount, before.recordCount);

    // A commit only a ref that is no name keeps has no native commit, and the
    // original finds it.
    const kept = history.git("commit-tree", "HEAD^{tree}", "-m", "kept");
    history.git("update-ref", "refs/keep/one", kept);
    noteAndImport(history, kept, EMPTY_CONTAINER);
    assert.equal(agree("on a commit only refs/keep holds").targetCount, before.targetCount + 2);

    // A declaration on each side joins the empty container on its commit, and
    // an import after it keeps the copy's. Its ID and time are its own.
    const declared = cst(history.native, ["provenance", "declare", "HEAD", "--authored-by", "A U Thor <author@example.com>", "--actor", "C O Mitter"]);
    assert.equal(declared.status, 0, declared.stderr);
    const own = (cwd, env) => {
      const answered = cst(cwd, ["metadata", "validate", "--json"], env);
      assert.equal(answered.status, 0, answered.stderr + answered.stdout);
      const { summary, diagnostics, scopes: { sharedPortable: { notes: { records, ...counts } } } } = JSON.parse(answered.stdout);
      return { summary, diagnostics, counts, records: records.length };
    };
    const copy = own(history.native, OPT_IN);
    const again = cst(history.root, ["import", "source", "native"]);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(own(history.native, OPT_IN), copy, "an import after the declaration");
    history.original("provenance", "declare", "HEAD", "--authored-by", "A U Thor <author@example.com>");
    assert.deepEqual(copy, own(history.repo, {}));
    assert.equal(copy.counts.targetCount, before.targetCount + 2);
    const checked = cst(history.native, ["fsck"]);
    assert.equal(checked.status, 0, checked.stderr);
  });
}

/** The byte bound of a note as it is stored. */
const { noteContainerBytes: NOTE_BYTES } = registry().bounds;

/** `note`, a container of one record, with `text` as that record's last member. */
const inRecord = (note, text) => Buffer.concat([Buffer.from(note.replace(/\}\]\}\s*$/, ',"other":"')), Buffer.from(text), Buffer.from('"}]}')]);

/**
 * Notes whose text is a container with something around it, each made from
 * that container: the codes both sides report for it, and how many of its
 * records they read (facts.md §5.2, #563). ECMAScript whitespace, which a
 * byte order mark is and U+0085 is not, is no part of a note's text, and the
 * byte bound measures the note as it is stored.
 */
const AROUND_CASES = [
  ["as cst writes it, the control", (note) => note, [], 1],
  ["JSON whitespace around it", (note) => ` \n\t${note}\r\n `, [], 1],
  ["a byte order mark before it", (note) => `\ufeff${note}`, [], 1],
  ["a byte order mark after it", (note) => `${note}\ufeff`, [], 1],
  ["two byte order marks before it", (note) => `\ufeff\ufeff${note}`, [], 1],
  ["a line feed and a byte order mark before it", (note) => `\n\ufeff${note}`, [], 1],
  ["U+00A0 before it", (note) => `\u00a0${note}`, [], 1],
  ["U+000B after it", (note) => `${note}\v`, [], 1],
  ["U+2028 after it", (note) => `${note}\u2028`, [], 1],
  ["U+0085 before it", (note) => `\u0085${note}`, ["malformed-record"], 0],
  ["U+0085 after it", (note) => `${note}\u0085`, ["malformed-record"], 0],
  ["UTF-16 with a byte order mark", (note) => Buffer.from(`\ufeff${note}`, "utf16le"), ["malformed-record"], 0],
  ["a byte order mark inside it", (note) => note.replace("{", "{\ufeff"), ["malformed-record"], 0],
  ["a byte order mark before text that is not JSON", () => "\ufeffjunk\n", ["malformed-record"], 0],
  ["a byte order mark alone", () => "\ufeff", ["malformed-record"], 0],
  ["a byte order mark before an empty container", () => `\ufeff${EMPTY_CONTAINER}`, [], 0],
  ["a byte order mark before a container of another schema", () => '\ufeff{"schema":"other.note/v1","records":[]}', ["unknown-schema"], 0],
  ["line feeds that take it to the byte bound", (note) => note + "\n".repeat(NOTE_BYTES - note.length), [], 1],
  ["line feeds that take it a byte over the bound", (note) => note + "\n".repeat(NOTE_BYTES + 1 - note.length), ["oversize-record"], 0],
  ["line feeds that alone fill the byte bound", (note) => note + "\n".repeat(NOTE_BYTES), ["oversize-record"], 0],
  // Each of these bytes is decoded as U+FFFD, whose UTF-8 is three bytes, so
  // the decoded text is over the bound and the note is not.
  ["bytes that are not UTF-8 in a member no reader looks at", (note) => Buffer.concat([Buffer.from(note.replace(/\}\s*$/, ',"other":"')), Buffer.alloc(NOTE_BYTES / 2, 0xff), Buffer.from('"}')]), [], 1],
  // The copy reads these from containers it makes, which are longer than the
  // notes: by what decoding adds, and, in SHA-1, by its longer IDs.
  ["bytes that are not UTF-8 in its record", (note) => inRecord(note, Buffer.alloc(NOTE_BYTES / 2, 0xff)), [], 1],
  ["a record that takes it to the byte bound", (note) => inRecord(note, "x".repeat(NOTE_BYTES - inRecord(note, "").length)), [], 1],
];

for (const format of ["sha1", "sha256"]) {
  test(`a note's text is taken and measured alike by every reader, so the copy reports each note as the original does (${format})`, () => {
    const history = makeSpelledNotes(format, AROUND_CASES.length, (commits) => AROUND_CASES.map(([, around], k) => [commits[k], around(holding(`prov_${k}`, commits[k]))]));
    const translate = translator(history);
    const commits = history.git("rev-list", "--reverse", "main").split("\n").map(translate);
    for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      const report = JSON.parse(answered);
      assert.deepEqual(report, asCopy(JSON.parse(expected), history), args.join(" "));
      const { targetCount, records } = report.scopes.sharedPortable.notes;
      assert.equal(targetCount, AROUND_CASES.length);
      for (const [k, [name, , codes, count]] of AROUND_CASES.entries()) {
        assert.deepEqual(report.diagnostics.filter((item) => item.subject === commits[k]).map((item) => item.code), codes, name);
        assert.equal(records.filter((record) => record.attachment === commits[k]).length, count, name);
      }
    }
    // Every reader of records reads the ones the report counts. The original's
    // `receipts` also shows a note that is not JSON, which the copy reports as
    // malformed and leaves out.
    const shown = AROUND_CASES.flatMap(([, , , count], k) => (count === 1 ? [`prov_${k}`] : []));
    for (const [args, ids] of [
      [["provenance", "--all", "--json"], (answer) => JSON.stringify(answer).match(/prov_\d+/g)],
      [["receipts", "--json"], (answer) => answer.map((record) => record.id ?? record.type)],
    ]) {
      const { expected, answered } = both(history, translate, args);
      const wanted = JSON.parse(expected);
      assert.deepEqual(JSON.parse(answered), Array.isArray(wanted) ? wanted.filter((record) => record.type !== "legacy-note") : wanted, args.join(" "));
      assert.deepEqual([...new Set(ids(JSON.parse(answered)))].sort(), [...shown].sort(), args.join(" "));
    }
    // So a declaration meets the record the note already has, or none.
    for (const [name, code] of [
      ["a byte order mark before it", "already-exists"],
      ["U+0085 before it", null],
      ["line feeds that take it a byte over the bound", "resource-bound-exceeded"],
      ["bytes that are not UTF-8 in its record", "already-exists"],
      ["a record that takes it to the byte bound", "already-exists"],
    ]) {
      const commit = commits[AROUND_CASES.findIndex((each) => each[0] === name)];
      const git = history.git("rev-list", "--reverse", "main").split("\n")[commits.indexOf(commit)];
      const declare = (id) => ["provenance", "declare", id, "--authored-by", "A U Thor <author@example.com>", "--json"];
      for (const answer of [cst(history.repo, declare(git), {}), cstWithoutGit(history.native, [...declare(commit), "--actor", "C O Mitter"])]) {
        assert.equal(JSON.parse(answer.stdout).code ?? null, code, `${name}: ${answer.stdout.slice(0, 400)}`);
      }
    }
    const checked = cst(history.native, ["fsck"]);
    assert.equal(checked.status, 0, checked.stderr);
  });
}

/**
 * Notes import cannot read (facts.md §3.3, reason 01) and one it can, the
 * control, each with the code the Git-backed `cst provenance declare` refuses it with,
 * or `null` where it writes the record beside what the note held (#566).
 */
const UNREADABLE_CASES = [
  ["an empty container, the control", EMPTY_CONTAINER, null],
  ["not JSON", "junk\n", null],
  ["not JSON, with whitespace around it", " \n\t two  words\r\n\n", null],
  ["not JSON and not UTF-8", Buffer.from([0x20, 0x6a, 0xff, 0xc3, 0x0a]), null],
  ["no text", "", null],
  ["only whitespace", " \n", null],
  ["a JSON array", "[1]", "wrong-record-family"],
  ["a JSON object with no schema", '{"a":1}', "wrong-record-family"],
  ["a container of another schema", '{"schema":"other.note/v1","records":[]}', "wrong-record-family"],
  ["a container of a later version", '{"schema":"causet.note/v2","records":[]}', "wrong-record-family"],
  ["a container over the record bound", JSON.stringify({ schema: "causet.note/v1", records: Array(4097).fill(0) }), "resource-bound-exceeded"],
  ["text over the byte bound", "x".repeat(NOTE_BYTES + 1), "resource-bound-exceeded"],
  ["an empty container whose other members leave no room for a record", JSON.stringify({ schema: "causet.note/v1", records: [], other: "x".repeat(NOTE_BYTES - 100) }), "resource-bound-exceeded"],
  // Each control character is six bytes of JSON, so the note this makes is
  // over the byte bound though its text is not.
  ["text whose record would be over the byte bound", "\u0001".repeat(1500000), "resource-bound-exceeded"],
];

/** Each case's note on a commit of its own, and that commit. */
function makeUnreadable(format) {
  const history = makeSpelledNotes(format, UNREADABLE_CASES.length, (commits) => UNREADABLE_CASES.map(([, text], k) => [commits[k], text]));
  return { ...history, commits: history.git("rev-list", "--reverse", "main").split("\n") };
}

/**
 * A `metadata` report whose records of `ids`, one for each side's own
 * declaration, which differ in ID, time and so digest, are alike: each ID the
 * place it has in `ids`, and no digest. Lists are in order of their text.
 */
function withoutOwn(report, ids) {
  const text = [...ids].reduce((all, [id, place]) => all.replaceAll(id, `declared ${place}`), JSON.stringify(report));
  const alike = (value) => {
    if (Array.isArray(value)) return value.map(alike).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    if (value === null || typeof value !== "object") return value;
    const own = typeof value.id === "string" && value.id.startsWith("declared ");
    return Object.fromEntries(Object.entries(value).filter(([key]) => !(own && key === "digest")).map(([key, item]) => [key, alike(item)]));
  };
  return alike(JSON.parse(text));
}

for (const format of ["sha1", "sha256"]) {
  test(`provenance recorded beside a note import cannot read is written or refused, and then reported, on the copy as on the original (${format})`, () => {
    const history = makeUnreadable(format);
    const translate = translator(history);
    const own = { original: new Map(), copy: new Map() };
    const agree = (when) => {
      for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
        const { expected, answered } = bothWithStatus(history, translate, args);
        assert.deepEqual(
          withoutOwn(JSON.parse(answered), own.copy),
          withoutOwn(asCopy(JSON.parse(expected), history), own.original),
          `${args.join(" ")} ${when}`,
        );
      }
      return JSON.parse(cst(history.native, ["metadata", "validate", "--json"]).stdout);
    };
    const before = agree("before");
    const written = () => [TYPES.fact, TYPES.factLogEntry, TYPES.operation].map((type) => heldBodies(history.native, type).size);

    const declare = (commit) => ["provenance", "declare", commit, "--generated-by", "example-model", "--json"];
    for (const [k, [name, , code]] of UNREADABLE_CASES.entries()) {
      const commit = history.commits[k];
      const native = translate(commit);
      const expected = cst(history.repo, declare(commit), {});
      const held = written();
      const answered = cstWithoutGit(history.native, [...declare(native), "--actor", "C O Mitter"]);
      const [original, copy] = [JSON.parse(expected.stdout), JSON.parse(answered.stdout)];
      assert.equal(answered.status, expected.status, `${name}: ${answered.stdout}`);
      if (code === null) {
        assert.equal(expected.status, 0, `${name}: ${expected.stdout}`);
        own.original.set(original.provenance.id, k);
        own.copy.set(copy.provenance.id, k);
        continue;
      }
      assert.equal(original.code, code, name);
      assert.equal(copy.code, code, name);
      assert.equal(copy.message, translate(original.message), name);
      assert.doesNotMatch(copy.details, /git notes/, `${name}: no Git command inspects a native repository`);
      if (code === "wrong-record-family") assert.match(copy.details, /import it again/, name);
      const reviewed = cstWithoutGit(history.native, ["provenance", "review", native, "--actor", "R E Viewer", "--json"]);
      assert.equal(reviewed.status, 1, name);
      assert.equal(JSON.parse(reviewed.stdout).code, code, `${name}: a review`);
      assert.deepEqual(written(), held, `${name}: a refusal writes nothing`);
    }
    const after = agree("after");
    const { targetCount, records } = after.scopes.sharedPortable.notes;
    assert.equal(targetCount, UNREADABLE_CASES.length, "one note on each commit");
    assert.equal(targetCount, before.scopes.sharedPortable.notes.targetCount);
    assert.equal(records.length, 9, "six declarations and three legacy notes");
    const checked = cst(history.native, ["fsck"]);
    assert.equal(checked.status, 0, checked.stderr);

    // An import of the declared original brings its records in beside the
    // copy's own, with each old text once.
    const again = cst(history.root, ["import", "source", "native"]);
    assert.equal(again.status, 0, again.stderr);
    const joined = JSON.parse(cst(history.native, ["metadata", "validate", "--json"]).stdout).scopes.sharedPortable.notes;
    assert.equal(joined.targetCount, UNREADABLE_CASES.length);
    assert.equal(joined.records.length, 15, "both declarations on each commit, and three legacy notes");
  });
}

test("a review joins the text of a note import cannot read until it is undone, and an import that brings in a note cst refuses to write into leaves it a note of its own", () => {
  const history = makeUnreadable("sha1");
  const translate = translator(history);
  const validate = () => {
    const { status, stdout } = cst(history.native, ["metadata", "validate", "--json"]);
    return { status, report: JSON.parse(stdout) };
  };
  const at = (report, commit) => {
    const { records } = report.scopes.sharedPortable.notes;
    return [records.filter((record) => record.attachment === commit).length, report.diagnostics.filter((item) => JSON.stringify(item).includes(commit)).map((item) => item.code)];
  };
  const before = validate();
  const junk = translate(history.commits[UNREADABLE_CASES.findIndex(([name]) => name === "not JSON")]);
  assert.deepEqual(at(before.report, junk), [0, ["malformed-record"]]);
  const review = (commit) => {
    const reviewed = cst(history.native, ["provenance", "review", commit, "--actor", "R E Viewer", "--kind", "human"]);
    assert.equal(reviewed.status, 0, reviewed.stderr);
    return validate();
  };
  const once = review(junk);
  assert.deepEqual(at(once.report, junk), [2, ["unknown-schema"]]);
  const undone = cst(history.native, ["op", "undo", "--actor", "C O Mitter"]);
  assert.equal(undone.status, 0, undone.stderr);
  assert.deepEqual(validate(), before, "after the undo");

  // A review joins what a declaration joins, in every note it is written into.
  for (const [name] of UNREADABLE_CASES.filter(([, , code]) => code === null)) {
    const commit = translate(history.commits[UNREADABLE_CASES.findIndex((each) => each[0] === name)]);
    const legacy = name.startsWith("not JSON") ? 1 : 0;
    assert.deepEqual(at(review(commit).report, commit), [1 + legacy, legacy ? ["unknown-schema"] : []], name);
  }
  const after = validate();
  const { targetCount } = before.report.scopes.sharedPortable.notes;
  assert.equal(after.report.scopes.sharedPortable.notes.targetCount, targetCount);
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(validate(), after, "an import of an unchanged original");

  // The record came first, so nothing could refuse it: both are reported,
  // whether the note is no container, is over the byte bound as it is
  // stored, or is text the record cannot join without going over it.
  const empty = history.commits[0];
  for (const [note, code] of [["[1]\n", "malformed-record"], ["x" + " ".repeat(NOTE_BYTES), "oversize-record"], ["\u0001".repeat(1500000), "malformed-record"]]) {
    noteAndImport(history, empty, note);
    const beside = validate();
    assert.deepEqual(at(beside.report, translate(empty)), [1, [code]]);
    assert.equal(beside.report.scopes.sharedPortable.notes.targetCount, targetCount + 1);
  }
});

test("a record that would take its commit's whole note over a container bound is refused on the copy, counting every record the note has", () => {
  const full = JSON.stringify({ schema: "causet.note/v1", records: Array(4096).fill(0) });
  // Room for one review beside the text, and not for four.
  const nearly = "x".repeat(NOTE_BYTES - 1000);
  const history = makeSpelledNotes("sha1", 2, (commits) => [[commits[0], full], [commits[1], nearly]]);
  const translate = translator(history);
  const [first, second] = history.git("rev-list", "--reverse", "main").split("\n");
  const counts = () => {
    const report = JSON.parse(cst(history.native, ["metadata", "validate", "--json"]).stdout);
    return [report.scopes.sharedPortable.notes.recordCount, report.diagnostics.filter((item) => item.code === "oversize-record").length];
  };
  const refusal = ({ status, stdout }) => {
    assert.equal(status, 1, stdout);
    const { code, message } = JSON.parse(stdout);
    return { code, message };
  };
  assert.deepEqual(counts(), [4096, 0]);
  const declare = (commit) => ["provenance", "declare", commit, "--generated-by", "example-model", "--json"];
  const expected = refusal(cst(history.repo, declare(first), {}));
  assert.equal(expected.code, "resource-bound-exceeded");
  assert.deepEqual(
    refusal(cst(history.native, [...declare(translate(first)), "--actor", "C O Mitter"])),
    { ...expected, message: translate(expected.message) },
  );
  assert.deepEqual(counts(), [4096, 0], "a refusal writes nothing");

  const reviews = ["one", "two", "three", "four"].map((name) => cst(history.native, ["provenance", "review", translate(second), "--actor", name, "--json"]));
  const written = reviews.filter(({ status }) => status === 0).length;
  assert.ok(written >= 1 && written < 4, `${written} of 4 reviews written`);
  for (const refused of reviews.slice(written)) {
    assert.equal(refusal(refused).code, "resource-bound-exceeded");
  }
  assert.deepEqual(counts(), [4096 + 1 + written, 0], "each review written is reported beside the text");
});

test("a record that takes its commit's whole note to exactly a container bound is written on the copy, and one that takes it a byte over is refused", () => {
  const commitsOf = (history) => history.git("rev-list", "--reverse", "main").split("\n");
  const by = { declaration: ["--generated-by", "example-model"], review: ["--reviewed-by", "reviewer-one"] };
  const declare = (commit, who) => ["provenance", "declare", commit, ...who, "--json"];
  const size = (note) => Buffer.byteLength(JSON.stringify(note, null, 2)) + 1;

  // How long a text takes the note Git-backed cst makes of it and `added`,
  // records it wrote beside a text of one byte, to the byte bound.
  const sample = makeSpelledNotes("sha1", 2, (commits) => commits.map((commit) => [commit, "x"]));
  const [[legacy, declaration], [, review]] = [by.declaration, by.review].map((who, k) => {
    const commit = commitsOf(sample)[k];
    const declared = cst(sample.repo, declare(commit, who), {});
    assert.equal(declared.status, 0, declared.stdout);
    const shown = sample.run(["notes", "--ref=causet", "show", commit]).toString();
    const note = JSON.parse(shown);
    assert.equal(size(note), Buffer.byteLength(shown), "a note is laid out as measured here");
    return note.records;
  });
  const upTo = (...added) => NOTE_BYTES - (size({ schema: "causet.note/v1", records: [legacy, ...added] }) - 1);

  // The second commit's record names the first, and is no record of the first's.
  const carried = (commits) => JSON.stringify({ schema: "causet.note/v1", records: [{ ...declaration, id: "prov_carried", commit: commits[1], origin: "carried", carriedFrom: [commits[0]] }] });
  const history = makeSpelledNotes("sha1", 7, (commits) => [
    JSON.stringify({ schema: "causet.note/v1", records: Array(4095).fill(0) }),
    carried(commits),
    "x".repeat(upTo(declaration)),
    "x".repeat(upTo(declaration) + 1),
    "x".repeat(upTo(review, review)),
    "x".repeat(upTo(review, review) + 1),
    // The bound measures the note, not the text trimmed from it (#563).
    "x" + " ".repeat(NOTE_BYTES),
  ].map((text, k) => [commits[k], text]));
  const translate = translator(history);
  const commits = commitsOf(history);
  const outcome = ({ status, stdout }) => (status === 0 ? "written" : JSON.parse(stdout).code);
  const refused = "resource-bound-exceeded";

  for (const [k, expected] of [[0, "written"], [2, "written"], [3, refused], [6, refused]]) {
    assert.equal(outcome(cst(history.repo, declare(commits[k], by.declaration), {})), expected, `commit ${k}, the original`);
    assert.equal(outcome(cst(history.native, [...declare(translate(commits[k]), by.declaration), "--actor", "C O Mitter"])), expected, `commit ${k}, the copy`);
  }
  for (const [k, expected] of [[4, ["written", "written"]], [5, ["written", refused]]]) {
    const reviews = ["reviewer-one", "reviewer-two"].map((name) => outcome(cst(history.native, ["provenance", "review", translate(commits[k]), "--actor", name, "--json"])));
    assert.deepEqual(reviews, expected, `commit ${k}, two reviews on the copy`);
  }

  // Each note at a bound is one note still, with every record written to it.
  const { scopes, diagnostics } = JSON.parse(cst(history.native, ["metadata", "validate", "--json"]).stdout);
  const { targetCount, records } = scopes.sharedPortable.notes;
  assert.equal(targetCount, 7);
  assert.deepEqual(commits.map((commit) => records.filter((record) => record.attachment === translate(commit)).length), [4096, 1, 2, 0, 3, 2, 0]);
  assert.deepEqual(diagnostics.filter((item) => item.code === "oversize-record").map((item) => item.subject), [translate(commits[6])]);
});

test("native provenance after undo ignores the foreign note of the undone import", () => {
  const history = makeSpelledNotes("sha1", 1, ([id]) => [[id, '{"schema":"causet.note/v1","records":[0]}']]);
  const native = (...args) => cstWithoutGit(history.native, [...args, "--json"]);
  const view = () => JSON.parse(native("op", "show").stdout).view;
  const original = view();
  const declare = () => native("provenance", "declare", "HEAD", "--generated-by", "model", "--actor", "T");
  noteAndImport(history, "HEAD", "[]");
  assert.equal(JSON.parse(declare().stdout).code, "wrong-record-family");
  const undo = native("op", "undo", "--actor", "T");
  assert.equal(undo.status, 0, undo.stdout);
  assert.deepEqual(view(), original);
  const accepted = declare();
  assert.equal(accepted.status, 0, accepted.stdout);
});

for (const format of ["sha1", "sha256"]) {
  test(`native provenance counts members beside records in the rewritten note (${format})`, () => {
    const container = (record, other) => ({ schema: "causet.note/v1", records: [record], other });
    const application = ([originCommit, targetBefore, appliedCommit]) => ({
      schema: "causet.application/v1", type: "application", id: "app_example",
      originCommit, targetBefore, appliedCommit, originChangeId: "ch_x", appliedChangeId: "ch_x", relation: "causal",
    });
    for (const review of [false, true]) {
      const by = review ? ["--reviewed-by", "reviewer"] : ["--generated-by", "model"];
      const original = (h, id, ...flags) => cst(h.repo, ["provenance", "declare", id, ...by, ...flags], {});
      const sample = makeSpelledNotes(format, 3, (ids) => [[ids[2], JSON.stringify(container(application(ids), ""))]]);
      const written = original(sample, "HEAD", "--json");
      assert.equal(written.status, 0, written.stdout);
      const room = NOTE_BYTES - sample.run(["notes", "--ref=causet", "show", "HEAD"]).length;

      // The reported note has 100 bytes to spare as stored. The application
      // note would be one byte over after the rewrite, including its newline.
      const padding = NOTE_BYTES - 100 - JSON.stringify(container(0, "")).length;
      // Git inserts two newlines when it joins the fanned and flat paths.
      const reported = JSON.stringify(container(0, "x".repeat(review ? padding - 2 : padding)));
      let exact;
      const history = makeSpelledNotes(format, 3, (ids) => {
        exact = container(application(ids), "x".repeat(room));
        const first = ids[0].toUpperCase();
        const split = review ? 1 : reported.length;
        return [
          [fanned(first, 2), reported.slice(0, split)],
          ...(review ? [[first, reported.slice(split)]] : []),
          [ids[2], JSON.stringify({ ...exact, other: exact.other + "x" })],
        ];
      });
      const native = (...args) => cstWithoutGit(history.native, args);
      const writeArgs = (id, ...flags) => review
        ? ["provenance", "review", id, "--actor", "reviewer", ...flags]
        : ["provenance", "declare", id, ...by, "--actor", "C O Mitter", ...flags];
      const write = (...args) => native(...writeArgs(...args));
      const state = (id) => ({
        entries: JSON.parse(native("provenance", id, "--json").stdout).entries,
        operation: JSON.parse(native("op", "show", "--json").stdout).id,
        counts: [TYPES.fact, TYPES.factLogEntry, TYPES.operation].map((type) => heldBodies(history.native, type).size),
      });
      const refused = (id) => {
        const before = state(id);
        const expected = original(history, id, "--json");
        assert.equal(expected.status, 1, expected.stdout);
        const { code, message } = JSON.parse(expected.stdout);
        assert.equal(code, "resource-bound-exceeded");
        const answer = write(id, "--json");
        assert.equal(answer.status, 1, answer.stdout);
        assert.deepEqual(JSON.parse(answer.stdout), JSON.parse(expected.stdout));
        const human = write(id);
        assert.equal(human.status, 1);
        assert.ok(human.stderr.includes(message), human.stderr);
        assert.equal(human.stderr, original(history, id).stderr);
        assert.deepEqual(state(id), before);
        return JSON.parse(expected.stdout);
      };
      refused("HEAD~2");
      const over = refused("HEAD");
      const initial = state("HEAD").operation;

      // Only the sibling changed. The imported record must be counted once,
      // and the next write must count the native record too.
      noteAndImport(history, "HEAD", JSON.stringify(exact));
      refused("HEAD~2");
      const fresh = cst(history.root, ["import", "source", "fresh"]);
      assert.equal(fresh.status, 0, fresh.stderr);
      const reference = original(history, "HEAD", "--json");
      assert.equal(reference.status, 0, reference.stdout);
      assert.equal(history.run(["notes", "--ref=causet", "show", "HEAD"]).length, NOTE_BYTES);
      const control = cstWithoutGit(path.join(history.root, "fresh"), writeArgs("HEAD", "--json"));
      assert.equal(control.status, 0, control.stdout);
      const accepted = write("HEAD", "--json");
      assert.equal(accepted.status, 0, accepted.stdout);
      const before = state("HEAD");
      assert.equal(before.entries.length, 1);
      const next = review ? native("provenance", "review", "HEAD", "--actor", "another", "--json") : write("HEAD", "--json");
      assert.equal(next.status, 1);
      assert.equal(JSON.parse(next.stdout).code, review ? "resource-bound-exceeded" : "already-exists");
      assert.deepEqual(state("HEAD"), before);

      // Restoring the first import must also restore its one extra byte.
      const restored = native("op", "restore", initial, "--actor", "T", "--json");
      assert.equal(restored.status, 0, restored.stdout);
      const earlier = state("HEAD");
      assert.deepEqual(earlier.entries, []);
      const again = write("HEAD", "--json");
      assert.equal(again.status, 1, again.stdout);
      assert.deepEqual(JSON.parse(again.stdout), over);
      assert.deepEqual(state("HEAD"), earlier);
    }
  });
}

/**
 * That two long lists are the same, shown by the first place they differ:
 * a diff of thousands of records takes a minute and more memory than there is.
 */
function assertSameList(actual, expected, message) {
  const at = expected.findIndex((item, k) => !isDeepStrictEqual(actual[k], item));
  if (at >= 0) assert.deepEqual(actual[at], expected[at], `${message}: item ${at}`);
  assert.equal(actual.length, expected.length, `${message}: how many`);
}

for (const format of ["sha1", "sha256"]) {
  test(`every record is read on the copy where an import and a review together take a commit over the record bound, which still holds for a stored note and for a write (${format})`, async () => {
    const full = registry().bounds.noteContainerRecords;
    // How many records each commit's note gets, and whether the copy
    // recorded a review on the commit first.
    const cases = [[full, false], [full - 1, true], [full, true], [full + 1, false], [full + 1, true]];
    const history = makeSpelledNotes(format, cases.length, () => []);
    const original = (...args) => {
      const { status, stdout, stderr } = cst(history.repo, args, {});
      assert.equal(status, 0, stderr);
      return stdout;
    };
    const translate = translator(history);
    const commits = history.git("rev-list", "--reverse", "main").split("\n");
    const native = (...args) => cstWithoutGit(history.native, args);
    const answered = (...args) => {
      const { status, stdout, stderr } = native(...args);
      assert.equal(status, 0, `${args.join(" ")}: ${stdout.slice(0, 2000)}${stderr}`);
      return stdout;
    };
    const review = (commit, reviewer) => native("provenance", "review", translate(commit), "--actor", reviewer, "--json");
    const reviews = cases.map(([, reviewed], k) => {
      if (!reviewed) return [];
      const written = review(commits[k], "T");
      assert.equal(written.status, 0, written.stdout);
      return [JSON.parse(written.stdout).provenance.id];
    });
    const entries = (commit) => JSON.parse(answered("provenance", translate(commit), "--json")).entries.map(({ id }) => id);
    assert.deepEqual(commits.map(entries), reviews, "each review is read before the import");

    // Every record has a time of its own, so its place in each answer is known.
    const written = cases.map(([count], k) => Array.from({ length: count }, (_, n) => ({
      ...JSON.parse(holding(`prov_${k}_${n}`, commits[k])).records[0],
      createdAt: new Date(Date.UTC(2005, 3, 7) + n * cases.length + k).toISOString(),
    })));
    const notes = written.map((records) => JSON.stringify({ schema: "causet.note/v1", records }));
    assert.ok(notes.every((note) => note.length < NOTE_BYTES), "only the record bound is crossed");
    for (const [k, note] of notes.slice(1).entries()) {
      history.run(["notes", "--ref=causet", "add", "-F", "-", commits[k + 1]], note);
    }
    noteAndImport(history, commits[0], notes[0]);

    // A stored note over the bound gives nothing. The review beside one is
    // in no stored note, so it is read.
    const imported = written.map((records) => (records.length > full ? [] : records));
    const expected = imported.map((records, k) => [...records.map(({ id }) => id), ...reviews[k]]);
    assert.equal(expected[2].length, full + 1);
    const over = [3, 4].map((k) => translate(commits[k]));
    const total = expected.flat().length;
    const [status, validation, listed, shown] = await readsWithoutGit(history.native, [
      ["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["receipts", "--json"], ["receipts"],
    ]);
    for (const [command, text] of [["status", status], ["validate", validation]]) {
      const report = JSON.parse(text);
      const { targetCount, recordCount, acceptedCount, records } = report.scopes.sharedPortable.notes;
      // The last commit has its stored note and, beside it, its review.
      assert.deepEqual({ targetCount, recordCount, acceptedCount }, { targetCount: cases.length + 1, recordCount: total, acceptedCount: total }, command);
      assert.deepEqual(report.diagnostics.map(({ code, subject }) => [code, subject]).sort(), over.map((commit) => ["oversize-record", commit]).sort(), command);
      for (const [k, commit] of commits.entries()) {
        const ids = records.filter((record) => record.attachment === translate(commit)).map(({ id }) => id);
        assertSameList(ids.sort(), [...expected[k]].sort(), `${command} of commit ${k}`);
      }
    }
    for (const [k, commit] of commits.entries()) {
      assertSameList(entries(commit), expected[k], `provenance of commit ${k}`);
    }
    const receipts = JSON.parse(listed);
    const inOrder = [...imported.flat().sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(({ id }) => id), ...reviews.flat()];
    assertSameList(receipts.map(({ id }) => id), inOrder, "receipts");
    // As a person reads them.
    assert.ok(shown.startsWith(`${total} causal records\n`), shown.slice(0, 200));
    assertSameList(answered("provenance", translate(commits[2])).match(/\bprov_\w+/g), expected[2], "provenance as a person reads it");

    // The original reads its full notes, and none over the bound. The copy
    // answers for the records it imported as the original does.
    const report = JSON.parse(original("metadata", "status", "--json"));
    assert.equal(report.scopes.sharedPortable.notes.acceptedCount, imported.flat().length);
    assert.deepEqual(report.diagnostics.map(({ code, subject }) => [code, subject]).sort(), [3, 4].map((k) => ["oversize-record", commits[k]]).sort());
    const ours = new Set(reviews.flat());
    assertSameList(receipts.filter(({ id }) => !ours.has(id)), JSON.parse(translate(original("receipts", "--json"))), "the original's receipts");

    // A write is still held to the bound, and one that repeats a review is
    // refused for that first, at the bound and over it.
    const state = () => [
      JSON.parse(answered("op", "show", "--json")).id,
      ...[TYPES.fact, TYPES.factLogEntry, TYPES.operation].map((type) => heldBodies(history.native, type).size),
    ];
    const before = state();
    const refusals = [1, 2].flatMap((k) => [[k, "T", "already-exists"], [k, "U", "resource-bound-exceeded"]]);
    await Promise.all(refusals.map(([k, reviewer, code]) => assert.rejects(
      readsWithoutGit(history.native, [["provenance", "review", translate(commits[k]), "--actor", reviewer, "--json"]]),
      (refused) => refused.code === 1 && JSON.parse(refused.stdout).code === code,
      `${reviewer} on commit ${k}`,
    )));
    assert.deepEqual(state(), before, "a refusal writes nothing");

    const again = cst(history.root, ["import", "source", "native"]);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(state(), before, "an import of an unchanged original writes nothing");
    assertSameList(entries(commits[2]), expected[2], "provenance after it");
  });
}

/**
 * A Git repository in `format` with one commit, and helpers: `run` and `git`
 * must succeed and give their output, `write` writes a work-tree file, and
 * `importIt` imports it, again when it was before.
 */
function makeRepository(format) {
  const root = scratch();
  const repo = path.join(root, "source");
  fs.mkdirSync(repo);
  const run = (command, args, { input, env = {}, status = 0 } = {}) => {
    const result = spawnSync(command, args, { cwd: repo, env: testEnv(env), input, encoding: "utf8" });
    assert.equal(result.status, status, `${command} ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout.trim();
  };
  const git = (...args) => run("git", args);
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  const importIt = () => {
    const imported = cst(root, ["import", "source", "native"]);
    assert.equal(imported.status, 0, imported.stderr);
  };
  git("init", "-q", "-b", "main", `--object-format=${format}`);
  git("config", "user.name", "C O Mitter");
  git("config", "user.email", "committer@example.com");
  git("config", "core.autocrlf", "false");
  write("base.txt", "base\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { root, repo, native: path.join(root, "native"), format, run, git, write, importIt };
}

for (const format of ["sha1", "sha256"]) {
  test(`a resolution whose originating commit was collected is used on the copy as on the original, that commit's Git ID kept (${format})`, () => {
    // A reconciliation that crashes once its resolution is published, is
    // aborted, and has the commit it was making collected: the validators do
    // not look for that commit, so the original still uses the resolution.
    const history = makeRepository(format);
    const { git, run, write } = history;
    git("switch", "-q", "-c", "source");
    write("base.txt", "source\n");
    git("commit", "-q", "-am", "source");
    git("switch", "-q", "main");
    write("base.txt", "target\n");
    git("commit", "-q", "-am", "target");
    const original = (args, options) => run(cstCommand, [...cstPrefix(), ...args], options);
    assert.equal(JSON.parse(cst(history.repo, ["reconcile", "source", "--json"], {}).stdout).code, "conflict-paused");
    write("base.txt", "resolved\n");
    git("add", "base.txt");
    original(["reconcile", "--continue", "--json"], { env: { CAUSET_TEST_FAULT: "retention:after-publish" }, status: 70 });
    original(["reconcile", "--abort", "--json"]);
    git("reflog", "expire", "--expire=now", "--all");
    git("gc", "-q", "--prune=now");
    const carrier = git("for-each-ref", "--format=%(objectname)", "refs/causet/resolutions");
    const [record] = JSON.parse(git("notes", "--ref=causet", "show", carrier)).records;
    run("git", ["cat-file", "-e", record.originatingCommit], { status: 1 });

    history.importIt();
    const translate = translator(history);
    for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
      const { expected, answered } = bothWithStatus(history, translate, args);
      const report = JSON.parse(answered);
      assert.deepEqual(report, asCopy(JSON.parse(expected), history), args.join(" "));
      assert.equal(report.scopes.sharedPortable.resolutions.acceptedRefCount, 1);
    }
    // A change's identity and a ref's name are never translated (facts.md §3.2).
    const { expected, answered } = both(history, translate, ["receipts", "--json"]);
    const { originatingChangeId, ref } = record;
    assert.deepEqual(JSON.parse(answered), JSON.parse(expected).map((each) => (each.id === record.id ? { ...each, originatingChangeId, ref } : each)));
    assert.equal(JSON.parse(answered).find((each) => each.id === record.id).originatingCommit, record.originatingCommit);
    assert.deepEqual(parkedAt(history.native), []);
    const checked = cst(history.native, ["fsck"]);
    assert.equal(checked.status, 0, checked.stderr);
  });
}

test("an import leaves out what the original answers for only from loose objects, until a ref reaches them", () => {
  const history = makeRepository("sha1");
  const { git, run } = history;
  const blob = (text) => run("git", ["hash-object", "-w", "--stdin"], { input: text });
  const note = (on, records) => run("git", ["notes", "--ref=causet", "add", "-F", "-", on], { input: JSON.stringify({ schema: "causet.note/v1", records }) });
  // A resolution as cst writes one, but for the retention commit that
  // reaches its stages.
  const stages = Object.fromEntries(["base", "ours", "theirs"].map((stage) => [stage, { mode: "100644", blob: blob(`the ${stage} stage\n`) }]));
  const signature = `rsig_${createHash("sha256").update(JSON.stringify({ algorithm: "ordered-three-way-blobs/v1", ...stages })).digest("hex")}`;
  const result = blob("resolved\n");
  const tree = run("git", ["mktree"], { input: `100644 blob ${result}\tresult\n` });
  const carrier = git("commit-tree", tree, "-m", `Conflict resolution\n\nResolution-Signature: ${signature}\nResult-Blob: ${result}`);
  const ref = `refs/causet/resolutions/${signature}/${result}`;
  git("update-ref", ref, carrier);
  // A commit no ref reaches, as an amend leaves one: the resolution's
  // originating commit, which the validators do not look for, and the
  // attachment of an empty container.
  const amended = git("commit-tree", "HEAD^{tree}", "-m", "amended since");
  note(carrier, [{
    schema: "causet.resolution/v1", type: "resolution", id: "res_loose", signature, algorithm: "ordered-three-way-blobs/v1", ...stages,
    resultBlob: result, resultMode: "100644", originalPath: "base.txt", originatingApplication: "app_x", originatingCommit: amended,
    originatingChangeId: "ch_x", decision: "created", ref, resolutionCommit: carrier, createdAt: "2026-01-01T00:00:00.000Z",
  }]);
  note(amended, []);

  history.importIt();
  const found = cst(history.repo, ["metadata", "validate", "--json"], {});
  assert.equal(found.status, 0, found.stdout + found.stderr);
  const lacking = cstWithoutGit(history.native, ["metadata", "validate", "--json"]);
  assert.equal(lacking.status, 1, lacking.stderr);
  const missing = JSON.parse(lacking.stdout).diagnostics.filter((item) => item.severity === "error" && item.code !== "missing-resolution-record");
  assert.deepEqual(missing.map((item) => [item.code, item.subject]).sort(), [
    ["missing-attachment", amended],
    ...Array(3).fill(["missing-referenced-object", "res_loose"]),
  ]);

  const originating = () => {
    const listed = cstWithoutGit(history.native, ["receipts", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    return JSON.parse(listed.stdout).filter((each) => each.id === "res_loose").map((each) => each.originatingCommit);
  };
  assert.deepEqual(originating(), [], "no reader uses a record whose required objects are missing");

  const retained = cst(history.repo, ["metadata", "retain", "--apply", "--json"], {});
  assert.equal(retained.status, 0, retained.stderr);
  history.importIt();
  assert.deepEqual(originating(), [amended], "still unheld, so still its Git ID");
  // Held since, it is native, and the fact that kept its Git ID is retired.
  git("update-ref", "refs/keep/amended", amended);
  history.importIt();
  assert.deepEqual(originating(), [names(history.native, "sha1").get(amended)]);
  const checked = cst(history.native, ["fsck"]);
  assert.equal(checked.status, 0, checked.stderr);
  const { expected, answered } = bothWithStatus(history, translator(history), ["metadata", "validate", "--json"]);
  assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), history));
  assert.equal(JSON.parse(answered).summary.errors, 0);
});

test("a resolution cst wrote is valid on the copy as on the original: its Git record keeps the stage order its signature hashes", async () => {
  // A generated history whose index forces a resolution, as `cst resolve`
  // writes one: stages of `{ mode, blob }`, which the canonical profile
  // would reorder. One under the legacy names would need migrating first.
  let made;
  let root;
  for (let tries = 0, index = CASES.indexOf("resolution"); ; tries += 1, index += CASES.length) {
    assert.ok(tries < 10, "ten histories forcing a resolution all keep the legacy names");
    root = scratch();
    made = generatedHistory({ directory: path.join(root, "source"), seed: "causet-n1", index, env: (more = {}) => testEnv(more) });
    await made.generate();
    if (!made.cases.has("legacy-names")) break;
  }
  const imported = cst(root, ["import", made.path, "native"]);
  assert.equal(imported.status, 0, imported.stderr);
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  const original = spawnSync(cstCommand, [...cstPrefix(), "metadata", "validate", "--json"], {
    cwd: work, env: testEnv({ GIT_DIR: made.path, GIT_WORK_TREE: work }), encoding: "utf8",
  });
  const copy = cstWithoutGit(path.join(root, "native"), ["metadata", "validate", "--json"]);
  const resolutions = (output) => JSON.parse(output).scopes.sharedPortable.notes.records
    .filter((record) => record.type === "resolution")
    .map(({ id, valid, diagnostics }) => ({ id, valid, diagnostics }));
  assert.ok(resolutions(original.stdout).some((record) => record.valid), original.stdout);
  assert.deepEqual(resolutions(copy.stdout), resolutions(original.stdout));
  assert.ok(!copy.stdout.includes("resolution-signature-mismatch"), copy.stdout);
});

test("a record the validators accept but import parks, such as one holding a fraction, is reported and used by no reader", () => {
  const history = makeHistory();
  const head = history.git("rev-parse", "HEAD");
  const record = {
    schema: "causet.provenance/v1", type: "provenance", id: "prov_fraction0001", commit: head, changeId: null,
    origin: "declared", carriedFrom: [], actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }],
    createdAt: "2026-01-01T00:00:00.000Z", weight: 0.5,
  };
  noteAndImport(history, head, `${JSON.stringify({ schema: "causet.note/v1", records: [record] })}\n`);
  const original = JSON.parse(history.original("metadata", "status", "--json"));
  const copy = JSON.parse(cstWithoutGit(history.native, ["metadata", "status", "--json"]).stdout);
  const summary = (report) => report.scopes.sharedPortable.notes.records.find((item) => item.id === "prov_fraction0001");
  assert.equal(summary(original).valid, true, "the original accepts it");
  assert.equal(summary(copy).valid, false);
  assert.deepEqual(summary(copy).diagnostics, ["parked-fact"]);
  assert.equal(summary(copy).digest, summary(original).digest, "its digest is its Git record's");
  assert.equal(copy.summary.acceptedPortableRecords, original.summary.acceptedPortableRecords - 1);
  const parked = copy.diagnostics.filter((item) => item.code === "parked-fact");
  assert.equal(parked.length, 1);
  assert.equal(parked[0].severity, "warning");
  assert.equal(parked[0].subject, "prov_fraction0001");
  assert.match(parked[0].message, /reason 02, a record import cannot take: outside the canonical profile\)/);
  assert.equal(parked[0].reason, "02", "the reason is a property too");
  assert.equal(parked[0].cause, "non-canonical", "and why import could not take it");
  // A warning: validate passes, and --strict refuses it.
  assert.equal(cstWithoutGit(history.native, ["metadata", "validate"]).status, 0);
  assert.equal(cstWithoutGit(history.native, ["metadata", "validate", "--strict"]).status, 1);
  assert.equal(cstWithoutGit(history.native, ["provenance", "HEAD", "--json"]).status, 0);
  assert.deepEqual(JSON.parse(cstWithoutGit(history.native, ["provenance", "HEAD", "--json"]).stdout).entries, []);
});

test("the copy of a repository with the legacy names reports what the original reports once migrated", () => {
  const history = makeDisputes();
  toLegacyNames(history);
  const imported = cst(history.root, ["import", "source", "legacy"]);
  assert.equal(imported.status, 0, imported.stderr);
  history.original("migrate");
  const copy = { ...history, native: path.join(history.root, "legacy") };
  const translate = translator(copy);
  for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--json"]]) {
    const { expected, answered } = bothWithStatus(copy, translate, args);
    assert.deepEqual(JSON.parse(answered), asCopy(JSON.parse(expected), copy), args.join(" "));
  }
});

test("cst metadata in a native repository refuses what it does not implement", () => {
  const history = makeHistory();
  for (const subcommand of [["export", "envelope"], ["retain", "--apply"], ["dispose", "prov_x", "--keep-local"]]) {
    const refused = cst(history.native, ["metadata", ...subcommand, "--json"]);
    assert.equal(refused.status, 1, subcommand.join(" "));
    assert.equal(JSON.parse(refused.stdout).code, "unsupported-feature", subcommand.join(" "));
  }
  const withoutOptIn = cst(history.native, ["metadata", "status"], {});
  assert.equal(withoutOptIn.status, 1);
  assert.match(withoutOptIn.stderr, /CAUSET_EXPERIMENTAL=native/);
});

test("workspaces.json and migration.json are not imported", () => {
  const history = makeDisputes();
  const before = factLog(history.native);
  const runtime = path.join(history.repo, ".git", "causet");
  fs.writeFileSync(path.join(runtime, "workspaces.json"), `${JSON.stringify({ schema: "causet.workspaces/v1", workspaces: [{ id: "ws_1", name: "one", path: history.repo }] })}\n`);
  const original = JSON.parse(history.original("metadata", "status", "--json"));
  assert.equal(original.scopes.sharedLocal.workspaceRegistry.count, 1);
  // The marker `cst migrate` leaves: a native repository has no migration window.
  fs.writeFileSync(path.join(runtime, "migration.json"), `${JSON.stringify({ schema: "causet.migration/v1", migratedAt: "2026-01-01T00:00:00.000Z" })}\n`);
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(factLog(history.native), before);
  const copy = JSON.parse(cstWithoutGit(history.native, ["metadata", "status", "--json"]).stdout);
  assert.deepEqual(copy.scopes.sharedLocal.workspaceRegistry, { present: false, schema: null, count: 0, workspaces: [] });
});

test("a dispute settled on the original after an import is settled on the copy by the next import", () => {
  const history = makeDisputes();
  const before = JSON.parse(cstWithoutGit(history.native, ["metadata", "status", "--json"]).stdout);
  assert.equal(before.scopes.sharedLocal.quarantine.refCount, 1);
  history.original("metadata", "dispose", history.ids[1], "--replace-local", "--reason", "the peer was right");
  const again = cst(history.root, ["import", "source", "native"]);
  assert.equal(again.status, 0, again.stderr);
  const translate = translator(history);
  for (const args of [["metadata", "status", "--json"], ["metadata", "validate", "--strict", "--json"]]) {
    const { expected, answered } = bothWithStatus(history, translate, args);
    const report = JSON.parse(answered);
    assert.deepEqual(report, asCopy(JSON.parse(expected), history), args.join(" "));
    assert.equal(report.scopes.sharedLocal.quarantine.refCount, 0);
    assert.equal(report.scopes.sharedLocal.dispositions.count, 2);
  }
  // An import that finds nothing new writes no local entry.
  const entries = factLog(history.native).entries;
  const third = cst(history.root, ["import", "source", "native"]);
  assert.equal(third.status, 0, third.stderr);
  assert.deepEqual(factLog(history.native).entries, entries);
});
