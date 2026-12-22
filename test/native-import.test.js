/**
 * Deterministic and incremental import (#305, ADR-0045 decision 3, storage.md
 * §3.2 and §4.2): a fresh import of the same history writes a byte-identical
 * store, whatever Git repository holds it, and an import into a native
 * repository adds one container of what it does not hold, after which it
 * holds what a full import of the final history holds, its own earlier
 * objects and alias rows kept, with the same ref snapshot. The same holds for
 * what N2 derives from cst's records (#422, ADR-0047 decisions 4 and 17):
 * native commits and tags, facts and the fact log, but for the local chain's
 * entry, whose parents are the store's own, as its operation's are.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { testEnv } from "../test-support/git-environment.js";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";
import {
  SCOPES, TYPES, addContainer, aliases, changeFrame, containers, currentFacts, decodeFactLogEntry, heldBodies, names, nativeCommits, nativeId, nativeTags, readContainer,
  storeFiles as files, storeObjects as objects,
} from "../test-support/native-store.js";
import { localFacts, localHeads, sameAsFull, sameStores, storeState } from "../test-support/import-checks.js";

const created = [];

after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function scratch() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-native-import-")));
  created.push(parent);
  return parent;
}

const OPT_IN = { CAUSET_EXPERIMENTAL: "native" };

function cst(cwd, args, env = {}) {
  return spawnSync(cstCommand, [...cstPrefix(), ...args], {
    cwd, env: testEnv({ ...OPT_IN, ...env }), encoding: "buffer", maxBuffer: 64 * 1024 * 1024,
  });
}

function imports(cwd, source, destination, env = {}) {
  const result = cst(cwd, ["import", source, destination], env);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout.toString();
}

const IDENTITY = {
  GIT_AUTHOR_NAME: "A U Thor", GIT_AUTHOR_EMAIL: "author@example.com", GIT_AUTHOR_DATE: "1112911993 -0700",
  GIT_COMMITTER_NAME: "C O Mitter", GIT_COMMITTER_EMAIL: "committer@example.com", GIT_COMMITTER_DATE: "1112911993 -0700",
};

function gitIn(repo, env = {}) {
  return (args, input) => execFileSync("git", args, {
    cwd: repo, env: testEnv({ ...IDENTITY, ...env }), input, maxBuffer: 64 * 1024 * 1024,
  });
}

/** Deterministic bytes the chunker cuts into several chunks. */
function varied(length, label) {
  const parts = [];
  for (let k = 0; parts.length * 32 < length; k++) {
    parts.push(createHash("sha256").update(`${label} ${k}`).digest());
  }
  return Buffer.concat(parts).subarray(0, length);
}

/** A Git repository written with plumbing, and a way to add commits to it. */
function makeRepository(root, format = "sha1") {
  const repo = path.join(root, "source");
  fs.mkdirSync(repo);
  const git = gitIn(repo);
  git(["init", "-q", "-b", "main", `--object-format=${format}`]);
  const blob = (bytes) => git(["hash-object", "-w", "--stdin"], bytes).toString().trim();
  let indexes = 0;
  /** A commit of these files, each `[name, bytes]` or `[name, bytes, mode]`. */
  const commit = (files, message, ...parents) => {
    const indexed = gitIn(repo, { GIT_INDEX_FILE: path.join(root, `index-${indexes++}`) });
    indexed(["update-index", "--add", "-z", "--index-info"],
      Buffer.from(files.map(([name, bytes, mode = "100644"]) => `${mode} ${blob(bytes)}\t${name}\0`).join("")));
    const tree = indexed(["write-tree"]).toString().trim();
    return git(["commit-tree", tree, "-m", message, ...parents.flatMap((parent) => ["-p", parent])]).toString().trim();
  };
  return { repo, git, commit, blob };
}

/**
 * A history with what import's walk orders: a file the chunker cuts and a
 * second version sharing its chunks, a merge, an annotated tag, tags of a
 * tree and a blob, a symbolic ref, and a branch the others do not reach.
 */
function makeHistory(format = "sha1") {
  const root = scratch();
  const source = makeRepository(root, format);
  const { git, commit } = source;
  const big = varied(150_000, "big");
  const one = commit([["a.txt", "a1\n"], ["big.bin", big], ["dir/x", "x\n"], ["run", "#!/bin/sh\n", "100755"]], "one");
  const edited = Buffer.concat([big.subarray(0, 70_000), Buffer.from("an insertion"), big.subarray(70_000)]);
  const two = commit([["a.txt", "a2\n"], ["big.bin", edited], ["dir/x", "x\n"]], "two", one);
  const side = commit([["a.txt", "side\n"], ["b.txt", "b\n"]], "side", one);
  const merged = commit([["a.txt", "merged\n"], ["b.txt", "b\n"], ["big.bin", edited]], "merge", two, side);
  const lone = commit([["lone", "only here\n"]], "lone");
  git(["update-ref", "refs/heads/main", merged]);
  git(["update-ref", "refs/heads/side", side]);
  git(["update-ref", "refs/heads/lone", lone]);
  git(["tag", "-a", "-m", "the first", "v1", one]);
  git(["tag", "tree-tag", `${two}^{tree}`]);
  git(["tag", "-a", "-m", "a blob", "blob-tag", `${one}:a.txt`]);
  git(["symbolic-ref", "refs/heads/current", "refs/heads/main"]);
  return { root, ...source, one, two, side, merged, lone };
}

const sorted = (items) => [...items].sort();

for (const format of ["sha1", "sha256"]) {
  test(`two fresh imports of one history write byte-identical stores, from the repository or a mirror of it (${format})`, () => {
    const { root } = makeHistory(format);
    // A mirror holds the same objects and refs in other files: packed, with
    // packed refs. A clone copies a symbolic ref other than HEAD as the ref
    // it names, so it is made symbolic again.
    execFileSync("git", ["clone", "-q", "--mirror", "source", "mirror"], { cwd: root, env: testEnv() });
    const mirror = gitIn(path.join(root, "mirror"));
    mirror(["symbolic-ref", "refs/heads/current", "refs/heads/main"]);
    mirror(["gc", "-q", "--aggressive"]);
    imports(root, "source", "first");
    imports(root, "source", "second");
    imports(root, "mirror", "third");
    const first = files(path.join(root, "first"));
    // The one operation head is the import's operation, the same each time
    // (operations.md §4.2).
    const [operation] = heldBodies(path.join(root, "first"), TYPES.operation).keys();
    assert.deepEqual([...first.keys()].filter((name) => !name.startsWith("objects/")),
      ["aliases/" + format, "format", `op-heads/${operation}`, "snapshot"]);
    for (const other of ["second", "third"]) {
      const written = files(path.join(root, other));
      assert.deepEqual([...written.keys()], [...first.keys()], other);
      for (const [name, bytes] of first) {
        assert.ok(written.get(name).equals(bytes), `${other}: ${name} differs`);
      }
    }
  });
}

test("an import without native history writes no native commit, tag or operation, and every other object, the alias file and the snapshot as a full import does", () => {
  // What N1's storage gate measures on a real repository (ADR-0044 item 2,
  // #437): the store N1's objects alone take.
  const { root } = makeHistory();
  imports(root, "source", "with");
  imports(root, "source", "without", { CAUSET_TEST_IMPORT_WITHOUT_HISTORY: "1" });
  const [withHistory, without] = ["with", "without"].map((name) => path.join(root, name));
  const history = new Map([...nativeCommits(withHistory), ...nativeTags(withHistory), ...heldBodies(withHistory, TYPES.operation)]);
  assert.equal(heldBodies(withHistory, TYPES.operation).size, 1, "the full import has its operation");
  assert.equal(heldBodies(without, TYPES.operation).size, 0);
  assert.ok(nativeCommits(withHistory).size > 0, "the full import has native commits");
  assert.ok(nativeTags(withHistory).size > 0, "the full import has native tags");
  assert.equal(nativeCommits(without).size, 0);
  assert.equal(nativeTags(without).size, 0);
  assert.deepEqual(sorted(objects(without)), sorted([...objects(withHistory)].filter((id) => !history.has(id))));
  const [full, kept] = [files(withHistory), files(without)];
  for (const name of [...full.keys()].filter((file) => !file.startsWith("objects/") && !file.startsWith("op-heads/"))) {
    assert.ok(kept.get(name)?.equals(full.get(name)), `${name} differs`);
  }
  assert.equal([...kept.keys()].some((file) => file.startsWith("op-heads/")), false);
  const checked = cst(without, ["fsck"]);
  assert.equal(checked.status, 0, checked.stderr.toString());
});

test("a path's versions are stored together, oldest first, the paths in the order the walk reaches them", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  let parent;
  const versions = { "a.txt": [], "b.txt": [] };
  for (let n = 1; n <= 3; n++) {
    const files = [["a.txt", `a version ${n}\n`], ["b.txt", `b version ${n}\n`]];
    versions["a.txt"].push(files[0][1]);
    versions["b.txt"].push(files[1][1]);
    parent = commit(files, `commit ${n}`, ...(parent ? [parent] : []));
  }
  git(["update-ref", "refs/heads/main", parent]);
  imports(root, "source", "native");
  const [file] = containers(path.join(root, "native"));
  const at = new Map(readContainer(file).objects
    .filter((object) => object.type === TYPES.content)
    .map((object) => [object.name.toString("hex"), object.frame * 2 ** 32 + object.offset]));
  const order = [...versions["a.txt"], ...versions["b.txt"]]
    .map((bytes) => at.get(nativeId(TYPES.content, Buffer.from(bytes)).toString("hex")));
  assert.ok(order.every((position) => position !== undefined), "every version is stored");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("a container's trees are grouped by path, oldest first, then come its commits, each with its native commit, and tags, each with its native tag, then its snapshot", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const commits = [];
  for (let n = 1; n <= 3; n++) {
    const files = [["dir/sub/f", `f ${n}\n`], ["dir/g", `g ${n}\n`], ["top", `top ${n}\n`]];
    commits.push(commit(files, `commit ${n}`, ...commits.slice(-1)));
  }
  git(["update-ref", "refs/heads/main", commits[2]]);
  git(["tag", "-a", "-m", "the first", "v1", commits[0]]);
  imports(root, "source", "native");
  const native = path.join(root, "native");
  assert.deepEqual(fs.readdirSync(path.join(native, ".cst")).sort(), ["aliases", "format", "objects", "op-heads", "snapshot"]);

  const [file] = containers(native);
  const stored = readContainer(file).objects
    .filter((object) => object.type !== TYPES.content)
    .sort((a, b) => a.frame - b.frame || a.offset - b.offset);
  const order = stored.map((object) => object.name.toString("hex"));
  const rows = aliases(native, "sha1");
  const nativeOf = (revision) => rows.get(git(["rev-parse", revision]).toString().trim());
  // Each commit's native commit, which goes straight after it (storage.md
  // §3.2), names it as its preserved commit (commits.md §3.1).
  const decoded = nativeCommits(native);
  const derived = commits.map((id) => {
    const preserved = nativeOf(id);
    const after = stored[order.indexOf(preserved) + 1];
    assert.equal(after.type, TYPES.nativeCommit, `what follows the commit ${id}`);
    assert.equal(decoded.get(after.name.toString("hex")).preserved, preserved, `the native commit after ${id} names it`);
    return after.name.toString("hex");
  });
  // A tag's native tag goes straight after it too, and names the native
  // commit it tags (commits.md §4.2).
  const tagged = stored[order.indexOf(nativeOf("v1")) + 1];
  assert.equal(tagged.type, TYPES.nativeTag, "what follows the tag v1");
  const tag = nativeTags(native).get(tagged.name.toString("hex"));
  assert.equal(tag.preserved, nativeOf("v1"));
  assert.equal(tag.target, derived[0]);
  assert.equal(tag.name.toString(), "v1");
  // The walk leaves each commit's `dir/sub` first, then `dir`, then its root.
  // The import's operation, the last metadata it writes, precedes the
  // snapshot (operations.md §4.2).
  const trees = (at) => commits.map((id) => nativeOf(`${id}:${at}`));
  assert.deepEqual(order, [
    ...trees("dir/sub"), ...trees("dir"), ...trees(""),
    ...commits.flatMap((id, at) => [nativeOf(id), derived[at]]), nativeOf("v1"), tagged.name.toString("hex"),
    ...fs.readdirSync(path.join(native, ".cst", "op-heads")),
    fs.readFileSync(path.join(native, ".cst", "snapshot"), "utf8").trim(),
  ]);
});

test("an import into a native repository adds what is new, and then holds what a full import of the final history holds", () => {
  const history = makeHistory();
  const { root, git, commit, merged, one, lone } = history;
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = { files: files(native), objects: objects(native), aliases: aliases(native, "sha1") };

  // New commits on main, side moved off its history, lone deleted and its
  // commit pruned from the source, a new tag and a new branch.
  const three = commit([["a.txt", "a3\n"], ["b.txt", "b\n"], ["big.bin", varied(150_000, "three")]], "three", merged);
  git(["update-ref", "refs/heads/main", three]);
  const rewritten = commit([["a.txt", "rewritten\n"]], "rewritten", one);
  git(["update-ref", "refs/heads/side", rewritten]);
  git(["update-ref", "-d", "refs/heads/lone"]);
  git(["reflog", "expire", "--expire=now", "--all"]);
  git(["gc", "-q", "--prune=now"]);
  assert.throws(() => git(["cat-file", "-e", lone], undefined), "the deleted branch's commit is gone from the source");
  git(["tag", "-a", "-m", "the third", "v3", three]);
  git(["branch", "fresh", merged]);

  const stdout = imports(root, "source", "native");
  assert.match(stdout, /^Imported source into native, adding \d+ blobs?, \d+ trees?, 2 commits, 1 tag to what it held, from a sha1 repository\.$/m);
  imports(root, "source", "full");
  const full = path.join(root, "full");

  // The same ref snapshot, and so the same refs.
  assert.ok(fs.readFileSync(path.join(native, ".cst", "snapshot")).equals(fs.readFileSync(path.join(full, ".cst", "snapshot"))));
  const refs = (store) => cst(store, ["for-each-ref", "--format=%(objectname) %(refname) %(symref)"]).stdout.toString();
  assert.equal(refs(native), refs(full));
  assert.match(refs(native), /refs\/heads\/fresh/);
  assert.doesNotMatch(refs(native), /refs\/heads\/lone/);

  // Every object and alias row of the full import, and the store's own, but
  // the operations: the incremental import's follows the first import's, and
  // leaves the view the full import's leaves (operations.md §4.2).
  const operationsOf = (store) => new Set(heldBodies(store, TYPES.operation).keys());
  const others = (store) => new Set([...objects(store)].filter((id) => !operationsOf(store).has(id)));
  const after = { objects: others(native), aliases: aliases(native, "sha1") };
  assert.deepEqual(sorted(after.objects), sorted(new Set([...[...before.objects].filter((id) => !operationsOf(native).has(id)), ...others(full)])));
  assert.equal(operationsOf(native).size, 2);
  const shown = (store) => JSON.parse(cst(store, ["op", "show", "--json"]).stdout.toString());
  assert.deepEqual(shown(native).view, shown(full).view);
  assert.deepEqual(shown(native).parents, [...before.objects].filter((id) => operationsOf(native).has(id)));
  const fullRows = aliases(full, "sha1");
  assert.deepEqual(sorted(after.aliases), sorted(new Map([...before.aliases, ...fullRows])));
  for (const [git, id] of fullRows) assert.equal(after.aliases.get(git), id, git);

  // The earlier container is as it was; the one added holds nothing the
  // store held before.
  const [kept] = [...before.files.keys()].filter((name) => name.startsWith("objects/"));
  assert.ok(fs.readFileSync(path.join(native, ".cst", kept)).equals(before.files.get(kept)));
  const added = containers(native).filter((file) => !file.endsWith(path.basename(kept)));
  assert.equal(added.length, 1);
  for (const object of readContainer(added[0]).objects) {
    assert.equal(before.objects.has(object.name.toString("hex")), false, object.name.toString("hex"));
  }
  assert.deepEqual(fs.readdirSync(path.join(native, ".cst")).sort(), ["aliases", "format", "objects", "op-heads", "snapshot"]);

  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }
});

test("an import that finds nothing new adds no container, and one that finds only new refs adds just their snapshot and its operation", () => {
  const { root, git, two } = makeHistory();
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = files(native);
  const again = imports(root, "source", "native");
  assert.match(again, /, adding 0 blobs, 0 trees, 0 commits, 0 tags to what it held,/);
  const unchanged = files(native);
  assert.deepEqual([...unchanged.keys()], [...before.keys()]);
  for (const [name, bytes] of before) assert.ok(unchanged.get(name).equals(bytes), name);

  git(["branch", "another", two]);
  imports(root, "source", "native");
  const added = containers(native).filter((file) => !before.has(`objects/${path.basename(file)}`));
  assert.equal(added.length, 1);
  // The operation is held metadata, written before the snapshot (storage.md
  // §3.2), and its head replaces the first import's.
  assert.deepEqual(readContainer(added[0]).objects.map((object) => object.type), [TYPES.operation, TYPES.snapshot]);
  const [operation] = readContainer(added[0]).objects.filter((object) => object.type === TYPES.operation);
  assert.deepEqual(fs.readdirSync(path.join(native, ".cst", "op-heads")), [operation.name.toString("hex")]);
  const head = cst(native, ["rev-parse", "another"]).stdout.toString().trim();
  assert.equal(head, names(native, "sha1").get(two));
});

/** Runs a command in `cwd` as the Git-backed original's user does, without the native opt-in. */
function originalIn(cwd) {
  return (command, args, input) => {
    const result = spawnSync(command, args, { cwd, env: testEnv({}), encoding: "utf8", input });
    assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout.trim();
  };
}

/**
 * A Git-backed repository whose records the Git-backed cst wrote, with what
 * N2 imports from them (ADR-0047 decisions 4 and 8, facts.md §5): commits
 * with declared actors, a compact landing, a declaration made after its
 * commit, a removed note, an annotated tag, a commit only a record reaches,
 * and, from a peer whose copies of two records differ, two disputed copies,
 * one settled by a disposition. `later` then adds what a second import
 * finds: new commits and records, a declaration on a commit imported
 * already, a branch naming the commit only a record reached, a new tag, and
 * the open dispute settled by replacing the local copy.
 */
function makeRecords(format = "sha1") {
  const root = scratch();
  const [peer, repo] = ["peer", "source"].map((name) => path.join(root, name));
  fs.mkdirSync(peer);
  const [inPeer, inRepo] = [peer, repo].map(originalIn);
  inPeer("git", ["init", "-q", "-b", "main", `--object-format=${format}`]);
  const git = (...args) => inRepo("git", args);
  const original = (...args) => inRepo(cstCommand, [...cstPrefix(), ...args]);
  const configure = (run) => {
    run("git", ["config", "user.name", "C O Mitter"]);
    run("git", ["config", "user.email", "committer@example.com"]);
  };
  const work = (directory, run, name, ...declared) => {
    fs.writeFileSync(path.join(directory, name), `${name} ${format}\n`);
    run("git", ["add", "-A"]);
    run(cstCommand, [...cstPrefix(), "commit", "-m", `add ${name}`, ...declared]);
  };
  configure(inPeer);
  inPeer(cstCommand, [...cstPrefix(), "init"]);
  for (const name of ["a", "b"]) work(peer, inPeer, name, "--authored-by", "A U Thor <author@example.com>");
  originalIn(root)("git", ["clone", "--no-local", "--quiet", peer, repo]);
  configure(inRepo);
  git("fetch", "-q", "origin", "refs/notes/causet:refs/notes/causet");
  original("init");

  // The peer's copies of both records now say something else.
  const disputed = [];
  for (const commit of [inPeer("git", ["rev-parse", "HEAD~1"]), inPeer("git", ["rev-parse", "HEAD"])]) {
    const container = JSON.parse(inPeer("git", ["notes", "--ref=causet", "show", commit]));
    container.records = container.records.map((record) => ({ ...record, createdAt: "2001-01-01T00:00:00.000Z" }));
    disputed.push(container.records[0].id);
    inPeer("git", ["notes", "--ref=causet", "add", "-f", "-F", "-", commit], `${JSON.stringify(container, null, 2)}\n`);
  }
  const envelope = path.join(root, "envelope");
  inPeer(cstCommand, [...cstPrefix(), "metadata", "export", envelope]);
  original("metadata", "import", envelope, "--apply", "--park-conflicts");
  original("metadata", "dispose", disputed[0], "--keep-local", "--reason", "the peer altered our record");

  git("switch", "-q", "-c", "feature");
  work(repo, inRepo, "c", "--generated-by", "claude-opus-5-5");
  git("switch", "-q", "main");
  work(repo, inRepo, "d");
  original("merge", "feature", "--compact", "-m", "land feature");
  original("provenance", "declare", "HEAD~1", "--reviewed-by", "R E Viewer <reviewer@example.com>");
  git("tag", "-a", "-m", "the first", "v1", "HEAD");
  // A commit a record names and no ref reaches (facts.md §5.5).
  git("switch", "-q", "-c", "gone");
  work(repo, inRepo, "e", "--authored-by", "A U Thor <author@example.com>");
  const gone = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("branch", "-D", "gone");
  // A notes commit that drops a note: its entry retires the record's fact.
  git("notes", "--ref=causet", "remove", git("rev-list", "--max-parents=0", "HEAD"));
  // A commit with no record, for a declaration after the first import.
  fs.writeFileSync(path.join(repo, "plain"), "plain\n");
  git("add", "-A");
  git("commit", "-q", "-m", "plain");
  const plain = git("rev-parse", "HEAD");

  const later = () => {
    work(repo, inRepo, "f", "--generated-by", "claude-opus-5-5");
    original("provenance", "declare", plain, "--authored-by", "A U Thor <author@example.com>");
    git("branch", "back", gone);
    git("tag", "-a", "-m", "the second", "v2", "HEAD");
    original("metadata", "dispose", disputed[1], "--replace-local", "--reason", "the peer was right");
  };
  return { root, git, gone, plain, later };
}

for (const format of ["sha1", "sha256"]) {
  test(`two fresh imports of a history with records write byte-identical native commits, tags, facts and fact logs (${format})`, () => {
    const { root } = makeRecords(format);
    imports(root, "source", "first");
    imports(root, "source", "second");
    const first = path.join(root, "first");
    // What N2 derives is all there: both chains, and a native tag.
    const scopes = [...heldBodies(first, TYPES.factLogEntry).values()].map((body) => decodeFactLogEntry(body).scope);
    assert.equal(scopes.filter((scope) => scope === SCOPES.local).length, 1, "the local chain has its one entry");
    assert.equal(Number(gitIn(path.join(root, "source"))(["rev-list", "--count", "refs/notes/causet"]).toString()),
      scopes.filter((scope) => scope === SCOPES.shared).length, "the shared chain has an entry for each notes commit");
    assert.ok(heldBodies(first, TYPES.fact).size > 0, "the store holds facts");
    assert.ok(nativeTags(first).size > 0, "the store holds a native tag");
    sameStores(first, path.join(root, "second"), "two fresh imports");
  });

  test(`an import after new commits and new records holds what a full import holds, and the facts current in its local chain are the full import's (${format})`, () => {
    const { root, git, later } = makeRecords(format);
    imports(root, "source", "native");
    const native = path.join(root, "native");
    const before = storeState(native, format);
    const kinds = (store) => sorted([...localFacts(store)].map((id) => {
      const body = heldBodies(store, TYPES.fact).get(id);
      return body.includes(Buffer.from("causet.disposition/v1")) ? "disposition" : "parked";
    }));
    // The open dispute's parked copy and the settled one's disposition
    // (facts.md §5.3); settling the open one retires its copy.
    assert.deepEqual(kinds(native), ["disposition", "parked"]);
    later();
    imports(root, "source", "native");
    imports(root, "source", "full");
    const full = path.join(root, "full");
    sameAsFull({ before, incremental: native, full, format });
    assert.deepEqual(kinds(native), ["disposition", "disposition"]);
    // The head the checks read the local chain from is the one each view
    // names (facts.md §5.3).
    for (const store of [native, full]) {
      const shown = cst(store, ["op", "show", "--json"]);
      assert.equal(shown.status, 0, shown.stderr.toString());
      assert.deepEqual(JSON.parse(shown.stdout.toString()).view.local, localHeads(store), store);
    }
    // A store holding facts verifies, and rebuilds every Git object.
    for (const check of [["fsck"], ["import", "--verify"]]) {
      const result = cst(native, check);
      assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
    }
    // The checks catch a local chain whose current facts differ, though
    // every fact is held in both: here an entry that retires one.
    const [head] = localHeads(native);
    const [retired] = localFacts(native);
    const id = (hex) => Buffer.concat([Buffer.from([0x01]), Buffer.from(hex, "hex")]);
    addContainer(native, [{
      type: TYPES.factLogEntry,
      body: Buffer.concat([Buffer.from([SCOPES.local, 1]), id(head), Buffer.from([0, 1]), id(retired), Buffer.from([0, 0])]),
    }]);
    assert.throws(() => sameAsFull({ before, incremental: native, full, format }),
      /the facts current in the incremental import's local chain are not the full import's/);

    // An import that changes no local fact writes no local entry, and its
    // view keeps the local head it found.
    const settled = localHeads(full);
    git("commit", "-q", "--allow-empty", "-m", "nothing local");
    imports(root, "source", "full");
    assert.deepEqual(localHeads(full), settled);
    const shown = cst(full, ["op", "show", "--json"]);
    assert.equal(shown.status, 0, shown.stderr.toString());
    assert.deepEqual(JSON.parse(shown.stdout.toString()).view.local, settled);
  });
}

for (const format of ["sha1", "sha256"]) {
  test(`a declaration on the original after a first import changes no native commit's ID on the next, and a commit only a record reached keeps its ID once a branch names it (${format})`, () => {
    // ADR-0047 decision 4: a native commit derives from its Git object alone.
    const { root, gone, plain, later } = makeRecords(format);
    imports(root, "source", "native");
    const native = path.join(root, "native");
    const commitsOf = (store) => new Map([...nativeCommits(store)].map(([id, commit]) => [commit.preserved, id]));
    const before = commitsOf(native);
    const gitNames = names(native, format);
    assert.ok(before.has(aliases(native, format).get(gone)), "the first import gave the commit only a record reached a native commit");
    const provenanceOf = (revision) => {
      const shown = cst(native, ["provenance", revision, "--json"]);
      assert.equal(shown.status, 0, shown.stderr.toString());
      return JSON.parse(shown.stdout.toString()).entries;
    };
    assert.equal(provenanceOf(gitNames.get(plain)).length, 0);

    later();
    imports(root, "source", "native");
    imports(root, "source", "full");
    assert.equal(provenanceOf(gitNames.get(plain)).length, 1, "the next import took the declaration");
    const [after, full] = [commitsOf(native), commitsOf(path.join(root, "full"))];
    for (const [preserved, id] of before) {
      assert.equal(after.get(preserved), id, `the native commit of ${preserved} after the next import`);
      assert.equal(full.get(preserved), id, `the native commit of ${preserved} in a full import`);
    }
    assert.equal(names(path.join(root, "full"), format).get(gone), gitNames.get(gone),
      "a full import that reaches it by a name gives the same native commit");
  });

  test(`each notes commit's entry gives the notes Git combines at that commit alone, a record only an unreadable one holds names no root, and both import checks hold (${format})`, () => {
    const root = scratch();
    const { git, commit, blob } = makeRepository(root, format);
    const main = commit([["a.txt", "a\n"]], "one");
    // A commit only a ref that is no name keeps, so only a record could
    // make it a root (commits.md §5.1).
    const kept = commit([["b.txt", "b\n"]], "kept");
    git(["update-ref", "refs/heads/main", main]);
    git(["update-ref", "refs/keep/one", kept]);
    const holding = (id, carriedFrom) => `${JSON.stringify({
      schema: "causet.note/v1",
      records: [{
        schema: "causet.provenance/v1", type: "provenance", id, commit: main, changeId: null, actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }],
        origin: carriedFrom.length > 0 ? "carried" : "declared", carriedFrom, createdAt: "2005-04-07T22:13:13.000Z",
      }],
    })}\n`;
    const [carried, alone] = [holding("prov_carried", [kept]), holding("prov_alone", [])];
    const tree = (rows) => git(["mktree"], rows.map((row) => `${row}\n`).join("")).toString().trim();
    const note = (tree, ...parents) => git(["commit-tree", tree, "-m", "notes", ...parents.flatMap((parent) => ["-p", parent])]).toString().trim();
    const flat = (text) => `100644 blob ${blob(text)}\t${main}`;
    const fanned = tree([`100644 blob ${blob(carried)}\t${main.slice(2)}`]);
    // The first commit holds two containers under two spellings; the second
    // keeps one of them, which was read at the first only in what Git made
    // of both.
    const first = note(tree([flat(alone), `040000 tree ${fanned}\t${main.slice(0, 2)}`]));
    git(["update-ref", "refs/notes/causet", first]);
    const combined = git(["notes", "--ref=causet", "show", main]).toString();
    assert.equal(combined, `${carried}\n${alone}`, "Git joins the two notes");
    imports(root, "source", "native");
    const native = path.join(root, "native");
    const facts = (store) => new Map([...heldBodies(store, TYPES.fact)].map(([id, body]) => [id, body.toString("latin1")]));
    assert.deepEqual([...facts(native).values()].map((body) => body.slice(4 + main.length)), [combined]);
    const preserved = aliases(native, format).get(kept);
    assert.ok(preserved, "the store holds the kept commit");
    assert.ok(![...nativeCommits(native).values()].some((each) => each.preserved === preserved), "no record import can take names the kept commit");

    const before = storeState(native, format);
    git(["update-ref", "refs/notes/causet", note(tree([flat(alone)]), first)]);
    imports(root, "source", "native");
    imports(root, "source", "full");
    imports(root, "source", "again");
    const full = path.join(root, "full");
    const entries = [...heldBodies(full, TYPES.factLogEntry).values()].map(decodeFactLogEntry).sort((a, b) => a.parents.length - b.parents.length);
    assert.equal(entries.length, 2);
    const texts = facts(full);
    assert.deepEqual(entries[0].adds.map((id) => texts.get(id).slice(4 + main.length)), [combined]);
    assert.deepEqual(entries[1].retires, entries[0].adds);
    assert.equal(entries[1].adds.length, 1);
    assert.match(texts.get(entries[1].adds[0]), /"id":"prov_alone"/);
    sameStores(full, path.join(root, "again"), "two fresh imports");
    sameAsFull({ before, incremental: native, full, format });
  });
}

for (const format of ["sha1", "sha256"]) {
  test(`an empty note container is a fact its notes commit's entry adds and a later one retires, and both import checks hold (${format})`, () => {
    const root = scratch();
    const { git, commit, blob } = makeRepository(root, format);
    const main = commit([["a.txt", "a\n"]], "one");
    git(["update-ref", "refs/heads/main", main]);
    const missing = "ab".repeat(main.length / 2);
    const empty = '{"schema":"causet.note/v1","records":[]}\n';
    const filled = `${JSON.stringify({
      schema: "causet.note/v1",
      records: [{
        schema: "causet.provenance/v1", type: "provenance", id: "prov_filled", commit: main, changeId: null,
        actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }], origin: "declared", carriedFrom: [], createdAt: "2005-04-07T22:13:13.000Z",
      }],
    })}\n`;
    const note = (held, ...parents) => {
      const tree = git(["mktree"], held.map(([at, text]) => `100644 blob ${blob(text)}\t${at}\n`).join("")).toString().trim();
      const made = git(["commit-tree", tree, "-m", "notes", ...parents.flatMap((parent) => ["-p", parent])]).toString().trim();
      git(["update-ref", "refs/notes/causet", made]);
      return made;
    };
    const first = note([[main, empty], [missing, empty]]);
    imports(root, "source", "native");
    const native = path.join(root, "native");
    const before = storeState(native, format);
    const second = note([[main, filled]], first);
    note([[main, empty]], second);
    imports(root, "source", "native");
    imports(root, "source", "full");
    imports(root, "source", "again");
    const full = path.join(root, "full");

    // The body of each empty container's fact (facts.md §3.1): state 01,
    // reason 05, its place, no logical ID, and the note's bytes.
    const texts = new Map([...heldBodies(full, TYPES.fact)].map(([id, body]) => [id, body.toString("latin1")]));
    const at = (place) => `\x01\x05${String.fromCharCode(place.length)}${place}\x00${empty}`;
    const facts = (ids) => ids.map((id) => texts.get(id)).sort();
    const entries = [...heldBodies(full, TYPES.factLogEntry)].map(([id, body]) => ({ id, ...decodeFactLogEntry(body) }));
    const one = entries.find((entry) => entry.parents.length === 0);
    const two = entries.find((entry) => entry.parents.includes(one.id));
    const three = entries.find((entry) => entry.parents.includes(two.id));
    assert.deepEqual(facts(one.adds), [at(main), at(missing)].sort());
    assert.deepEqual(two.retires, one.adds);
    assert.equal(two.adds.length, 1);
    assert.match(texts.get(two.adds[0]), /"id":"prov_filled"/);
    assert.deepEqual(facts(three.adds), [at(main)]);
    assert.deepEqual(three.retires, two.adds);
    sameStores(full, path.join(root, "again"), "two fresh imports");
    sameAsFull({ before, incremental: native, full, format });
  });
}

test("an import into a native repository is refused while another is adding to it, or for a history of another algorithm, and changes nothing", () => {
  const { root } = makeHistory();
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = files(native);
  const unchanged = () => {
    const now = files(native);
    assert.deepEqual([...now.keys()], [...before.keys()]);
    for (const [name, bytes] of before) assert.ok(now.get(name).equals(bytes), name);
  };

  const lock = path.join(native, ".cst", "import.lock");
  fs.writeFileSync(lock, "");
  const locked = cst(root, ["import", "source", "native"]);
  assert.equal(locked.status, 1);
  assert.match(locked.stderr.toString(), /import\.lock exists, so another import is adding to/);
  fs.rmSync(lock);
  unchanged();

  const other = makeHistory("sha256");
  const refused = cst(root, ["import", path.join(other.root, "source"), "native"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr.toString(), /holds a sha1 history, so it cannot take a sha256 one/);
  unchanged();
});

test("an import into a native repository that fails leaves it as it was", () => {
  const { root, git, commit, merged } = makeHistory();
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = files(native);
  // A new commit whose blob the source no longer holds.
  const broken = commit([["gone.txt", "about to go\n"]], "broken", merged);
  git(["update-ref", "refs/heads/main", broken]);
  const blob = git(["rev-parse", `${broken}:gone.txt`]).toString().trim();
  fs.rmSync(path.join(root, "source", ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  const failed = cst(root, ["import", "source", "native"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr.toString(), new RegExp(`names the object ${blob} but does not hold it`));
  const now = files(native);
  assert.deepEqual([...now.keys()], [...before.keys()]);
  for (const [name, bytes] of before) assert.ok(now.get(name).equals(bytes), name);
});

test("import holds the objects it reads in import.objects only while it runs, and replaces one a killed import left", () => {
  const { root, git, commit, merged } = makeHistory();
  const held = (store) => [path.join(store, ".cst", "import.objects"), path.join(store, ".cst-import", "import.objects")]
    .filter((file) => fs.existsSync(file));
  // A blob the source names but no longer holds fails the import once its
  // commits and trees are held, as reach reads the blob's type.
  const breaking = (name) => {
    const broken = commit([[name, `${name} is about to go\n`]], name, merged);
    const blob = git(["rev-parse", `${broken}:${name}`]).toString().trim();
    fs.rmSync(path.join(root, "source", ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    return broken;
  };

  // A new store: after an import that succeeds, and after one that fails
  // into an empty directory, which it leaves as it found it.
  imports(root, "source", "native");
  assert.deepEqual(held(path.join(root, "native")), []);
  git(["update-ref", "refs/heads/broken", breaking("gone.txt")]);
  fs.mkdirSync(path.join(root, "empty"));
  const failedNew = cst(root, ["import", "source", "empty"]);
  assert.equal(failedNew.status, 1);
  assert.match(failedNew.stderr.toString(), /but does not hold it/);
  assert.deepEqual(fs.readdirSync(path.join(root, "empty")), []);
  git(["update-ref", "-d", "refs/heads/broken"]);

  // An existing store: after an import that fails and one that succeeds.
  const native = path.join(root, "native");
  git(["update-ref", "refs/heads/main", breaking("lost.txt")]);
  const failed = cst(root, ["import", "source", "native"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr.toString(), /but does not hold it/);
  assert.deepEqual(held(native), []);
  git(["update-ref", "refs/heads/main", commit([["late.txt", "late\n"]], "late", merged)]);

  // One a killed import left is ignored by a reader, and replaced by the
  // next import, which removes it when it ends.
  fs.writeFileSync(path.join(native, ".cst", "import.objects"), "what a killed import held");
  const checked = cst(native, ["fsck"]);
  assert.equal(checked.status, 0, checked.stderr.toString());
  assert.match(imports(root, "source", "native"), /adding 1 blob, 1 tree, 1 commit, 0 tags to what it held/);
  assert.deepEqual(held(native), []);
  assert.deepEqual(fs.readdirSync(path.join(native, ".cst")).sort(), ["aliases", "format", "objects", "op-heads", "snapshot"]);
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }
});

test("a failure after the container is in place takes it back, and the alias file with it", () => {
  const { root, git, commit, merged } = makeHistory();
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = files(native);
  git(["update-ref", "refs/heads/main", commit([["late.txt", "late\n"]], "late", merged)]);
  // `snapshot` cannot be replaced: its temporary name is a directory. The
  // container and the alias file are in place by then.
  const blocker = path.join(native, ".cst", "snapshot.tmp");
  fs.mkdirSync(blocker);
  const failed = cst(root, ["import", "source", "native"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr.toString(), /snapshot\.tmp/);
  fs.rmdirSync(blocker);
  const now = files(native);
  assert.deepEqual([...now.keys()], [...before.keys()]);
  for (const [name, bytes] of before) assert.ok(now.get(name).equals(bytes), name);
  const verified = cst(native, ["import", "--verify"]);
  assert.equal(verified.status, 0, verified.stderr.toString());
});

test("every object Git reaches is imported and read, though its header names it in uppercase hex", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const parent = commit([["a.txt", "parent\n"]], "parent");
  const tree = git(["rev-parse", `${commit([["a.txt", "child\n"]], "tree only")}^{tree}`]).toString().trim();
  const write = (type, lines) => git(["hash-object", "-t", type, "-w", "--literally", "--stdin"],
    Buffer.from(lines.join("\n"))).toString().trim();
  const child = write("commit", [
    `tree ${tree.toUpperCase()}`, `parent ${parent.toUpperCase()}`,
    `author ${IDENTITY.GIT_AUTHOR_NAME} <${IDENTITY.GIT_AUTHOR_EMAIL}> ${IDENTITY.GIT_AUTHOR_DATE}`,
    `committer ${IDENTITY.GIT_COMMITTER_NAME} <${IDENTITY.GIT_COMMITTER_EMAIL}> ${IDENTITY.GIT_COMMITTER_DATE}`,
    "", "child", ""]);
  const tag = write("tag", [
    `object ${child.toUpperCase()}`, "type commit", "tag upper",
    `tagger ${IDENTITY.GIT_COMMITTER_NAME} <${IDENTITY.GIT_COMMITTER_EMAIL}> ${IDENTITY.GIT_COMMITTER_DATE}`,
    "", "upper", ""]);
  git(["update-ref", "refs/heads/main", child]);
  git(["update-ref", "refs/tags/upper", tag]);
  assert.equal(git(["rev-parse", "upper^{tree}"]).toString().trim(), tree, "Git follows both lines");
  assert.match(git(["rev-list", "main"]).toString(), new RegExp(parent));

  const stdout = imports(root, "source", "native");
  assert.match(stdout, /: 2 blobs, 2 trees, 2 commits, 1 tag,/);
  const native = path.join(root, "native");
  const rows = names(native, "sha1");
  for (const id of [parent, tree, child, tag]) assert.ok(rows.has(id), id);
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, result.stderr.toString());
  }
  const read = (args) => {
    const result = cst(native, args);
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout.toString();
  };
  assert.match(read(["cat-file", "-p", rows.get(child)]),
    new RegExp(`^tree ${rows.get(tree)}\nparent ${rows.get(parent)}\n`), "the header lines name native IDs");
  assert.match(read(["cat-file", "-p", rows.get(tag)]), new RegExp(`^object ${rows.get(child)}\n`));
  assert.equal(read(["rev-parse", "upper^{tree}"]).trim(), rows.get(tree));
  assert.equal(read(["rev-parse", "main^"]).trim(), rows.get(parent));
});

/** `count` versions of a file over 1 MiB, each a small edit of the one before. */
function largeVersions(count, label = "large") {
  let current = Buffer.from(varied(1_100_000, label));
  return Array.from({ length: count }, (_, n) => {
    current = Buffer.from(current);
    varied(16, `${label} edit ${n}`).copy(current, (n * 97_000) % 1_000_000);
    return current;
  });
}

/** The length of the first chunk storage.md §2.3 cuts from `data`. */
function cutFirst(data) {
  const gear = Array.from({ length: 256 }, (_, i) =>
    createHash("sha256").update(Buffer.concat([Buffer.from("cst fastcdc gear"), Buffer.from([i])])).digest().readBigUInt64BE(0));
  const [MIN, NORMAL, MAX] = [2048, 8192, 65536];
  const [MASK_S, MASK_L, WRAP] = [0x0000d90f03530000n, 0x0000d90003530000n, (1n << 64n) - 1n];
  const n = data.length;
  if (n <= MIN) return n;
  const limit = Math.min(n, MAX);
  const normal = Math.min(limit, NORMAL);
  let fp = 0n;
  for (let i = MIN; i < limit;) {
    fp = ((fp << 1n) + gear[data[i]]) & WRAP;
    i += 1;
    if ((fp & (i <= normal ? MASK_S : MASK_L)) === 0n) return i;
  }
  return limit;
}

/** Each content object's stored form and, for a delta, its depth. */
function forms(store) {
  const found = new Map();
  for (const file of containers(store)) {
    const { frames, objects } = readContainer(file);
    for (const object of objects) {
      if (object.type !== TYPES.content || object.state !== 0) continue;
      const record = frames[object.frame].bytes.subarray(object.offset, object.offset + object.length);
      found.set(object.name.toString("hex"), {
        form: object.form,
        codec: frames[object.frame].codec,
        base: object.form === 2 ? record.subarray(1, 33).toString("hex") : undefined,
      });
    }
  }
  const depth = (id) => (found.get(id).form === 2 ? 1 + depth(found.get(id).base) : 0);
  for (const [id, entry] of found) entry.depth = depth(id);
  return found;
}

test("versions of a large file are stored as deltas no more than 8 deep, read back byte for byte, and import the same every time", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const versions = largeVersions(11);
  let parent;
  const commits = versions.map((bytes, n) => (parent = commit([["big.bin", bytes], ["note", `${n}\n`]], `v${n}`, ...(parent ? [parent] : []))));
  // Renamed with an edit: the new path is in no parent, so there is no base.
  const renamed = Buffer.from(versions[10]);
  renamed[5] ^= 1;
  const moved = commit([["moved.bin", renamed]], "moved", parent);
  git(["update-ref", "refs/heads/main", moved]);
  execFileSync("git", ["clone", "-q", "--mirror", "source", "mirror"], { cwd: root, env: testEnv() });
  gitIn(path.join(root, "mirror"))(["gc", "-q", "--aggressive"]);
  imports(root, "source", "native");
  imports(root, "mirror", "again");
  const native = path.join(root, "native");
  const first = files(native);
  const second = files(path.join(root, "again"));
  assert.deepEqual([...second.keys()], [...first.keys()]);
  for (const [name, bytes] of first) assert.ok(second.get(name).equals(bytes), `${name} differs`);

  const rows = names(native, "sha1");
  const stored = forms(native);
  const blobOf = (rev) => git(["rev-parse", rev]).toString().trim();
  const depths = commits.map((id) => {
    const native = rows.get(blobOf(`${id}:big.bin`));
    return stored.get(native).depth;
  });
  // The ninth delta would be 9 deep, so that version starts a new chain.
  assert.deepEqual(depths, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 1]);
  for (const entry of stored.values()) {
    assert.ok(entry.depth <= 8);
    if (entry.form === 2) assert.equal(entry.codec, 0, "a delta is in a stored frame");
  }
  assert.equal(stored.get(rows.get(blobOf(`${moved}:moved.bin`))).form, 1, "a renamed file has no base");

  // Content IDs are those of the bytes, delta or not, and each version reads
  // back as Git holds it.
  for (const [n, id] of commits.entries()) {
    assert.equal(rows.get(blobOf(`${id}:big.bin`)), nativeId(TYPES.content, versions[n]).toString("hex"));
    const read = cst(native, ["cat-file", "-p", `${rows.get(id)}:big.bin`]);
    assert.equal(read.status, 0, read.stderr.toString());
    assert.ok(read.stdout.equals(versions[n]), `version ${n} reads back`);
  }
  const size = cst(native, ["cat-file", "-s", `${rows.get(commits[5])}:big.bin`]);
  assert.equal(size.stdout.toString().trim(), String(versions[5].length));
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }

  // An import into the repository stores the next versions against the one
  // it holds.
  const later = largeVersions(13).slice(11);
  for (const [n, bytes] of later.entries()) parent = commit([["big.bin", bytes], ["note", `later ${n}\n`]], `later ${n}`, parent);
  git(["update-ref", "refs/heads/main", parent]);
  imports(root, "source", "native");
  const added = forms(native);
  const laterDepths = later.map((bytes) => added.get(nativeId(TYPES.content, bytes).toString("hex")).depth);
  assert.deepEqual(laterDepths, [2, 3]);
  const read = cst(native, ["cat-file", "-p", "main:big.bin"]);
  assert.ok(read.stdout.equals(later[1]));
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }
});

test("an import's report accounts for its delta attempts, and asking for it changes no stored byte", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  // `a.bin` comes first in import's walk, so both its versions are stored
  // before `b.bin`'s. Its second is a small edit of its first: a delta wins.
  // `b.bin`'s second is `a.bin`'s first with one byte changed, against an
  // unlike base: the delta is about its size, and nearly every chunk is held
  // already, so it loses.
  const [shared, edited] = largeVersions(2, "accounted");
  const unlike = Buffer.from(varied(1_100_000, "accounted unlike"));
  const back = Buffer.from(shared);
  back[0] ^= 1;
  const one = commit([["a.bin", shared], ["b.bin", unlike]], "one");
  const two = commit([["a.bin", edited], ["b.bin", back]], "two", one);
  git(["update-ref", "refs/heads/main", two]);
  const report = path.join(root, "cost.json");
  const told = imports(root, "source", "native", { CAUSET_TEST_IMPORT_REPORT: report });
  fs.renameSync(path.join(root, "native"), path.join(root, "told"));
  const untold = imports(root, "source", "native");
  assert.equal(told, untold, "the report changes nothing import prints");
  sameStores(path.join(root, "told"), path.join(root, "native"), "imports with and without the report");

  const { deltas } = JSON.parse(fs.readFileSync(report, "utf8"));
  assert.deepEqual([deltas.attempts, deltas.written, deltas.lost], [2, 1, 1]);
  // Times are reported, never checked: only their kinds are.
  assert.equal(typeof deltas.seconds, "number");
  assert.equal(typeof deltas.lostSeconds, "number");
  assert.ok(deltas.lostBytes > 1_000_000, `${deltas.lostBytes} bytes lost`);
  assert.equal(deltas.byNewShare.length, 10);
  // Both versions' new chunks are a few of over a hundred: the first tenth.
  const [first, ...rest] = deltas.byNewShare;
  assert.deepEqual([first.attempts, first.lost], [2, 1]);
  for (const share of rest) assert.deepEqual([share.attempts, share.writtenBytes, share.chunkBytes], [0, 0, 0]);
  // Asked for a report, import measures the written delta's chunks too.
  assert.ok(first.writtenBytes > 0 && first.writtenBytes < 1_000, `${first.writtenBytes} bytes written`);
  assert.ok(first.chunkBytes > 100 * 33, `${first.chunkBytes} bytes as chunks`);
  assert.deepEqual([deltas.writtenBytes, deltas.chunkBytes, deltas.lostBytes], [first.writtenBytes, first.chunkBytes, first.lostBytes]);

  // An import into the repository measures its written deltas too.
  const [, , later] = largeVersions(3, "accounted");
  const three = commit([["a.bin", later], ["b.bin", back]], "three", two);
  git(["update-ref", "refs/heads/main", three]);
  fs.rmSync(report);
  imports(root, "source", "told", { CAUSET_TEST_IMPORT_REPORT: report });
  const added = JSON.parse(fs.readFileSync(report, "utf8")).deltas;
  assert.deepEqual([added.attempts, added.written], [1, 1]);
  assert.ok(added.chunkBytes > 100 * 33, `${added.chunkBytes} bytes as chunks`);
});

test("a large version whose base is stored after it, or whose chunks are held already, is stored as chunks", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const [shared, edited] = largeVersions(2, "shared");
  // `y`'s first version is the base of `x`'s third, but import's walk stores
  // `x`'s versions first, so the base is not in the store when it is needed.
  const one = commit([["x", "small\n"], ["y", shared]], "one");
  const two = commit([["x", shared], ["y", shared]], "two", one);
  const three = commit([["x", edited], ["y", shared]], "three", two);
  // Against an unlike base, a delta is about as large as the content, but
  // smaller than the content's chunk list and a frame of its new chunks...
  const unlike = Buffer.from(varied(1_100_000, "unlike"));
  const four = commit([["x", unlike], ["y", shared]], "four", three);
  // ...while nearly every chunk of this version is held already.
  const back = Buffer.from(edited);
  back[0] ^= 1;
  const five = commit([["x", back], ["y", shared]], "five", four);
  git(["update-ref", "refs/heads/main", five]);
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const stored = forms(native);
  const form = (bytes) => stored.get(nativeId(TYPES.content, bytes).toString("hex")).form;
  assert.equal(form(edited), 1);
  assert.equal(form(unlike), 2);
  assert.equal(form(back), 1);
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }
});

test("a merge's version is stored against its first parent's, and a base held only as a chunk is a base", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const [v0, v1, merged] = largeVersions(3, "merge");
  const other = Buffer.from(varied(1_100_000, "other side"));
  const one = commit([["big.bin", v0]], "one");
  const two = commit([["big.bin", v1]], "two", one);
  const side = commit([["big.bin", other]], "side", one);
  // Against `other`, `merged` is a delta as large as itself, larger than its
  // chunks, nearly all held from `v1`; against `v1` it is a small delta.
  const sideFirst = commit([["big.bin", merged]], "side first", side, two);
  const mergedAgain = Buffer.from(merged);
  mergedAgain[3] ^= 1;
  const mainFirst = commit([["big.bin", mergedAgain]], "main first", two, side);
  // `chunk` is the first chunk of `large`, so the store holds it once `large`
  // is stored, though its blob comes later in import's walk.
  const large = Buffer.from(varied(1_500_000, "holds a chunk"));
  const firstCut = cutFirst(large);
  const chunk = large.subarray(0, firstCut);
  const rewrite = Buffer.from(varied(1_200_000, "rewrite"));
  const c1 = commit([["a", large], ["p", "small\n"]], "c1");
  const c2 = commit([["a", large], ["m", chunk], ["p", chunk]], "c2", c1);
  const c3 = commit([["a", large], ["m", chunk], ["p", rewrite]], "c3", c2);
  git(["update-ref", "refs/heads/side-first", sideFirst]);
  git(["update-ref", "refs/heads/main-first", mainFirst]);
  git(["update-ref", "refs/heads/chunk", c3]);
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const stored = forms(native);
  const entry = (bytes) => stored.get(nativeId(TYPES.content, bytes).toString("hex"));
  assert.equal(entry(merged).form, 1, "against the first parent's version, the chunks are smaller");
  assert.equal(entry(mergedAgain).form, 2);
  assert.equal(entry(mergedAgain).base, nativeId(TYPES.content, v1).toString("hex"));
  assert.equal(entry(rewrite).form, 2, "its base is held as a chunk of `a`");
  assert.equal(entry(rewrite).base, nativeId(TYPES.content, chunk).toString("hex"));
  for (const check of [["fsck"], ["import", "--verify"]]) {
    const result = cst(native, check);
    assert.equal(result.status, 0, `${check.join(" ")}: ${result.stderr}`);
  }
});

test("a base is looked up by the first entry of its name, whatever that entry's mode", () => {
  const root = scratch();
  const { git, commit, blob } = makeRepository(root);
  const [first, second] = largeVersions(2, "modes");
  const [a, b] = [blob(first), blob(Buffer.concat([first, Buffer.from("x")]))];
  // A tree Git would refuse: `f` twice, the first with a mode that is not octal.
  const entry = (mode, name, id) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")]);
  const tree = git(["hash-object", "-t", "tree", "-w", "--literally", "--stdin"],
    Buffer.concat([entry("1x0644", "f", a), entry("100644", "f", b)])).toString().trim();
  const parent = git(["commit-tree", tree, "-m", "hostile"]).toString().trim();
  const child = commit([["f", second]], "child", parent);
  git(["update-ref", "refs/heads/main", child]);
  imports(root, "source", "native");
  const stored = forms(path.join(root, "native"));
  assert.equal(stored.get(nativeId(TYPES.content, second).toString("hex")).form, 1);
});

test("the import checks hold a fact current until an entry that has seen its add retires it", () => {
  // facts.md §4.1, on chains written by hand: `a` and `b` each add the fact
  // `f`, on forks of their own, and `r` retires it after `a`.
  const entry = (parents, adds = [], retires = []) => ({ parents, adds, retires });
  const entries = new Map([
    ["a", entry([], ["f"])], ["b", entry([], ["f"])], ["r", entry(["a"], [], ["f"])], ["again", entry(["r"], ["f"])],
    ["joined", entry(["r", "b"])],
  ]);
  const current = (...heads) => sorted(currentFacts(entries, heads));
  assert.deepEqual(current("a"), ["f"]);
  assert.deepEqual(current("r"), [], "a retire removes the add it has seen");
  assert.deepEqual(current("again"), ["f"], "an add after the retire is current again");
  assert.deepEqual(current("r", "b"), ["f"], "an add on a fork the retire has not seen survives the join");
  assert.deepEqual(current("joined"), ["f"], "and so it does through an entry joining both");
});

test("the import checks compare each delta both imports store, and name the version whose base or bytes differ", () => {
  const root = scratch();
  const { git, commit } = makeRepository(root);
  const versions = largeVersions(6, "shared deltas");
  let parent;
  for (const [n, bytes] of versions.slice(0, 3).entries()) parent = commit([["big.bin", bytes]], `v${n}`, ...(parent ? [parent] : []));
  git(["update-ref", "refs/heads/main", parent]);
  imports(root, "source", "native");
  const native = path.join(root, "native");
  const before = storeState(native, "sha1");
  for (const [n, bytes] of versions.slice(3).entries()) parent = commit([["big.bin", bytes]], `v${n + 3}`, parent);
  git(["update-ref", "refs/heads/main", parent]);
  imports(root, "source", "native");
  imports(root, "source", "full");
  const full = path.join(root, "full");
  // Every version but the first is a delta in both stores.
  assert.equal(sameAsFull({ before, incremental: native, full, format: "sha1" }), 5);

  const id = nativeId(TYPES.content, versions[4]).toString("hex");
  const copy = (name) => {
    const store = path.join(root, name);
    fs.cpSync(full, store, { recursive: true });
    return store;
  };
  // Against another base: the first version's, with the same bytes after it.
  const rebased = copy("rebased");
  changeFrame(rebased, id, (frame) => {
    frame.bytes = Buffer.concat([Buffer.from([1]), nativeId(TYPES.content, versions[0]), frame.bytes.subarray(33)]);
  });
  assert.throws(() => sameAsFull({ before, incremental: native, full: rebased, format: "sha1" }),
    new RegExp(`the delta ${id} is against ${nativeId(TYPES.content, versions[3]).toString("hex")} in the incremental import and ${nativeId(TYPES.content, versions[0]).toString("hex")} in the full import`));
  // One byte of its data flipped.
  const flipped = copy("flipped");
  let last;
  changeFrame(flipped, id, (frame) => {
    last = frame.bytes.length - 1;
    frame.bytes[last] ^= 0xff;
  });
  assert.throws(() => sameAsFull({ before, incremental: native, full: flipped, format: "sha1" }),
    new RegExp(`the delta ${id} against ${nativeId(TYPES.content, versions[3]).toString("hex")} differs between the incremental and the full import from byte ${last} of its record`));
  // In a frame of codec 01, the contract's compressed frames.
  const compressed = copy("compressed");
  changeFrame(compressed, id, (frame) => {
    frame.codec = 1;
  });
  assert.throws(() => sameAsFull({ before, incremental: native, full: compressed, format: "sha1" }),
    new RegExp(`holds the delta ${id} in a frame of codec 1, not a stored frame`));
});
