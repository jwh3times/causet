/**
 * A bare hub and clones of it, for the suites that check what `cst push`
 * leaves on a remote (#578): push-keeps-records, push-compares-remotes and
 * push-addresses. They are three files because the native-kind mode runs the
 * cases of a file one by one (`AT_ONCE`).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { cstCommand, cstPrefix } from "./cst-command.js";
import { testEnv } from "./git-environment.js";
import { nativeKind } from "./native-kind.js";

export const NOTES = "refs/notes/causet";
// The native-kind mode finds the repositories of a test by the one temporary
// directory the process has at the time, so there the cases go one by one.
export const AT_ONCE = { concurrency: nativeKind ? 1 : 4 };

const created = [];
after(() => {
  for (const directory of created) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

export const identity = {
  GIT_AUTHOR_NAME: "A U Thor",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "C O Mitter",
  GIT_COMMITTER_EMAIL: "committer@example.com",
};

/** `input` is text or bytes. */
export function run(program, args, cwd, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env: testEnv(identity) });
    const out = [];
    const err = [];
    child.stdout.on("data", (part) => out.push(part));
    child.stderr.on("data", (part) => err.push(part));
    child.on("error", reject);
    child.on("close", (status) => resolve({
      status, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"),
    }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export const tryGit = (cwd, ...args) => run("git", args, cwd);
export const tryCst = (cwd, ...args) => run(cstCommand, [...cstPrefix(), ...args], cwd);

export async function git(cwd, args, input) {
  const result = await run("git", args, cwd, input);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export async function cst(cwd, ...args) {
  const result = await tryCst(cwd, ...args);
  assert.equal(result.status, 0, `cst ${args.join(" ")}: ${result.stdout}${result.stderr}`);
  return result;
}

/** The report of the one remote a command reached. */
export const report = async (cwd, ...args) => JSON.parse((await cst(cwd, ...args, "--json")).stdout).records[0];

/** A hub holding commits `a` and `b` on main, and `one`, a clone of it. */
export async function start() {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "causet-push-")));
  created.push(top);
  const one = path.join(top, "one");
  const hub = path.join(top, "hub.git");
  await git(top, ["init", "-q", "-b", "main", one]);
  for (const subject of ["a", "b"]) {
    await git(one, ["commit", "-q", "--allow-empty", "-m", subject]);
  }
  await git(top, ["clone", "-q", "--bare", one, hub]);
  await git(one, ["remote", "add", "origin", hub]);
  await git(one, ["fetch", "-q", "origin"]);
  const [b, a] = (await git(one, ["rev-list", "main"])).split("\n");
  return { top, one, hub, a, b, two: path.join(top, "two") };
}

export const provenance = (commit, id, extra = {}) => ({
  schema: "causet.provenance/v1", type: "provenance", id: `prov_${id}`, commit, changeId: null,
  actors: [{ role: "authored", actor: "A U Thor <author@example.com>" }],
  origin: "declared", carriedFrom: [], createdAt: "2005-04-07T22:13:13.000Z", ...extra,
});
export const LATER = { schema: "causet.provenance/v9" };
export const OTHER = { createdAt: "2006-04-07T22:13:13.000Z" };
export const container = (records, extra = {}) =>
  `${JSON.stringify({ schema: "causet.note/v1", records, ...extra }, null, 2)}\n`;

/** Write `text` as the note on `commit`, as someone with Git alone would. */
export async function setNote(repo, commit, text) {
  const blob = await git(repo, ["hash-object", "-w", "--stdin"], text);
  await git(repo, ["notes", "--ref=causet", "add", "-f", "-C", blob, commit]);
}

/** The note on `commit`, or null. */
export async function note(repo, commit) {
  const shown = await tryGit(repo, "notes", "--ref=causet", "show", commit);
  return shown.status === 0 ? shown.stdout : null;
}
export const ids = async (repo, commit) => JSON.parse(await note(repo, commit)).records.map((record) => record.id);

export const refs = (repo, ...prefixes) => git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", ...prefixes]);
export const short = (commit) => commit.slice(0, 12);

/** A commit of `one`'s on a branch the hub does not have yet, with provenance. */
export async function feature(at) {
  await git(at.one, ["switch", "-q", "-c", "feature"]);
  fs.writeFileSync(path.join(at.one, "feature.txt"), "feature\n");
  await git(at.one, ["add", "-A"]);
  await cst(at.one, "commit", "-m", "feature work", "--generated-by", "example-model");
  return git(at.one, ["rev-parse", "HEAD"]);
}

/** Commit something in `repo` for its next push to carry. */
export async function work(repo, name = "work") {
  fs.writeFileSync(path.join(repo, `${name}.txt`), `${name}\n`);
  await git(repo, ["add", "-A"]);
  await cst(repo, "commit", "-m", name, "--generated-by", "example-model");
}

/**
 * Every push from `at.two` that would carry the notes is refused, says what
 * it would have removed, and leaves the hub as it was. Gives the message.
 */
export async function assertPushRefused(at, named) {
  let said;
  const before = await refs(at.hub);
  const here = await refs(at.two, "refs/heads", "refs/notes", "refs/causet");
  // The dry run first, so that it meets the hub as the last fetch left it.
  for (const flags of [["--dry-run"], []]) {
    const refused = await tryCst(at.two, "push", ...flags, "--json", "origin", "main");
    assert.equal(refused.status, 1, `push ${flags.join(" ")}: ${refused.stdout}${refused.stderr}`);
    const { error } = JSON.parse(refused.stdout);
    assert.equal(error.code, "conflict-blocked", error.message);
    for (const text of named) {
      assert.ok(error.message.includes(text), `the refusal names ${text}: ${error.message}`);
    }
    assert.match(error.message, /--no-records/);
    said = error.message;
    assert.equal(await refs(at.hub), before, "the hub is as it was, its branches too");
    if (flags.length > 0) {
      assert.equal(await refs(at.two, "refs/heads", "refs/notes", "refs/causet"), here, "a dry run changes nothing here");
    }
  }
  return said;
}

/** Take a loose object out of a repository's store, as damage would. */
export function loseObject(gitDirectory, oid) {
  fs.rmSync(path.join(gitDirectory, "objects", oid.slice(0, 2), oid.slice(2)));
}

export async function assertBranchGoesWithoutRecords(at) {
  await cst(at.two, "push", "-q", "--no-records", "origin", "main");
  assert.equal(await git(at.hub, ["rev-parse", "main"]), await git(at.two, ["rev-parse", "main"]));
}
