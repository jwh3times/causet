/**
 * One text and one bound for a note (#563; docs/schemas/compatibility.md §4,
 * docs/native-history/facts.md §5.2). Every Git-backed reader and writer of
 * a note takes its text alike, without the ECMAScript whitespace around it,
 * which a byte order mark is, and measures `noteContainerBytes` on the note
 * as it is stored. `test/native-facts.test.js` holds the metadata reports and
 * a native copy to the same; here are the commands that act on what a note
 * holds: export and import, the merge plan and its proof, a declaration, and
 * the resolution a reconciliation retains.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { testEnv } from "../test-support/git-environment.js";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";
import { hashedSha256, registry } from "../test-support/model-probe.js";

const { noteContainerBytes: BOUND } = registry().bounds;
const MARK = "\ufeff";
const NOTES = "refs/notes/causet";

const created = [];
after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function run(command, args, cwd, input) {
  return spawnSync(command, args, { cwd, input, env: testEnv(), maxBuffer: 64 * 1024 * 1024 });
}

function git(cwd, args, input) {
  const result = run("git", args, cwd, input);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

/** What `cst` answers with `--json`, and its exit status. */
function answer(cwd, ...args) {
  const result = run(cstCommand, [...cstPrefix(), ...args, "--json"], cwd);
  assert.ok(result.stdout.length > 0, `${args.join(" ")}: ${result.stderr}`);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

function cst(cwd, ...args) {
  const { status, report } = answer(cwd, ...args);
  assert.equal(status, 0, `${args.join(" ")}: ${JSON.stringify(report)}`);
  return report;
}

function configure(repo) {
  for (const [name, value] of [
    ["core.autocrlf", "false"], ["core.eol", "lf"], ["core.longpaths", "true"],
    ["user.name", "C O Mitter"], ["user.email", "committer@example.com"],
  ]) {
    git(repo, ["config", name, value]);
  }
}

function makeRepo() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-note-text-")));
  created.push(parent);
  const repo = path.join(parent, "repo");
  fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  configure(repo);
  return { parent, repo };
}

/** A commit of `content` at `name`, made by `cst` with `flags`. */
function commit(repo, name, content, ...flags) {
  fs.writeFileSync(path.join(repo, name), content);
  git(repo, ["add", "-A"]);
  return cst(repo, "commit", "-m", `${name}: ${content.trim()}`, ...flags).commit;
}

const noteAt = (repo, target) => git(repo, ["notes", "--ref=causet", "list", target]);
const noteText = (repo, target) => run("git", ["cat-file", "blob", noteAt(repo, target)], repo).stdout.toString();

/** Makes `target`'s note exactly `text`, which `git notes add -F` would tidy. */
function setNote(repo, target, text) {
  const blob = git(repo, ["hash-object", "-w", "--stdin"], text);
  git(repo, ["notes", "--ref=causet", "add", "-f", "-C", blob, target]);
  assert.equal(noteAt(repo, target), blob, "the note holds the bytes given");
  return blob;
}

/** `text` with the line feeds after it that make it `size` bytes. */
const padded = (text, size) => text + "\n".repeat(size - Buffer.byteLength(text));

test("a record in a container with a byte order mark before it is exported, and importing the envelope gives it", () => {
  const { parent, repo } = makeRepo();
  const target = commit(repo, "a.txt", "base\n", "--authored-by", "A U Thor <author@example.com>");
  const { records: [record] } = JSON.parse(noteText(repo, target));
  setNote(repo, target, `${MARK}${noteText(repo, target)}`);
  const envelope = path.join(parent, "envelope");
  const exported = cst(repo, "metadata", "export", envelope);
  assert.equal(exported.records, 1);
  assert.equal(exported.quarantinedRecords, 0);

  const clone = path.join(parent, "clone");
  git(parent, ["clone", "-q", "--no-local", repo, clone]);
  configure(clone);
  assert.deepEqual(cst(clone, "receipts"), []);
  cst(clone, "metadata", "import", envelope, "--apply");
  assert.deepEqual(cst(clone, "receipts").map(({ id }) => id), [record.id]);
});

/** A branch whose first change a hard squash landed, so only its receipt covers it. */
function landed() {
  const { parent, repo } = makeRepo();
  commit(repo, "base.txt", "base\n");
  git(repo, ["switch", "-q", "-c", "feature"]);
  commit(repo, "one.txt", "one\n");
  git(repo, ["switch", "-q", "main"]);
  const { landingCommit } = cst(repo, "hard-squash", "feature");
  git(repo, ["switch", "-q", "feature"]);
  commit(repo, "two.txt", "two\n");
  git(repo, ["switch", "-q", "main"]);
  return { parent, repo, landingCommit };
}

function bundleOf({ parent, repo }, name) {
  const file = path.join(parent, name);
  const made = run(cstCommand, [...cstPrefix(), "proof-bundle", "feature"], repo);
  assert.equal(made.status, 0, made.stderr.toString());
  fs.writeFileSync(file, made.stdout);
  return { file, bundle: JSON.parse(made.stdout) };
}

test("a receipt in a container with a byte order mark before it covers its changes in a merge plan, and the proof made of it verifies offline", () => {
  const fixture = landed();
  const { repo, landingCommit } = fixture;
  setNote(repo, landingCommit, `${MARK}${noteText(repo, landingCommit)}`);
  const { counts } = cst(repo, "merge-plan", "feature");
  assert.deepEqual([counts.covered, counts.new], [1, 1]);

  const { file, bundle } = bundleOf(fixture, "proof.json");
  assert.equal(bundle.receiptInclusion.receipts.length, 1, "the plan rests on the receipt");
  for (const flags of [["--offline"], []]) {
    const { status, report } = answer(repo, "verify-proof", file, ...flags);
    assert.equal(status, 0, JSON.stringify(report));
    assert.equal(report.ok, true);
  }
});

test("a receipt in a note over the byte bound covers nothing in a merge plan, and a proof that carries such a note does not verify", () => {
  const fixture = landed();
  const { repo, landingCommit } = fixture;
  const honest = bundleOf(fixture, "honest.json").bundle;
  const container = noteText(repo, landingCommit);

  setNote(repo, landingCommit, padded(container, BOUND));
  assert.equal(cst(repo, "merge-plan", "feature").counts.covered, 1, "a note at the bound is read");

  const blob = setNote(repo, landingCommit, padded(container, BOUND + 1));
  assert.equal(cst(repo, "merge-plan", "feature").counts.covered, 0);

  // The honest bundle, its receipt shown to be in the note over the bound: the
  // notes commit and tree of that note, and its blob, each hashing to its ID.
  const forged = structuredClone(honest);
  const tip = git(repo, ["rev-parse", NOTES]);
  const tree = git(repo, ["rev-parse", `${NOTES}^{tree}`]);
  const [receipt] = forged.receiptInclusion.receipts;
  assert.equal(receipt.path.length, 1, "a small notes tree has no fan-out");
  Object.assign(receipt, { path: [tree], blob });
  forged.receiptInclusion.notesTip = tip;
  forged.anchors.notesTip = tip;
  for (const [type, oid] of [["commit", tip], ["tree", tree], ["blob", blob]]) {
    forged.objects[oid] = { type, base64: run("git", ["cat-file", type, oid], repo).stdout.toString("base64") };
  }
  forged.integrity.bundleHash = hashedSha256(forged);
  const file = path.join(fixture.parent, "forged.json");
  fs.writeFileSync(file, JSON.stringify(forged));
  const { status, report } = answer(repo, "verify-proof", file, "--offline");
  assert.equal(status, 1);
  assert.match(JSON.stringify(report), /the note blob for [^"]* exceeds the noteContainerBytes bound/);
  assert.deepEqual(
    report.binding.receipts,
    [{ id: receipt.id, attachment: landingCommit, included: true, validates: false, absorbs: false }],
    "the note is in the notes tree, and nothing is read from it",
  );
});

test("a note of nothing but whitespace, a byte order mark included, holds no record, and other text is one legacy note without the whitespace around it", () => {
  const { repo } = makeRepo();
  const texts = [" \n", MARK, `${MARK}\r\n\t${MARK}`, `${MARK}written by hand\n`];
  const targets = texts.map((text, k) => {
    const target = commit(repo, `${k}.txt`, `${k}\n`);
    setNote(repo, target, text);
    return target;
  });
  assert.deepEqual(cst(repo, "receipts"), [{ type: "legacy-note", text: "written by hand", attachedTo: targets.at(-1) }]);
});

test("a note is read and written into at the byte bound as it is stored, and neither a byte over", () => {
  const { parent, repo } = makeRepo();
  const flags = ["--authored-by", "A U Thor <author@example.com>"];
  const [full, over, room, none] = ["one", "two", "three", "four"].map((name) => commit(repo, `${name}.txt`, `${name}\n`, ...flags));
  const envelope = path.join(parent, "envelope");
  cst(repo, "metadata", "export", envelope);
  const empty = JSON.stringify({ schema: "causet.note/v1", records: [] });
  const ids = Object.fromEntries([full, over, room, none].map((target) => [target, JSON.parse(noteText(repo, target)).records[0].id]));

  setNote(repo, full, padded(noteText(repo, full), BOUND));
  setNote(repo, over, padded(noteText(repo, over), BOUND + 1));
  setNote(repo, room, padded(empty, BOUND));
  const kept = setNote(repo, none, padded(empty, BOUND + 1));

  assert.deepEqual(cst(repo, "receipts").map(({ id }) => id), [ids[full]]);
  const { scopes, diagnostics } = cst(repo, "metadata", "validate");
  assert.deepEqual(scopes.sharedPortable.notes.records.map(({ id }) => id), [ids[full]]);
  assert.deepEqual(diagnostics.map(({ code, subject }) => [code, subject]).sort(), [over, none].map((target) => ["oversize-record", target]).sort());

  const declare = (target) => answer(repo, "provenance", "declare", target, ...flags);
  assert.equal(declare(full).report.code, "already-exists");
  assert.equal(declare(over).report.code, "resource-bound-exceeded", "its record is not read, and the note not rewritten");
  const refused = declare(none);
  assert.equal(refused.status, 1);
  assert.equal(refused.report.code, "resource-bound-exceeded");
  assert.equal(noteAt(repo, none), kept, "a refusal leaves the note as it was");
  assert.equal(declare(room).status, 0);
  assert.equal(JSON.parse(noteText(repo, room)).records.length, 1);

  // An import merges its records into a note at the bound, and into none over it.
  const clone = path.join(parent, "clone");
  git(parent, ["clone", "-q", "--no-local", repo, clone]);
  configure(clone);
  setNote(clone, room, padded(empty, BOUND));
  cst(clone, "metadata", "import", envelope, "--apply");
  assert.deepEqual(cst(clone, "receipts").map(({ id }) => id).sort(), Object.values(ids).sort());

  setNote(clone, room, padded(empty, BOUND + 1));
  const before = git(clone, ["for-each-ref"]);
  const imported = answer(clone, "metadata", "import", envelope, "--apply");
  assert.equal(imported.status, 1);
  assert.equal(imported.report.code, "resource-bound-exceeded");
  assert.match(imported.report.message, new RegExp(room));
  assert.equal(git(clone, ["for-each-ref"]), before, "a refused import moves no ref");
});

test("a reconciliation finds the resolution it retained before in a note at the byte bound, and not in one a byte over", () => {
  const { repo } = makeRepo();
  const base = commit(repo, "shared.txt", "base\n");
  git(repo, ["switch", "-q", "-c", "source"]);
  commit(repo, "shared.txt", "source\n");
  git(repo, ["switch", "-q", "-c", "target", base]);
  const target = commit(repo, "shared.txt", "target\n");
  /** The same conflict from the same start, resolved the same way. */
  const resolve = () => {
    git(repo, ["reset", "-q", "--hard", target]);
    assert.notEqual(answer(repo, "reconcile", "source").status, 0);
    fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
    git(repo, ["add", "-A"]);
    return answer(repo, "reconcile", "--continue");
  };
  assert.equal(resolve().status, 0);
  const [{ resolutionCommit }] = cst(repo, "resolve", "list");
  const container = noteText(repo, resolutionCommit);

  setNote(repo, resolutionCommit, padded(container, BOUND));
  const again = resolve();
  assert.equal(again.status, 0, JSON.stringify(again.report));
  assert.equal(cst(repo, "resolve", "list").length, 1);

  const kept = setNote(repo, resolutionCommit, padded(container, BOUND + 1));
  assert.deepEqual(cst(repo, "resolve", "list"), []);
  const refused = resolve();
  assert.equal(refused.status, 1, "its ref is held by a resolution no reader reads");
  assert.equal(refused.report.code, "resource-bound-exceeded");
  assert.match(refused.report.message, new RegExp(resolutionCommit));
  assert.equal(noteAt(repo, resolutionCommit), kept);
});
