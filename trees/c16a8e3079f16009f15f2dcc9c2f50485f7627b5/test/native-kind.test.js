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
import { withoutParkedFacts } from "../test-support/native-kind.js";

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
  // Keep the fixture's default independent of a timed outer suite.
  if (!env.CAUSET_KIND_TIMING) delete childEnv.CAUSET_KIND_TIMING;
  const run = spawnSync(process.execPath, ["--test", suite], { cwd: root, env: childEnv, encoding: "utf8" });
  if (!env.CAUSET_KIND_TIMING) assert.doesNotMatch(run.stdout, /native-kind timing/);
  return run;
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
 * it runs nothing and prints `skip`; and with `status`, it exits so.
 */
function rewritingCli({ when, alter = "(args, out) => out", skip, status }) {
  const wrapper = path.join(scratch(), "rewriting-cst.mjs");
  const real = JSON.stringify(selectedCli ?? builtCli);
  fs.writeFileSync(wrapper, `
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const args = process.argv.slice(2);
const matches = (${when})(args);
const status = ${JSON.stringify(status ?? null)};
if (matches && ${JSON.stringify(skip ?? null)} !== null) {
  process.stdout.write(${JSON.stringify(skip ?? "")});
  if (status !== null) process.exitCode = status;
} else {
  const input = args.includes("--batch") ? fs.readFileSync(0) : undefined;
  const real = spawnSync(${real}, args, { encoding: "buffer", input, maxBuffer: 1 << 28 });
  process.stdout.write(matches ? (${alter})(args, Buffer.from(real.stdout)) : real.stdout);
  process.stderr.write(real.stderr);
  process.exitCode = matches && status !== null ? status : real.status;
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

function timingReport(run) {
  const reports = [...run.stdout.matchAll(/native-kind timing (\{.*\})/g)];
  assert.equal(reports.length, 1, run.stdout);
  return JSON.parse(reports[0][1]);
}

test("a repository a test leaves is imported, and N1's commands on the copy answer as Git does", () => {
  const run = runSuite("plain", { CAUSET_KIND_TIMING: "1" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /pass 2/);
  const { file, totalMs, phases } = timingReport(run);
  assert.equal(file, "kind.test.mjs");
  // One import, four ref queries, two distinct tips and one object batch.
  assert.equal(phases.import.cst, 1);
  assert.equal(phases.verify.cst, 1);
  assert.equal(phases.refs.cst, 4);
  assert.equal(phases.trees.cst, 2);
  assert.equal(phases.trees.git, 2);
  assert.equal(phases.objects.git, 2);
  assert.equal(phases.objects.cst, 1);
  assert.ok(phases.discovery.git > 0);
  assert.ok(phases.history.cst > 0);
  assert.ok(phases.records.git > 0);
  assert.ok(phases.undo.cst > 0);
  for (const phase of Object.values(phases)) {
    assert.ok(totalMs >= phase.ms);
    assert.ok(phase.ms >= phase.gitMs && phase.ms >= phase.cstMs);
    if (phase.git) assert.ok(phase.gitMs > 0);
    if (phase.cst) assert.ok(phase.cstMs > 0);
  }
});

test("a native copy that answers otherwise than Git fails the test that left the repository", () => {
  const run = runSuite("plain", { CAUSET_CLI: alteredCli() });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stdout, /the native copy answers differently from its original/);
  assert.match(run.stdout, new RegExp(
    String.raw`cat-file --batch of \d+ objects from ${OBJECT_ID.source}: git answers ${OBJECT_ID.source} as ${OBJECT_ID.source} blob 10 "version 2\\n", cst ${OBJECT_ID.source} blob 10 "version 2!"`));
});

test("profiling preserves an import refusal when its measurements are missing or incomplete", () => {
  for (const partial of [null, "{", '{"phases":{}}', '{"phases":{"source":{"seconds":0},"open":null}}',
    '{"phases":{"source":{"seconds":-1}}}']) {
    const cli = rewritingCli({
      when: `(args) => {
        if (args[0] !== "import") return false;
        const report = ${JSON.stringify(partial)};
        if (report) fs.writeFileSync(process.env.CAUSET_TEST_IMPORT_REPORT, report);
        return true;
      }`,
      skip: "", status: 1,
    });
    const run = runSuite("plain", { CAUSET_CLI: cli, CAUSET_KIND_TIMING: "1" });
    assert.notEqual(run.status, 0);
    assert.match(run.stdout, /import refused, and REFUSALS does not list it/);
    const { imports } = timingReport(run);
    assert.equal(imports.unavailable, 1);
    assert.equal(imports.trace.unavailable, 1);
    assert.deepEqual(imports.phases, {});
  }
});

test("profiling reports import phases and nested Git launches separately from direct commands", () => {
  const run = runSuite("records", { CAUSET_KIND_TIMING: "1" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { phases, imports, records } = timingReport(run);
  assert.equal(phases.import.git, 0);
  assert.equal(imports.unavailable, 0);
  for (const phase of ["source", "open", "reach", "walk", "content", "metadata"]) {
    assert.equal(imports.phases[phase].count, 1);
    assert.ok(imports.phases[phase].ms >= 0);
  }
  for (const row of [imports, records.gitBacked["metadata validate"]]) {
    assert.ok(row.trace.starts > 0);
    assert.ok(row.trace.commands["rev-parse"].starts > 0);
    assert.ok(Object.values(row.trace.commands).every((item) => item.calls >= item.starts));
    assert.ok(row.trace.ms >= 0);
    assert.equal(row.trace.unavailable, 0);
  }
  assert.equal(records.native["metadata validate"].trace, undefined);
});

test("profiling separates scratch preparation and each backend's record commands", () => {
  const run = runSuite("records", { CAUSET_KIND_TIMING: "1" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { phases, records } = timingReport(run);
  assert.equal(records.prepare.count, 1);
  assert.equal(records.prepare.git, phases.records.git - 1); // One record-ref discovery.
  assert.equal(records.prepare.cst, 0); // No migration.
  assert.ok(records.prepare.gitMs > 0);
  assert.ok(records.prepare.ms > 0);
  assert.equal(phases.records.cst, 8);
  let elapsed = records.prepare.ms;
  for (const backend of [records.gitBacked, records.native]) {
    for (const command of ["metadata validate", "metadata status", "receipts", "provenance"]) {
      assert.equal(backend[command].count, 1);
      assert.ok(backend[command].ms > 0);
      elapsed += backend[command].ms;
    }
  }
  assert.ok(elapsed <= phases.records.ms);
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

// The reads with no original need only answer, without Git, in JSON.
for (const [command, shown] of [
  ["log", String.raw`cst log --json of 1 from ${OBJECT_ID.source}`],
  ["branch", "cst branch --json"],
  ["show", String.raw`cst show --json of 1 from ${OBJECT_ID.source}`],
]) {
  const when = `(args) => args[0] === ${JSON.stringify(command)} && args.includes("--json")`;
  test(`a native copy whose cst ${command} --json prints no JSON fails the test that left the repository`, () => {
    const run = runSuite("plain", { CAUSET_CLI: rewritingCli({ when, alter: "() => Buffer.from('not json\\n')" }) });
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stdout, new RegExp(String.raw`${shown} prints no JSON: "not json`), run.stdout);
  });

  test(`a native copy whose cst ${command} --json fails fails the test that left the repository`, () => {
    const run = runSuite("plain", { CAUSET_CLI: rewritingCli({ when, status: 3 }) });
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stdout, new RegExp(String.raw`${shown} exits 3`), run.stdout);
  });
}

/**
 * A CLI whose copy-side record read `command` (its first arguments, such as
 * `["metadata", "status"]`) is rewritten as `rewrite` says (`rewritingCli`'s
 * `alter` or `status`) once `cst op restore` has run: the restore did not
 * bring the facts' heads back.
 */
function afterRestoreCli(command, rewrite) {
  const marker = path.join(scratch(), "restored");
  return rewritingCli({
    when: `(args) => {
      if (args[0] === "op" && args[1] === "restore") fs.writeFileSync(${JSON.stringify(marker)}, "");
      return ${JSON.stringify(command)}.every((arg, at) => args[at] === arg) && !process.env.GIT_DIR && fs.existsSync(${JSON.stringify(marker)});
    }`,
    ...rewrite,
  });
}

const oneByteMore = { alter: "(args, out) => Buffer.concat([out, Buffer.from(' ')])" };

test("a native copy whose records read otherwise after cst op restore than before the probe fails the test that left the repository", () => {
  // Each read the restore must leave alike, printing one byte more after it.
  for (const command of [["metadata", "validate"], ["receipts"]]) {
    const printed = runSuite("plain", { CAUSET_CLI: afterRestoreCli(command, oneByteMore) });
    assert.notEqual(printed.status, 0, printed.stdout);
    assert.match(printed.stdout, new RegExp(String.raw`cst ${command.join(" ")} --json, after cst op restore: prints .* before the probe and .* after`), printed.stdout);
    assert.doesNotMatch(printed.stdout, /cst metadata status --json, after cst op restore/);
  }
  // A read that prints the same but exits otherwise.
  const exited = runSuite("plain", { CAUSET_CLI: afterRestoreCli(["metadata", "status"], { status: 1 }) });
  assert.notEqual(exited.status, 0, exited.stdout);
  assert.match(exited.stdout, /cst metadata status --json, after cst op restore: exits 0 before the probe and 1 after/);
});

/** A failure envelope, as cst prints one for `code`. */
const envelope = (code) => `${JSON.stringify({ schema: "causet.error/v1", code, message: "x", details: "", exitCode: 1 })}\n`;

test("two refusals of a record read agree only when their failure envelopes have the same code", () => {
  // Both sides' `receipts` refuse: the original's runs with GIT_DIR set.
  const refusing = (copy, original = envelope("refused-here")) => rewritingCli({
    when: "(args) => args[0] === 'receipts'",
    alter: `() => Buffer.from(process.env.GIT_DIR ? ${JSON.stringify(original)} : ${JSON.stringify(copy)})`,
    status: 1,
  });
  const same = runSuite("records", { CAUSET_CLI: refusing(envelope("refused-here")) });
  assert.equal(same.status, 0, same.stdout + same.stderr);
  const other = runSuite("records", { CAUSET_CLI: refusing(envelope("refused-there")) });
  assert.notEqual(other.status, 0, other.stdout);
  assert.match(other.stdout, /cst receipts --json: both refuse, the original exiting 1 with code refused-here, the copy 1 with code refused-there/);
  const none = runSuite("records", { CAUSET_CLI: refusing("not an envelope\n") });
  assert.notEqual(none.status, 0, none.stdout);
  assert.match(none.stdout, /cst receipts --json: both refuse, the original exiting 1 with code refused-here, the copy 1 with no envelope/);
  // Two refusals that print no envelope at all do not agree either.
  const neither = runSuite("records", { CAUSET_CLI: refusing("not an envelope\n", "nor this\n") });
  assert.notEqual(neither.status, 0, neither.stdout);
  assert.match(neither.stdout, /cst receipts --json: both refuse, the original exiting 1 with no envelope, the copy 1 with no envelope/);
});

/**
 * A copy's metadata report holding one record parked by `reason` and, for
 * reason `02`, `cause` (each left out when undefined), as the native
 * repository reports it: unused, with a `parked-fact` warning.
 */
function parkedReport(reason, cause) {
  return {
    summary: { warnings: 1, acceptedPortableRecords: 0, quarantinedPortableRecords: 1 },
    scopes: { sharedPortable: { notes: { acceptedCount: 0, quarantinedCount: 1, records: [{ attachment: "a1", id: "prov_parked", valid: false, diagnostics: ["parked-fact"] }] } } },
    diagnostics: [{
      code: "parked-fact", severity: "warning", subject: "prov_parked", attachment: "a1",
      ...(reason === undefined ? {} : { reason }), ...(cause === undefined ? {} : { cause }),
    }],
  };
}

test("only a repeated copy, or a record parked as outside the canonical profile, is put back as the original reports it", () => {
  for (const [reason, cause] of [["03", undefined], ["02", "non-canonical"]]) {
    const label = `${reason} ${cause}`;
    const report = withoutParkedFacts(parkedReport(reason, cause));
    assert.deepEqual(report.scopes.sharedPortable.notes.records[0], { attachment: "a1", id: "prov_parked", valid: true, diagnostics: [] }, label);
    assert.deepEqual(report.summary, { warnings: 0, acceptedPortableRecords: 1, quarantinedPortableRecords: 0 }, label);
    assert.deepEqual(report.diagnostics, [], label);
  }
  // A missing object means the store lacks what Git holds, an import bug; a
  // reason-02 warning with no cause, or another one, is a difference too.
  for (const [reason, cause] of [["02", "missing-object"], ["02", "invalid"], ["02", undefined], ["01", undefined], ["04", undefined], [undefined, undefined]]) {
    assert.deepEqual(withoutParkedFacts(parkedReport(reason, cause)), parkedReport(reason, cause), `${reason} ${cause}`);
  }
});

test("a difference KNOWN_DIFFERENCES lists passes its test, hides no other, and fails the test once it no longer shows", () => {
  const listed = JSON.stringify([{ file: "kind.test.mjs", test: "a test that leaves a repository", problems: ["git log of 1 from"], issue: 1, reason: "a test of the list" }]);
  const marked = "(args, out) => Buffer.concat([Buffer.from('!'), out])";
  const known = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => args[0] === 'log' && !args.includes('--json')", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: listed });
  assert.equal(known.status, 0, known.stdout + known.stderr);
  const another = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => (args[0] === 'log' && !args.includes('--json')) || args[0] === 'tag'", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: listed });
  assert.notEqual(another.status, 0, another.stdout);
  assert.match(another.stdout, /git tag --format=[^\n]*?: git answers .*, cst "!/);
  assert.doesNotMatch(another.stdout, /git log of 1 from/);
  // An entry for another suite file hides nothing in this one.
  const elsewhere = JSON.stringify([{ file: "other.test.mjs", test: "a test that leaves a repository", problems: ["git log of 1 from"], issue: 1, reason: "a test of the list" }]);
  const unlisted = runSuite("plain", { CAUSET_CLI: rewritingCli({ when: "(args) => args[0] === 'log' && !args.includes('--json')", alter: marked }), CAUSET_KIND_KNOWN_DIFFERENCES: elsewhere });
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
