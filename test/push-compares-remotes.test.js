/**
 * What `cst push` compares before it writes to a remote (#578, ADR-0040's
 * amendment of 2026-12-27): this clone's notes and the remote's, by content
 * and whatever the ancestry says. What a fetch leaves out, and the refusal it
 * leads to, is in push-keeps-records.test.js, and a remote that is pushed to
 * elsewhere than it is fetched from in push-addresses.test.js.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { testEnv } from "../test-support/git-environment.js";
import {
  NOTES, AT_ONCE, identity, tryCst, git, cst, report, start, provenance, OTHER, container,
  setNote, note, ids, refs, short, feature, work, assertPushRefused, loseObject,
} from "../test-support/push-remotes.js";

test("a few small trees that stand for a million directories are refused", async () => {
  const at = await start();
  const hex = (count) => Array.from({ length: count }, (_, index) => index.toString(16).padStart(2, "0"));
  let tree = await git(at.hub, ["mktree"], "");
  for (const count of [16, 256, 256]) {
    tree = await git(at.hub, ["mktree"], hex(count).map((name) => `040000 tree ${tree}\t${name}\n`).join(""));
  }
  await git(at.hub, ["update-ref", NOTES, await git(at.hub, ["commit-tree", tree, "-m", "notes"])]);
  await git(at.top, ["clone", "-q", at.hub, at.two]);
  await cst(at.two, "init");
  const fetched = await tryCst(at.two, "fetch", "-q", "--json", "origin");
  assert.equal(fetched.status, 1, fetched.stdout);
  assert.equal(JSON.parse(fetched.stdout).error.code, "resource-bound-exceeded");
});

/** Make the hub's notes a parent of `two`'s, as an earlier build's fetch did whatever it left out. */
async function mergeAsBefore(at) {
  await git(at.two, ["fetch", "-q", "origin", `+${NOTES}:refs/earlier`]);
  const merge = await git(at.two, [
    "commit-tree", `${NOTES}^{tree}`, "-p", NOTES, "-p", "refs/earlier", "-m", "Merge causet records from origin",
  ]);
  await git(at.two, ["update-ref", NOTES, merge]);
}

test("a clone an earlier build marked as merged is compared by content", AT_ONCE, async (t) => {
  await Promise.all([
    t.test("a note nothing can read", async () => {
      const at = await start();
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await setNote(at.hub, at.a, "written by hand\n");
      await mergeAsBefore(at);
      await assertPushRefused(at, [short(at.a)]);
      const { leftOut } = await report(at.two, "fetch", "-q", "origin");
      assert.deepEqual(leftOut.map((item) => [item.commit, item.reason]), [[at.a, "malformed-record"]]);
    }),
    t.test("a note whose text this clone has lost", async () => {
      const at = await start();
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
      await mergeAsBefore(at);
      loseObject(path.join(at.two, ".git"), await git(at.hub, ["notes", "--ref=causet", "list", at.a]));
      await assertPushRefused(at, [short(at.a), "its text is not in this clone"]);
      fs.rmSync(at.two, { recursive: true, force: true, maxRetries: 5 });
    }),
    t.test("notes whose tree this clone has lost", async () => {
      const at = await start();
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
      await mergeAsBefore(at);
      loseObject(path.join(at.two, ".git"), await git(at.hub, ["rev-parse", `${NOTES}^{tree}`]));
      const before = await refs(at.hub);
      // What the hub would lose is not known, so nothing is sent.
      for (const flags of [["--dry-run"], []]) {
        const refused = await tryCst(at.two, "push", ...flags, "--json", "origin", "main");
        assert.equal(refused.status, 1, refused.stdout);
        const { error } = JSON.parse(refused.stdout);
        assert.equal(error.code, "malformed-input", error.message);
        assert.match(error.message, /A notes tree is missing or malformed/);
        assert.equal(await refs(at.hub), before);
      }
      fs.rmSync(at.two, { recursive: true, force: true, maxRetries: 5 });
    }),
    t.test("notes on other commits that make the same subtree", async () => {
      const at = await start();
      await cst(at.top, "clone", "-q", at.hub, at.two);
      const put = async (repo, directory) => {
        const blob = await git(repo, ["hash-object", "-w", "--stdin"], "written by hand\n");
        const leaf = await git(repo, ["mktree"], `100644 blob ${blob}\t${"0".repeat(at.a.length - 2)}\n`);
        const tree = await git(repo, ["mktree"], `040000 tree ${leaf}\t${directory}\n`);
        await git(repo, ["update-ref", NOTES, await git(repo, ["commit-tree", tree, "-m", directory])]);
      };
      await put(at.hub, "aa");
      await put(at.two, "bb");
      await mergeAsBefore(at);
      await assertPushRefused(at, ["aa0000000000"]);
    }),
    t.test("a record its fetch can take in now", async () => {
      const at = await start();
      const commit = await feature(at);
      await git(at.one, ["push", "-q", "origin", NOTES]);
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await mergeAsBefore(at);
      await assertPushRefused(at, [short(commit)]);
      await git(at.one, ["push", "-q", "origin", "feature"]);
      await cst(at.two, "fetch", "-q", "origin");
      assert.equal((await ids(at.two, commit)).length, 1);
      await cst(at.two, "push", "-q", "origin", "main");
      assert.equal((await ids(at.hub, commit)).length, 1);
    }),
  ]);
});

test("what was removed or edited here by hand is not removed from the hub by a push", AT_ONCE, async (t) => {
  await Promise.all([
    t.test("a removed note", async () => {
      const at = await start();
      await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await git(at.two, ["notes", "--ref=causet", "remove", at.a]);
      await assertPushRefused(at, [short(at.a), "prov_old", `cst git push origin ${NOTES}`]);
      await cst(at.two, "git", "push", "-q", "origin", NOTES);
      assert.equal(await note(at.hub, at.a), null, "Git's own push removes it on purpose");
      await cst(at.two, "push", "-q", "origin", "main");
    }),
    ...[["--keep-local", OTHER], ["--replace-local", {}]].map(([outcome, kept]) =>
      t.test(`an edited record, which a fetch then parks, disposed with ${outcome}`, async () => {
        const at = await start();
        await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
        await cst(at.top, "clone", "-q", at.hub, at.two);
        await setNote(at.two, at.a, container([provenance(at.a, "old", OTHER)]));
        await assertPushRefused(at, [short(at.a), "prov_old", "says something else"]);
        const fetched = await report(at.two, "fetch", "-q", "origin");
        assert.equal(fetched.import.summary.parkRecords, 1);
        assert.deepEqual(fetched.leftOut, [], "a parked record is counted as parked");
        assert.equal(fetched.merged.notes, "unchanged");
        await cst(at.two, "metadata", "dispose", "prov_old", outcome, "--reason", "edited here");
        await cst(at.two, "push", "-q", "origin", "main");
        assert.deepEqual(JSON.parse(await note(at.hub, at.a)).records, [provenance(at.a, "old", kept)]);
      })),
  ]);
});

test("a rejected record is not removed from the hub once the record kept instead of it is gone", async () => {
  const at = await start();
  await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
  await cst(at.top, "clone", "-q", at.hub, at.two);
  await setNote(at.two, at.a, container([provenance(at.a, "old", OTHER)]));
  await cst(at.two, "fetch", "-q", "origin");
  await cst(at.two, "metadata", "dispose", "prov_old", "--keep-local", "--reason", "edited here");
  await git(at.two, ["notes", "--ref=causet", "remove", at.a]);
  await work(at.two);
  await assertPushRefused(at, [short(at.a), "prov_old"]);
  assert.deepEqual(JSON.parse(await note(at.hub, at.a)).records, [provenance(at.a, "old")]);
});

test("a dry run refuses where the push would park a conflict", async () => {
  const at = await start();
  await setNote(at.hub, at.a, container([provenance(at.a, "same")]));
  await cst(at.top, "clone", "-q", at.hub, at.two);
  await setNote(at.hub, at.a, container([provenance(at.a, "same", OTHER)]));
  const here = await refs(at.two, "refs/heads", "refs/notes", "refs/causet");
  const refused = await tryCst(at.two, "push", "--dry-run", "--json", "origin", "main");
  assert.equal(refused.status, 1);
  const { error } = JSON.parse(refused.stdout);
  assert.equal(error.code, "conflict-blocked");
  assert.match(error.message, /1 record\(s\).*cst metadata dispose/);
  assert.equal(await refs(at.two, "refs/heads", "refs/notes", "refs/causet"), here, "nothing is parked by a dry run");
});

test("a dry run passes where the push would take the hub's records in first", async () => {
  const at = await start();
  await cst(at.top, "clone", "-q", at.hub, at.two);
  await work(at.two);
  await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
  await cst(at.two, "push", "-q", "--dry-run", "origin", "main");
  await cst(at.two, "push", "-q", "origin", "main");
  assert.deepEqual(await ids(at.hub, at.a), ["prov_old"]);
});

test("a push that loses a race compares with the notes that won it", AT_ONCE, async (t) => {
  // The hub's update hook moves its own notes once, after the push has read
  // them and before its update lands.
  const race = async (text) => {
    const at = await start();
    await cst(at.top, "clone", "-q", at.hub, at.two);
    await work(at.two);
    await cst(at.two, "push", "-q", "origin", "main");
    await setNote(at.two, at.b, container([provenance(at.b, "mine")]));
    const settled = await git(at.hub, ["rev-parse", NOTES]);
    await setNote(at.hub, at.a, text(at.a));
    fs.writeFileSync(path.join(at.hub, "winner"), await git(at.hub, ["rev-parse", NOTES]));
    await git(at.hub, ["update-ref", NOTES, settled]);
    const hook = path.join(at.hub, "hooks", "update");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\nif [ -f winner ]; then\n  git update-ref ${NOTES} "$(cat winner)" && rm winner\nfi\n`, { mode: 0o755 });
    return at;
  };
  await Promise.all([
    t.test("and refuses when it cannot read them", async () => {
      const at = await race(() => "written by hand\n");
      const refused = await tryCst(at.two, "push", "--json", "origin", "main");
      assert.equal(fs.existsSync(path.join(at.hub, "winner")), false, "the hub's notes moved during the push");
      assert.equal(refused.status, 1, refused.stdout);
      const { error } = JSON.parse(refused.stdout);
      assert.equal(error.code, "conflict-blocked", error.message);
      assert.ok(error.message.includes(short(at.a)));
      assert.equal(await note(at.hub, at.a), "written by hand\n");
      assert.equal(await note(at.hub, at.b), null);
    }),
    t.test("and goes on when it takes them in", async () => {
      const at = await race((a) => container([provenance(a, "theirs")]));
      await cst(at.two, "push", "-q", "origin", "main");
      assert.equal(fs.existsSync(path.join(at.hub, "winner")), false, "the hub's notes moved during the push");
      assert.deepEqual(await ids(at.hub, at.a), ["prov_theirs"]);
      assert.deepEqual(await ids(at.hub, at.b), ["prov_mine"]);
    }),
  ]);
});

/** Rewrite the hub's notes so each path spreads over a directory. */
async function fanOut(hub) {
  const entries = (await git(hub, ["ls-tree", "-r", NOTES])).split("\n").map((line) => line.split(/[ \t]/));
  const index = path.join(hub, "fanout-index");
  const env = { ...testEnv(identity), GIT_INDEX_FILE: index };
  const plumb = (args, input) => new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: hub, env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (part) => { out += part; });
    child.on("close", (status) => (status === 0 ? resolve(out.trim()) : reject(new Error(`git ${args.join(" ")}`))));
    child.stdin.end(input);
  });
  await plumb(["update-index", "--add", "--index-info"], entries.map(([mode, , oid, name]) => {
    const flat = name.replaceAll("/", "");
    return `${mode} ${oid}\t${flat.slice(0, 2)}/${flat.slice(2)}\n`;
  }).join(""));
  const tree = await plumb(["write-tree"], "");
  fs.rmSync(index);
  await git(hub, ["update-ref", NOTES, await git(hub, ["commit-tree", tree, "-p", NOTES, "-m", "fan out"])]);
}

test("a push goes on where it removes nothing of the hub's", AT_ONCE, async (t) => {
  await Promise.all([
    t.test("over another fan-out and the former container name", async () => {
      const at = await start();
      await setNote(at.hub, at.a, container([provenance(at.a, "former", { schema: "vcs-lab.provenance/v1" })], { schema: "vcs-lab.note/v1" }));
      await cst(at.top, "clone", "-q", at.hub, at.two);
      const three = path.join(at.top, "three");
      await cst(at.top, "clone", "-q", at.hub, three);
      // As cst rewrites a note: the former records, in the present container.
      const [former] = JSON.parse(await note(at.two, at.a)).records;
      await setNote(at.two, at.a, container([former, provenance(at.a, "two")]));
      await cst(at.two, "push", "-q", "origin", "main:two");
      await fanOut(at.hub);
      await cst(three, "provenance", "declare", at.b, "--generated-by", "example-three");
      await cst(three, "push", "-q", "origin", "main:three");
      await work(at.two);
      await cst(at.two, "push", "-q", "origin", "main:two");
      assert.deepEqual(await ids(at.hub, at.a), ["prov_former", "prov_two"]);
      assert.equal((await ids(at.hub, at.b)).length, 1);
      assert.equal((await ids(at.hub, await git(at.two, ["rev-parse", "main"]))).length, 1);
    }),
    t.test("over a note with nothing in it", async () => {
      const at = await start();
      await setNote(at.hub, at.a, " \n");
      await setNote(at.hub, at.b, container([]));
      const cloned = await report(at.top, "clone", "-q", at.hub, at.two);
      assert.deepEqual(cloned.leftOut, []);
      await work(at.two);
      await cst(at.two, "push", "-q", "origin", "main");
    }),
    t.test("over a note no clone can read, from a clone with no notes to push", async () => {
      const at = await start();
      await setNote(at.hub, at.a, "written by hand\n");
      const cloned = await cst(at.top, "clone", "-q", at.hub, at.two);
      assert.match(cloned.stderr, /1 left out: the note on [0-9a-f]{12} \(not a record container\)/);
      await git(at.two, ["commit", "-q", "--allow-empty", "-m", "by Git"]);
      const pushed = await report(at.two, "push", "-q", "origin", "main");
      assert.deepEqual(pushed.fetched, [], "there is nothing to compare, so nothing to fetch");
      assert.equal(await note(at.hub, at.a), "written by hand\n");
      assert.equal(await git(at.hub, ["rev-parse", "main"]), await git(at.two, ["rev-parse", "main"]));
    }),
    t.test("over such a note when only the retention refs are to be merged", async () => {
      const at = await start();
      const retention = "refs/causet/retention";
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await git(at.two, ["update-ref", "-d", NOTES]);
      await cst(at.two, "push", "-q", "origin", "main");
      await setNote(at.hub, at.a, "written by hand\n");
      const ahead = await git(at.hub, ["commit-tree", `${retention}^{tree}`, "-p", retention, "-m", "another clone's"]);
      await git(at.hub, ["update-ref", retention, ahead]);
      await git(at.two, ["commit", "-q", "--allow-empty", "-m", "by Git"]);
      const pushed = await report(at.two, "push", "-q", "origin", "main");
      assert.deepEqual([pushed.fetched.length, pushed.attempts], [1, 1]);
      assert.equal(await note(at.hub, at.a), "written by hand\n");
      assert.equal(await git(at.hub, ["rev-parse", "main"]), await git(at.two, ["rev-parse", "main"]));
    }),
    t.test("over a note no clone can read that this one carries as it is", async () => {
      const at = await start();
      const later = container([provenance(at.a, "old")], { schema: "causet.note/v9" });
      await setNote(at.hub, at.a, later);
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await git(at.two, ["fetch", "-q", "origin", `${NOTES}:${NOTES}`]);
      await work(at.two);
      await cst(at.two, "push", "-q", "origin", "main");
      assert.equal(await note(at.hub, at.a), later);
      assert.equal((await ids(at.hub, await git(at.two, ["rev-parse", "main"]))).length, 1);
    }),
    t.test("over a record rejected for a copy this clone has on another commit", async () => {
      const at = await start();
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await setNote(at.two, at.b, container([provenance(at.b, "same", OTHER)]));
      await setNote(at.hub, at.a, container([provenance(at.a, "same")]));
      assert.equal((await report(at.two, "fetch", "-q", "origin")).import.summary.parkRecords, 1);
      await cst(at.two, "metadata", "dispose", "prov_same", "--keep-local", "--reason", "the one on b");
      await cst(at.two, "push", "-q", "origin", "main");
      assert.deepEqual([await note(at.hub, at.a), await ids(at.hub, at.b)], [null, ["prov_same"]]);
    }),
    t.test("over text a declaration kept as a record", async () => {
      const at = await start();
      await setNote(at.hub, at.a, "written by hand\n");
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await git(at.two, ["fetch", "-q", "origin", `${NOTES}:${NOTES}`]);
      await cst(at.two, "provenance", "declare", at.a, "--generated-by", "example-two");
      await cst(at.two, "push", "-q", "origin", "main");
      const { records } = JSON.parse(await note(at.hub, at.a));
      assert.deepEqual(records[0], { type: "legacy-note", text: "written by hand" });
      assert.equal(records.length, 2);
    }),
  ]);
});
