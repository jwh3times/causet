/**
 * Native writes (#426; ADR-0047 decision 12, docs/native-history/
 * operations.md §2.7 and facts.md §4.4): `cst tag` creates lightweight and
 * annotated tags, an annotated one as a native tag carrying its actor, and
 * `cst provenance declare` and `cst provenance review` add a provenance fact
 * through one fact-log entry. Each write is one operation that `cst op undo`
 * reverses, none changes a native commit's ID, and none takes an
 * operation's ID for what it names (operations.md §7). A fact recorded
 * natively outlives a re-import (operations.md §4.2).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { testEnv } from "../test-support/git-environment.js";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";
import { TYPES, decodeFactLogEntry, heldBodies, names, nativeCommits, nativeTags } from "../test-support/native-store.js";

const created = [];

after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function scratch() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-native-writes-")));
  created.push(parent);
  return parent;
}

const OPT_IN = { CAUSET_EXPERIMENTAL: "native" };
const ADA_NAME = "Ada Lovelace <ada@example.com>";
const ADA = ["--actor", ADA_NAME, "--kind", "human"];
const REVIEWER = "R E Viewer <reviewer@example.com>";

function cst(cwd, args, env = {}) {
  return spawnSync(cstCommand, [...cstPrefix(), ...args], { cwd, env: testEnv({ ...OPT_IN, ...env }), encoding: "utf8" });
}

function ok(answered, what) {
  assert.equal(answered.status, 0, `${what}: ${answered.stderr}${answered.stdout}`);
  return answered.stdout;
}

/**
 * A Git-backed repository with cst's records: `main` with a declared
 * author, a commit with no record, a second branch `side` and a tag `v1`;
 * and its native copy.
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
  write("b.txt", "plain\n");
  git("add", "-A");
  git("commit", "-q", "-m", "plain");
  git("branch", "side", "HEAD~1");
  git("tag", "v1", "HEAD~1");
  ok(cst(root, ["import", "source", "native"]), "import");
  const native = path.join(root, "native");
  const translate = names(native, git("rev-parse", "--show-object-format"));
  const nativeOf = (revision) => translate.get(git("rev-parse", `${revision}^{commit}`));
  const reimport = () => ok(cst(root, ["import", "source", "native"]), "re-import");
  return { root, repo, native, format, git, original, nativeOf, reimport };
}

function opLog(native) {
  return JSON.parse(ok(cst(native, ["op", "log", "--json"]), "op log")).operations;
}

function opShow(native, ...args) {
  return JSON.parse(ok(cst(native, ["op", "show", ...args, "--json"]), "op show"));
}

function provenanceOf(native, revision) {
  return JSON.parse(ok(cst(native, ["provenance", revision, "--json"]), `provenance ${revision}`)).entries;
}

/** Every native commit's ID, in order, which no write here may change. */
function commitIds(native) {
  return [...nativeCommits(native).keys()].sort();
}

const short = (id) => id.slice(0, 12);

/** A refusal: exit 1, the message on stderr, the code in the --json envelope, and nothing written. */
function refuses(history, args, code, pattern, env) {
  const before = opLog(history.native).length;
  const answered = cst(history.native, args, env);
  assert.equal(answered.status, 1, `${args.join(" ")}: ${answered.stdout}`);
  assert.match(answered.stderr, pattern, args.join(" "));
  const ended = args.indexOf("--");
  const withJson = ended === -1 ? [...args, "--json"] : [...args.slice(0, ended), "--json", ...args.slice(ended)];
  const enveloped = JSON.parse(cst(history.native, withJson, env).stdout);
  assert.equal(enveloped.code, code, args.join(" "));
  assert.equal(opLog(history.native).length, before, `${args.join(" ")} writes nothing`);
}

test("cst tag creates a lightweight tag as one operation, -f moves it, and cst op undo reverses each", () => {
  const history = makeHistory();
  const main = history.nativeOf("main");
  const side = history.nativeOf("side");
  const commits = commitIds(history.native);
  const said = ok(cst(history.native, ["tag", ...ADA, "v2", "main"]), "tag v2");
  const [tagged, imported] = opLog(history.native);
  assert.equal(said, `Created tag v2 at ${short(main)}.\nOperation ${short(tagged.id)}.\n`);
  assert.deepEqual(tagged.parents, [imported.id]);
  assert.deepEqual(tagged.command, ["tag", ...ADA, "v2", "main"]);
  assert.deepEqual(tagged.actor, { actor: ADA_NAME, kind: "human" });
  assert.equal(ok(cst(history.native, ["tag"]), "tag"), "v1\nv2\n");
  assert.equal(ok(cst(history.native, ["rev-parse", "v2"]), "rev-parse v2").trim(), main);
  // A lightweight tag names the commit itself, so the view's name targets it.
  const v2 = opShow(history.native).view.names.find((name) => name.kind === "tag" && name.name === "v2");
  assert.deepEqual(v2.target, { object: main, type: "commit" });
  refuses(history, ["tag", ...ADA, "v2", "side"], "already-exists", /A tag named 'v2' already exists; move it with -f/);
  const moved = ok(cst(history.native, ["tag", ...ADA, "-f", "v2", "side"]), "tag -f v2");
  assert.equal(moved, `Moved tag v2 from ${short(main)} to ${short(side)}.\nOperation ${short(opLog(history.native)[0].id)}.\n`);
  assert.equal(ok(cst(history.native, ["op", "undo", ...ADA]), "undo the move").split("\n")[0],
    `Moved tag v2 from ${short(side)} to ${short(main)}.`);
  assert.equal(ok(cst(history.native, ["op", "undo", ...ADA, short(tagged.id)]), "undo the creation").split("\n")[0],
    `Deleted tag v2 (was ${short(main)}).`);
  assert.equal(ok(cst(history.native, ["tag"]), "tag"), "v1\n");
  assert.deepEqual(commitIds(history.native), commits, "no write changes a native commit's ID");
  ok(cst(history.native, ["fsck"]), "fsck");
});

test("cst tag -a -m writes a native tag carrying its actor, with the message git tag -m writes", () => {
  const history = makeHistory();
  const main = history.nativeOf("main");
  const commits = commitIds(history.native);
  const messages = ["  Version 2  ", "# a comment line", "", "", "tail   "];
  const args = messages.flatMap((message) => ["-m", message]);
  const said = ok(cst(history.native, ["tag", ...ADA, "-a", ...args, "v2", "main"]), "tag -a v2");
  const tags = [...nativeTags(history.native)].filter(([, tag]) => tag.preserved === null);
  assert.equal(tags.length, 1, "one native tag made natively");
  const [[id, tag]] = tags;
  assert.equal(said, `Created tag v2 at ${short(id)}.\nOperation ${short(opLog(history.native)[0].id)}.\n`);
  assert.equal(tag.target, main);
  assert.equal(tag.name.toString(), "v2");
  // git tag on the original, given the same messages, writes the same bytes.
  history.git("tag", "-a", ...args, "v2-git", "main");
  const gitTag = history.git("cat-file", "tag", "v2-git");
  assert.equal(tag.message.toString(), `${gitTag.slice(gitTag.indexOf("\n\n") + 2)}\n`);
  assert.equal(tag.message.toString(), "  Version 2\n\ntail\n");
  const shown = JSON.parse(ok(cst(history.native, ["show", "--json", "v2"]), "show v2")).objects[0];
  assert.equal(shown.type, "tag");
  assert.equal(shown.target, main);
  assert.deepEqual(shown.actors, [{ role: "authored", actor: ADA_NAME, kind: "human" }]);
  assert.equal(shown.tagger.name, "Ada Lovelace");
  assert.equal(shown.tagger.email, "ada@example.com");
  // The tagger is the actor at the operation's time, offset +0000.
  const [, seconds] = shown.tagger.line.match(/^Ada Lovelace <ada@example\.com> (\d+) \+0000$/) ?? [];
  assert.ok(seconds, shown.tagger.line);
  assert.equal(new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z"), opLog(history.native)[0].time);
  assert.equal(ok(cst(history.native, ["rev-parse", "v2", "v2^{commit}"]), "rev-parse").trim(), `${id}\n${main}`);
  // -m alone makes an annotated tag, as with Git; an agent's tag is
  // generated, and its tagger has no email.
  ok(cst(history.native, ["tag", "--for", ADA_NAME, "-m", "Agent's", "v3", "side"], { CAUSET_AGENT: "claude-opus-5-5" }), "tag -m v3");
  const v3 = JSON.parse(ok(cst(history.native, ["show", "--json", "v3"]), "show v3")).objects[0];
  assert.equal(v3.type, "tag");
  assert.deepEqual(v3.actors, [{ role: "generated", actor: "claude-opus-5-5", kind: "agent", for: ADA_NAME }]);
  assert.match(v3.tagger.line, /^claude-opus-5-5 <> \d+ \+0000$/);
  // An empty message makes an annotated tag with an empty message, as Git's.
  ok(cst(history.native, ["tag", ...ADA, "-m", "", "v4", "side"]), "tag -m '' v4");
  assert.equal(JSON.parse(ok(cst(history.native, ["show", "--json", "v4"]), "show v4")).objects[0].type, "tag");
  // Undo takes the name away; the tag object stays held.
  assert.match(ok(cst(history.native, ["op", "undo", ...ADA]), "undo v4"), /^Deleted tag v4 \(was [0-9a-f]{12}\)\.\n/);
  assert.equal(ok(cst(history.native, ["tag"]), "tag"), "v1\nv2\nv3\n");
  assert.deepEqual(commitIds(history.native), commits, "no write changes a native commit's ID");
  ok(cst(history.native, ["fsck"]), "fsck");
});

test("cst tag can tag a tree, a blob or another tag, and refuses an operation, a fact or an entry before writing anything", () => {
  const history = makeHistory();
  ok(cst(history.native, ["tag", ...ADA, "tree-tag", "main^{tree}"]), "tag a tree");
  ok(cst(history.native, ["tag", ...ADA, "blob-tag", "main:a.txt"]), "tag a blob");
  ok(cst(history.native, ["tag", ...ADA, "-m", "of a tag", "tag-tag", "v1"]), "tag v1");
  const operation = opLog(history.native)[0].id;
  refuses(history, ["tag", ...ADA, "op-tag", operation], "invalid-identifier", /is an operation, which no name may name/);
  const [entry] = [...heldBodies(history.native, TYPES.factLogEntry).keys()];
  refuses(history, ["tag", ...ADA, "entry-tag", entry], "invalid-identifier", /is a fact-log entry, which no name may name/);
  const [fact] = [...heldBodies(history.native, TYPES.fact).keys()];
  refuses(history, ["tag", ...ADA, "fact-tag", fact], "invalid-identifier", /is a fact, which no name may name/);
  ok(cst(history.native, ["fsck"]), "fsck");
});

test("cst tag refuses a write it cannot make before writing anything, each refusal with a registered code", () => {
  const history = makeHistory();
  refuses(history, ["tag", "v2", "main"], "usage-missing-argument", /no actor was declared/);
  refuses(history, ["tag", ...ADA, "v2"], "usage-missing-argument", /needs the object to tag/);
  refuses(history, ["tag", ...ADA, "v2", "main", "side"], "usage-conflicting-options", /a tag name and the object to tag/);
  refuses(history, ["tag", ...ADA, "-a", "v2", "main"], "usage-missing-argument", /needs its message with -m/);
  refuses(history, ["tag", ...ADA, "v2", "no-such-revision"], "not-found", /no-such-revision/);
  refuses(history, ["tag", ...ADA, "v1", "main"], "already-exists", /A tag named 'v1' already exists/);
  for (const name of ["-x", "a..b", "a b", "a/", "a.lock", ".a", "a@{b", "a:b"]) {
    refuses(history, ["tag", ...ADA, "--", name, "main"], "invalid-identifier", /is not a valid tag name/);
  }
  refuses(history, ["tag", ...ADA, "v1/x", "main"], "already-exists", /cannot be created beside the tag 'v1'/);
  // HEAD is no tag name, as git tag refuses it; `@` is one, as git tag takes
  // it, though it is no branch name.
  refuses(history, ["tag", ...ADA, "HEAD", "main"], "invalid-identifier", /'HEAD' is not a valid tag name/);
  ok(cst(history.native, ["tag", ...ADA, "@", "main"]), "a tag named @");
  refuses(history, ["branch", ...ADA, "@", "main"], "invalid-identifier", /'@' is not a valid branch name/);
  refuses(history, ["tag", ...ADA, "-l", "v2", "main"], "usage-conflicting-options", /cst tag -l lists/);
  refuses(history, ["tag", ...ADA, "--format=%(refname)", "v2", "main"], "usage-conflicting-options", /--format formats a listing/);
  for (const args of [["-d", "v1"], ["-F", "message.txt", "v2", "main"], ["-s", "v2", "main"], ["-e", "v2", "main"]]) {
    refuses(history, ["tag", ...ADA, ...args], "unsupported-feature", /is not implemented in a native repository yet/);
  }
});

test("cst provenance declare adds a provenance fact through one entry and one operation, read back as the original reads its record", () => {
  const history = makeHistory();
  const plain = history.nativeOf("main");
  const commits = commitIds(history.native);
  const entriesBefore = heldBodies(history.native, TYPES.factLogEntry).size;
  const imported = opShow(history.native);
  const declared = JSON.parse(ok(cst(history.native, ["provenance", "declare", "main", "--generated-by", "claude-opus-5-5",
    "--kind", "agent", "--for", ADA_NAME, "--actor", ADA_NAME]), "declare"));
  const [operation] = opLog(history.native);
  assert.equal(declared.commit, plain);
  assert.equal(declared.changeId, null);
  assert.equal(declared.operation, operation.id);
  assert.deepEqual(operation.parents, [imported.id]);
  assert.deepEqual(operation.actor, { actor: ADA_NAME });
  assert.deepEqual(operation.command.slice(0, 3), ["provenance", "declare", "main"]);
  // One entry, on the shared chain, after the import's, adding one fact.
  const entries = heldBodies(history.native, TYPES.factLogEntry);
  assert.equal(entries.size, entriesBefore + 1);
  const view = opShow(history.native).view;
  assert.equal(view.shared.length, 1);
  const entry = decodeFactLogEntry(entries.get(view.shared[0]));
  assert.deepEqual(entry.parents, imported.view.shared);
  assert.equal(entry.adds.length, 1);
  assert.deepEqual(entry.retires, []);
  // The same declaration on the original gives the same record, IDs translated.
  history.original("provenance", "declare", "main", "--generated-by", "claude-opus-5-5", "--kind", "agent", "--for", ADA_NAME);
  const original = JSON.parse(spawnSync(cstCommand, [...cstPrefix(), "provenance", "main", "--json"],
    { cwd: history.repo, env: testEnv({}), encoding: "utf8" }).stdout).entries;
  const [read] = provenanceOf(history.native, "main");
  const comparable = ({ id, createdAt, commit, attachedTo, ...rest }) => rest;
  assert.equal(original.length, 1);
  assert.deepEqual(comparable(read), comparable(original[0]));
  assert.equal(read.commit, plain);
  assert.equal(read.id, declared.provenance.id);
  assert.deepEqual(read.actors, [{ role: "generated", actor: "claude-opus-5-5", kind: "agent", for: ADA_NAME }]);
  // A second declaration on the same commit is refused, as the original refuses one.
  refuses(history, ["provenance", "declare", "main", "--authored-by", "A U Thor <author@example.com>", "--actor", ADA_NAME],
    "already-exists", /already has 1 provenance record/);
  // Undo reverses it: the fact is no longer current.
  const undone = ok(cst(history.native, ["op", "undo", ...ADA]), "undo the declaration");
  assert.match(undone, /^Moved the shared fact-log heads from [0-9a-f]{12} to [0-9a-f]{12}\.\nOperation [0-9a-f]{12}\.\n$/);
  assert.deepEqual(provenanceOf(history.native, "main"), []);
  assert.deepEqual(opShow(history.native).view, imported.view);
  assert.deepEqual(commitIds(history.native), commits, "no write changes a native commit's ID");
  ok(cst(history.native, ["fsck"]), "fsck");
});

test("cst provenance declare records CAUSET_AGENT as its actor and in the record, as the original's does", () => {
  const history = makeHistory();
  const declared = JSON.parse(ok(cst(history.native, ["provenance", "declare", "main", "--json"], { CAUSET_AGENT: "claude-opus-5-5" }), "declare"));
  assert.deepEqual(opLog(history.native)[0].actor, { actor: "claude-opus-5-5", kind: "agent" });
  assert.deepEqual(declared.provenance.actors, [{ role: "generated", actor: "claude-opus-5-5" }]);
  assert.deepEqual(provenanceOf(history.native, "main")[0].actors, [{ role: "generated", actor: "claude-opus-5-5" }]);
});

test("cst provenance review adds a reviewed record beside existing provenance, its reviewer the actor, and refuses a second by the same reviewer", () => {
  const history = makeHistory();
  const base = history.nativeOf("side");
  const commits = commitIds(history.native);
  const before = provenanceOf(history.native, "side");
  assert.equal(before.length, 1, "the base commit has its declared author");
  const reviewed = JSON.parse(ok(cst(history.native, ["provenance", "review", "side", "--actor", REVIEWER, "--kind", "human"]), "review"));
  assert.equal(reviewed.commit, base);
  assert.equal(reviewed.operation, opLog(history.native)[0].id);
  assert.deepEqual(opLog(history.native)[0].actor, { actor: REVIEWER, kind: "human" });
  assert.deepEqual(reviewed.provenance.actors, [{ role: "reviewed", actor: REVIEWER, kind: "human" }]);
  assert.equal(reviewed.provenance.origin, "declared");
  assert.deepEqual(reviewed.provenance.carriedFrom, []);
  const records = provenanceOf(history.native, "side");
  assert.equal(records.length, 2);
  assert.deepEqual(records.find((record) => record.id === reviewed.provenance.id).actors, reviewed.provenance.actors);
  refuses(history, ["provenance", "review", "side", "--actor", REVIEWER], "already-exists", /already reviewed/);
  // Only a review counts: the commit's author, named in another role, may
  // still review it.
  ok(cst(history.native, ["provenance", "review", "side", "--actor", "A U Thor <author@example.com>"]), "the author's review");
  ok(cst(history.native, ["op", "undo", ...ADA]), "undo the author's review");
  // Another reviewer may review it too; an agent through CAUSET_AGENT.
  ok(cst(history.native, ["provenance", "review", "side", "--for", ADA_NAME], { CAUSET_AGENT: "claude-opus-5-5" }), "agent review");
  assert.deepEqual(provenanceOf(history.native, "side").find((record) => record.actors[0].actor === "claude-opus-5-5").actors,
    [{ role: "reviewed", actor: "claude-opus-5-5", kind: "agent", for: ADA_NAME }]);
  ok(cst(history.native, ["op", "undo", ...ADA]), "undo the agent's review");
  assert.equal(provenanceOf(history.native, "side").length, 2);
  ok(cst(history.native, ["op", "undo", ...ADA]), "undo the undo");
  assert.equal(provenanceOf(history.native, "side").length, 3);
  // The agent's review builds on the first review's entry, so undoing the
  // first keeps it current (operations.md §2.6, #526); here nothing else
  // changes either, so undo writes nothing.
  const first = opLog(history.native).find((op) => op.command[1] === "review" && op.command.includes(REVIEWER));
  const count = opLog(history.native).length;
  assert.match(ok(cst(history.native, ["op", "undo", ...ADA, short(first.id)]), "undo the first review"), /^Nothing to undo/);
  assert.equal(opLog(history.native).length, count);
  assert.equal(provenanceOf(history.native, "side").length, 3, "an entry written since keeps the first review current");
  // Restoring the view before it takes both reviews out.
  ok(cst(history.native, ["op", "restore", ...ADA, short(first.parents[0])]), "back to before the first review");
  assert.equal(provenanceOf(history.native, "side").length, 1);
  assert.deepEqual(commitIds(history.native), commits, "no write changes a native commit's ID");
  ok(cst(history.native, ["fsck"]), "fsck");
});

test("a reviewed fact reads back through cst provenance as the original shows the same review, IDs translated", () => {
  const history = makeHistory();
  // The original records a review of a commit with no provenance by the
  // one form it has, a declaration; the copy, by cst provenance review.
  history.original("provenance", "declare", "main", "--reviewed-by", REVIEWER, "--kind", "agent", "--for", ADA_NAME);
  const original = JSON.parse(spawnSync(cstCommand, [...cstPrefix(), "provenance", "main", "--json"],
    { cwd: history.repo, env: testEnv({}), encoding: "utf8" }).stdout).entries;
  ok(cst(history.native, ["provenance", "review", "main", "--actor", REVIEWER, "--kind", "agent", "--for", ADA_NAME]), "review");
  const read = provenanceOf(history.native, "main");
  const comparable = ({ id, createdAt, commit, ...rest }) => rest;
  assert.equal(read.length, 1);
  assert.deepEqual(comparable(read[0]), comparable(original[0]));
  assert.equal(read[0].commit, history.nativeOf("main"));
  // The review the original declared is the reviewer's review once imported,
  // so the copy refuses that reviewer a second.
  ok(cst(history.native, ["op", "undo", ...ADA]), "undo the review");
  history.reimport();
  refuses(history, ["provenance", "review", "main", "--actor", REVIEWER], "already-exists", /already reviewed by R E Viewer/);
});

test("cst provenance declare and review refuse an operation's ID, and what they cannot write, before writing anything", () => {
  const history = makeHistory();
  const operation = opLog(history.native)[0].id;
  refuses(history, ["provenance", "declare", operation, "--authored-by", ADA_NAME, "--actor", ADA_NAME], "invalid-identifier",
    /is an operation, which no fact may name/);
  refuses(history, ["provenance", "review", operation, "--actor", REVIEWER], "invalid-identifier", /is an operation, which no fact may name/);
  refuses(history, ["provenance", "review", short(operation), "--actor", REVIEWER], "invalid-identifier", /is an operation, which no fact may name/);
  refuses(history, ["provenance", "declare", "main", "--authored-by", ADA_NAME], "usage-missing-argument", /no actor was declared/);
  // --actor with no value: under --json the envelope, and nothing written.
  const before = opLog(history.native).length;
  for (const [args, code, pattern] of [
    [["--json", "--actor"], "usage-missing-argument", /'--actor' requires a value/],
    [["--json", "--actor="], "usage-invalid-option-value", /--actor takes a name/],
  ]) {
    const answered = cst(history.native, ["provenance", "declare", "main", "--authored-by", ADA_NAME, ...args]);
    assert.equal(answered.status, 1, args.join(" "));
    const envelope = JSON.parse(answered.stdout);
    assert.equal(envelope.code, code, args.join(" "));
    assert.match(envelope.message, pattern);
  }
  assert.equal(opLog(history.native).length, before);
  refuses(history, ["provenance", "review", "main"], "usage-missing-argument", /no actor was declared/);
  refuses(history, ["provenance", "review", "--actor", REVIEWER], "usage-missing-argument", /cst provenance review <commit>/);
  refuses(history, ["provenance", "review", "main", "side", "--actor", REVIEWER], "usage-conflicting-options", /one commit/);
  refuses(history, ["provenance", "review", "main", "--actor", REVIEWER, "--reviewed-by", ADA_NAME], "usage-unknown-option", /--reviewed-by/);
  refuses(history, ["provenance", "declare", "main^{tree}", "--authored-by", ADA_NAME, "--actor", ADA_NAME], "not-found", /does not name a commit/);
  refuses(history, ["provenance", "review", "main", "--actor", REVIEWER, "--kind", "robot"], "usage-invalid-option-value", /--kind takes human or agent/);
});

test("a fact recorded natively outlives a re-import, and a re-import that finds nothing new writes no operation", () => {
  const history = makeHistory();
  const reviewed = JSON.parse(ok(cst(history.native, ["provenance", "review", "main", "--actor", REVIEWER]), "review"));
  ok(cst(history.native, ["tag", ...ADA, "v2", "main"]), "a native tag");
  // The original records a fact of its own, drops the record of its base
  // commit, and is imported again.
  assert.equal(provenanceOf(history.native, "side").length, 1);
  history.original("provenance", "declare", "main", "--authored-by", "A U Thor <author@example.com>");
  history.git("notes", "--ref=causet", "remove", "side");
  history.reimport();
  // A record the original no longer holds is current no more: the carry
  // entry carries facts recorded natively, never an imported one.
  assert.deepEqual(provenanceOf(history.native, "side"), []);
  const records = provenanceOf(history.native, "main");
  assert.deepEqual(records.map((record) => record.actors[0].role).sort(), ["authored", "reviewed"]);
  assert.ok(records.some((record) => record.id === reviewed.provenance.id), "the native review is current");
  // The import's shared head is one entry on top of the notes ref's, carrying the native fact.
  const view = opShow(history.native).view;
  assert.equal(view.shared.length, 1);
  const entries = heldBodies(history.native, TYPES.factLogEntry);
  const carry = decodeFactLogEntry(entries.get(view.shared[0]));
  assert.equal(carry.parents.length, 1);
  assert.equal(carry.adds.length, 1);
  assert.deepEqual(carry.retires, []);
  // Names follow the original, as a re-import moves every name back.
  assert.equal(ok(cst(history.native, ["tag"]), "tag"), "v1\n");
  const count = opLog(history.native).length;
  history.reimport();
  assert.equal(opLog(history.native).length, count, "nothing new: no operation");
  ok(cst(history.native, ["fsck"]), "fsck");
  // Undoing the re-import puts the view back, the native fact still current.
  ok(cst(history.native, ["op", "undo", ...ADA]), "undo the re-import");
  assert.ok(provenanceOf(history.native, "main").some((record) => record.id === reviewed.provenance.id));
  assert.equal(ok(cst(history.native, ["tag"]), "tag"), "v1\nv2\n");
});

test("in a Git-backed repository, cst provenance review is refused as native only", () => {
  const history = makeHistory();
  const answered = spawnSync(cstCommand, [...cstPrefix(), "provenance", "review", "HEAD", "--json"],
    { cwd: history.repo, env: testEnv({}), encoding: "utf8" });
  assert.equal(answered.status, 1);
  const envelope = JSON.parse(answered.stdout);
  assert.equal(envelope.code, "unsupported-feature");
  assert.match(envelope.message, /cst provenance review is a native repository's/);
});
