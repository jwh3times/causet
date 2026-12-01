/**
 * The native-kind suite mode itself (#307, `test-support/native-kind.js`):
 * a suite run with `CAUSET_KIND=native` imports each repository a test
 * leaves and fails the test when N1's commands on the copy answer otherwise
 * than Git on the original, or when import refuses a repository the mode
 * does not list. Each case runs a small suite in a child `node --test`.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { OBJECT_ID, testEnv } from "../test-support/git-environment.js";
import { builtCli, selectedCli } from "../test-support/cst-command.js";

const created = [];

after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function scratch() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-native-kind-")));
  created.push(parent);
  return parent;
}

const environment = new URL("../test-support/git-environment.js", import.meta.url).href;

/** Runs `body`, the tests of a suite, in a child `node --test`. */
function child(body, env = {}) {
  const root = scratch();
  const suite = path.join(root, "kind.test.mjs");
  fs.writeFileSync(suite, `
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { testEnv } from ${JSON.stringify(environment)};

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: testEnv({
  GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@e", GIT_COMMITTER_NAME: "C", GIT_COMMITTER_EMAIL: "c@e",
}) });
const commit = (repo, text) => {
  fs.writeFileSync(path.join(repo, "file.txt"), text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", text);
};
let left;
${body}`);
  // The child is a run of its own, not one of this runner's subtests.
  const childEnv = testEnv({ CAUSET_KIND: "native", ...env });
  delete childEnv.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ["--test", suite], { cwd: root, env: childEnv, encoding: "utf8" });
}

/**
 * A suite whose first test makes a repository in `os.tmpdir()` with `shape`:
 * `plain`, `shallow`, `records` (a provenance record on its notes ref) or
 * `legacy` (that record on the notes ref of the names used before #159).
 * Its second test checks that the comparison wrote nothing to a repository
 * with records.
 */
function runSuite(shape, env = {}) {
  return child(`
test("a test that leaves a repository", (t) => {
  // Removed when the test ends, after the mode has checked it, unless it has
  // records: that one is kept for the next test to look at, and the mode
  // removes every test's directory as the run exits.
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kind-"));
  t.after(() => left === undefined && fs.rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, "version 1\\n");
  commit(repo, "version 2\\n");
  git(repo, "tag", "-a", "-m", "a tag", "v1");
  if (${JSON.stringify(shape)} === "shallow") {
    git(parent, "clone", "-q", "--depth", "1", pathToFileURL(repo).href, "shallow");
  }
  if (${JSON.stringify(shape)} === "records" || ${JSON.stringify(shape)} === "legacy") {
    const head = git(repo, "rev-parse", "HEAD").toString().trim();
    const record = { ...${JSON.stringify(RECORD)}, commit: head };
    const notes = ${JSON.stringify(shape)} === "legacy" ? "vcs-lab" : "causet";
    git(repo, "notes", "--ref=" + notes, "add", "-m", JSON.stringify({ schema: "causet.note/v1", records: [record] }), head);
    left = repo;
  }
});

test("the original is as its test left it", () => {
  if (left === undefined) return;
  // The Git-backed cst read, and migrated, a copy of it, not the repository
  // itself: migrating it would have written the current names.
  const current = git(left, "for-each-ref", "--format=%(refname)", "refs/notes/causet", "refs/causet/").toString();
  if (${JSON.stringify(shape)} === "legacy" && current !== "") throw new Error("the comparison migrated the original: " + current);
  if (fs.existsSync(path.join(left, ".git", "causet"))) throw new Error("the comparison wrote .git/causet");
  const config = fs.readFileSync(path.join(left, ".git", "config"), "utf8");
  if (config.includes("displayRef")) throw new Error("the comparison wrote notes.displayRef: " + config);
});
`, env);
}

/** A provenance record the validators accept, on the commit a suite gives it. */
const RECORD = {
  schema: "causet.provenance/v1", type: "provenance", id: "prov_nativekind0001", changeId: null,
  origin: "declared", carriedFrom: [], actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }],
  createdAt: "2026-01-01T00:00:00.000Z",
};

/**
 * A CLI that is the real one except where `when`, the source of a function
 * of its arguments, holds: then `alter`, the source of a function of its
 * arguments and the real CLI's output, says what it prints, or with `skip`
 * it runs nothing and prints `skip`.
 */
function rewritingCli({ when, alter = "(args, out) => out", skip }) {
  const wrapper = path.join(scratch(), "rewriting-cst.mjs");
  const real = JSON.stringify(selectedCli ?? builtCli);
  fs.writeFileSync(wrapper, `
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const args = process.argv.slice(2);
const matches = (${when})(args);
if (matches && ${JSON.stringify(skip ?? null)} !== null) {
  process.stdout.write(${JSON.stringify(skip ?? "")});
} else {
  const input = args.includes("--batch") ? fs.readFileSync(0) : undefined;
  const real = spawnSync(${real}, args, { encoding: "buffer", input, maxBuffer: 1 << 28 });
  process.stdout.write(matches ? (${alter})(args, Buffer.from(real.stdout)) : real.stdout);
  process.stderr.write(real.stderr);
  process.exitCode = real.status;
}
`);
  return wrapper;
}

/**
 * A CLI that is the real one except that, in `cat-file --batch`, every
 * blob's last byte reads as `!`: each size stays, so the stream still frames,
 * and only the comparison of bytes can see it.
 */
function alteredCli() {
  const wrapper = path.join(scratch(), "altered-cst.mjs");
  const real = JSON.stringify(selectedCli ?? builtCli);
  fs.writeFileSync(wrapper, `
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const args = process.argv.slice(2);
const batch = args[0] === "cat-file" && args.includes("--batch");
const real = spawnSync(${real}, args, { encoding: "buffer", input: batch ? fs.readFileSync(0) : undefined, maxBuffer: 1 << 28 });
const out = Buffer.from(real.stdout);
for (let at = 0; batch && at < out.length;) {
  const end = out.indexOf(0x0a, at);
  const [, type, size] = out.subarray(at, end).toString("latin1").split(" ");
  if (size === undefined) { at = end + 1; continue; }
  if (type === "blob" && Number(size) > 0) out[end + Number(size)] = 0x21;
  at = end + 1 + Number(size) + 1;
}
process.stdout.write(out);
process.stderr.write(real.stderr);
process.exitCode = real.status;
`);
  return wrapper;
}

test("a repository a test leaves is imported, and N1's commands on the copy answer as Git does", () => {
  const run = runSuite("plain");
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /pass 2/);
});

test("a native copy that answers otherwise than Git fails the test that left the repository", () => {
  const run = runSuite("plain", { CAUSET_CLI: alteredCli() });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stdout, /the native copy answers differently from its original/);
  assert.match(run.stdout, new RegExp(
    String.raw`cat-file --batch of \d+ objects from ${OBJECT_ID.source}: git answers ${OBJECT_ID.source} as ${OBJECT_ID.source} blob 10 "version 2\\n", cst ${OBJECT_ID.source} blob 10 "version 2!"`));
});

for (const shape of ["records", "legacy"]) {
  test(`N2's reads on the copy answer as Git and the Git-backed cst do on the original, which the comparison leaves unwritten (${shape})`, () => {
    const run = runSuite(shape);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /pass 2/);
  });
}

const marked = "(args, out) => Buffer.concat([Buffer.from('!'), out])";
for (const [command, shown, alter = marked] of [
  ["log", String.raw`git log of 1 from ${OBJECT_ID.source}`],
  // Only what `show` prints of the annotated tag `v1` is altered, so the
  // comparison must show the tag, not the commit it tags.
  ["show", String.raw`git show of 1 from ${OBJECT_ID.source}`, `(args, out) => out.toString("latin1").startsWith("tag v1\\n") ? (${marked})(args, out) : out`],
  ["branch", String.raw`git branch -a --format=[^\n]*?`],
  ["tag", String.raw`git tag --format=[^\n]*?`],
]) {
  test(`a native copy whose cst ${command} answers otherwise than Git fails the test that left the repository`, () => {
    const cli = rewritingCli({ when: `(args) => args[0] === ${JSON.stringify(command)}`, alter });
    const run = runSuite("plain", { CAUSET_CLI: cli });
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stdout, new RegExp(String.raw`${shown}: git answers .*, cst "!`), run.stdout);
  });
}

test("a native copy whose records answer otherwise than the Git-backed original's fails the test that left the repository", () => {
  const cli = rewritingCli({ when: "(args) => args[0] === 'receipts' && !process.env.GIT_DIR", alter: "() => Buffer.from('[]\\n')" });
  const run = runSuite("records", { CAUSET_CLI: cli });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stdout, /cst receipts --json: the copy leaves out \{[^\n]*"prov_nativekind0001"[^\n]*, which it does not report unused/);
});

test("a native copy whose names an undo leaves otherwise than the original's fails the test that left the repository", () => {
  // An undo that writes nothing leaves the probe's branch behind.
  const cli = rewritingCli({ when: "(args) => args[0] === 'op' && args[1] === 'undo'", skip: "Operation 000000000000.\n" });
  const run = runSuite("plain", { CAUSET_CLI: cli });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stdout, /git for-each-ref, after cst op undo: git answers .*, cst .*causet-native-kind-probe/);
});

test("a difference KNOWN_DIFFERENCES lists passes its test, hides no other, and fails the test once it no longer shows", () => {
  const listed = JSON.stringify([{ file: "kind.test.mjs", test: "a test that leaves a repository", problems: ["git log of 1 from"], issue: 1, reason: "a test of the list" }]);
  const marked = "(args, out) => Buffer.concat([Buffer.from('!'), out])";
  const known = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => args[0] === 'log'", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: listed });
  assert.equal(known.status, 0, known.stdout + known.stderr);
  const another = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => args[0] === 'log' || args[0] === 'tag'", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: listed });
  assert.notEqual(another.status, 0, another.stdout);
  assert.match(another.stdout, /git tag --format=[^\n]*?: git answers .*, cst "!/);
  assert.doesNotMatch(another.stdout, /git log of 1 from/);
  // An entry for another suite file hides nothing in this one.
  const elsewhere = JSON.stringify([{ file: "other.test.mjs", test: "a test that leaves a repository", problems: ["git log of 1 from"], issue: 1, reason: "a test of the list" }]);
  const unlisted = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => args[0] === 'log'", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: elsewhere });
  assert.notEqual(unlisted.status, 0, unlisted.stdout);
  assert.match(unlisted.stdout, /git log of 1 from [^\n]*: git answers .*, cst "!/);
  const gone = runSuite("plain", { CAUSET_KIND_KNOWN_DIFFERENCES: listed });
  assert.notEqual(gone.status, 0, gone.stdout);
  assert.match(gone.stdout, /KNOWN_DIFFERENCES lists "git log of 1 from" \(#1\), which this test no longer shows: remove it/);
});

test("a repository import refuses fails its test unless the mode lists the refusal with its reason", () => {
  const run = runSuite("shallow");
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stdout, /import refused, and REFUSALS does not list it: cst: .* is a shallow clone/);
});

test("outside the mode nothing is imported, so the same refusal fails nothing", () => {
  const run = runSuite("shallow", { CAUSET_KIND: "" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("a repository a later test changes is compared as it was left, through subtests and outside any test", () => {
  // Both repositories are still empty when a test first looks at them: one
  // made outside any test, one made by a test after its subtest. Only the
  // next test commits to them.
  const run = child(`
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
git(outside, "init", "-q", "-b", "main");
const ready = fs.mkdtempSync(path.join(os.tmpdir(), "ready-"));
git(ready, "init", "-q", "-b", "main");
commit(ready, "ready before any test\\n");
let fixture;

test("a test with a subtest, which then makes a fixture", async (t) => {
  await t.test("the subtest", () => {});
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-"));
  git(fixture, "init", "-q", "-b", "main");
});

test("a later test commits to both", () => {
  commit(outside, "made outside any test\\n");
  commit(fixture, "made by an earlier test\\n");
});
`, { CAUSET_CLI: alteredCli() });
  assert.notEqual(run.status, 0, run.stdout);
  for (const text of ["made outside any test", "made by an earlier test"]) {
    assert.match(run.stdout, new RegExp(String.raw`blob \d+ "${text}\\n", cst ${OBJECT_ID.source} blob \d+ "${text}!"`), `${text}: ${run.stdout}`);
  }
  // A test's subtest does not leave the test looking at the suite's own
  // directory: what was made outside any test is reported as such.
  assert.match(run.stdout, /kind\.test\.mjs › \(outside any test\) › [^\n]*ready-[^\n]*: cat-file --batch of \d+ objects from \S+: git answers \S+ as \S+ blob \d+ "ready before any test\\n"/);
});
