/**
 * `cst push` removes nothing from a remote that this clone lacks (#578,
 * ADR-0040's amendment of 2026-12-27). A fetch that leaves a note or a record
 * out says which and why, and does not make the remote's notes a parent of
 * this clone's; a push refuses, before it sends anything, when it would take
 * something of the remote's away. What it compares, and where, is in
 * push-compares-remotes.test.js.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { registry } from "../test-support/model-probe.js";
import {
  NOTES, AT_ONCE, tryGit, tryCst, git, cst, report, start, provenance, LATER, OTHER, container,
  setNote, note, ids, short, feature, work, assertPushRefused,
  assertBranchGoesWithoutRecords,
} from "../test-support/push-remotes.js";

const { noteContainerBytes, noteContainerRecords } = registry().bounds;

/** What a clone leaves out of commit `a`'s note, and what it takes in; `atOnce` also pushes before any work. */
const LEFT_OUT = {
  "a note that is not JSON": {
    remote: () => "written by hand\n",
    leftOut: [[null, "malformed-record"]],
  },
  "a note of a later container version": {
    remote: (a) => container([provenance(a, "old")], { schema: "causet.note/v9" }),
    leftOut: [[null, "unknown-schema"]],
  },
  "a note over the record bound": {
    remote: (a) => container(Array.from({ length: noteContainerRecords + 1 }, (_, index) => provenance(a, `n${index}`))),
    leftOut: [[null, "oversize-record"]],
  },
  "a note padded over the byte bound": {
    remote: (a) => container([provenance(a, "old")]).padEnd(noteContainerBytes + 1),
    leftOut: [[null, "oversize-record"]],
  },
  "a record of a later version beside a readable one": {
    // Twice, and named once.
    remote: (a) => container([provenance(a, "old"), provenance(a, "later", LATER), provenance(a, "later", LATER)]),
    leftOut: [["prov_later", "unknown-schema"]],
    taken: ["prov_old"],
    atOnce: true,
  },
  "a record with bytes that are not UTF-8, which a rewrite would change": {
    remote: (a) => Buffer.from(container([provenance(a, "old", { summary: "J\u00f6rg" })]), "latin1"),
    leftOut: [[null, "malformed-record"]],
    taken: ["prov_old"],
  },
  "one identifier naming two records": {
    remote: (a) => container([provenance(a, "twice"), provenance(a, "twice", OTHER), provenance(a, "fine")]),
    leftOut: [["prov_twice", "record-id-conflict"], ["prov_twice", "record-id-conflict"]],
    taken: ["prov_fine"],
  },
  "a container with a member beside its records": {
    remote: (a) => container([provenance(a, "old")], { other: "kept" }),
    leftOut: [[null, "unknown-member"]],
    taken: ["prov_old"],
  },
  "an unreadable note where this clone has a readable one": {
    remote: () => "written by hand\n",
    local: (a) => container([provenance(a, "here")]),
    leftOut: [[null, "malformed-record"]],
    taken: ["prov_here"],
  },
};

test("a push refuses to remove what the clone left out, and says what", AT_ONCE, async (t) => {
  await Promise.all(Object.entries(LEFT_OUT).map(([name, { remote, local, leftOut, taken, atOnce }]) =>
    t.test(name, async () => {
      const at = await start();
      if (local) {
        await cst(at.top, "clone", "-q", at.hub, at.two);
        await setNote(at.two, at.a, local(at.a));
      }
      await setNote(at.hub, at.a, remote(at.a));
      const inHub = await note(at.hub, at.a);
      const taking = local ? [at.two, "fetch", "-q", "origin"] : [at.top, "clone", "-q", at.hub, at.two];
      const fetched = await report(...taking);
      assert.deepEqual(
        fetched.leftOut.map((item) => [item.commit, item.record, item.reason]),
        leftOut.map(([record, reason]) => [at.a, record, reason]),
      );
      assert.ok(fetched.leftOut.every((item) => item.message.length > 0), "each says why to a person");
      assert.equal(fetched.excluded, leftOut.length);
      assert.equal(fetched.merged.notes, "unchanged", "the hub's notes are not marked as merged");
      assert.deepEqual(taken ? await ids(at.two, at.a) : await note(at.two, at.a), taken ?? null);

      // A clone alone is enough: nothing was recorded here yet.
      if (atOnce) {
        await assertPushRefused(at, [short(at.a)]);
      }
      await work(at.two);
      const said = await assertPushRefused(at, [short(at.a), ...leftOut.flatMap(([record]) => record ?? [])]);
      if (said.includes("for everyone")) {
        assert.ok(said.includes(` remove ${at.a}'`), `the command names the note once: ${said}`);
      }
      const plain = await tryGit(at.two, "push", "origin", NOTES);
      assert.notEqual(plain.status, 0, "Git's own push of the notes is no fast-forward");
      assert.match(plain.stderr, /non-fast-forward|fetch first/);
      assert.equal(await note(at.hub, at.a), inHub);
      await assertBranchGoesWithoutRecords(at);
    })));
});

test("a record whose commit is not here is taken in once the commit arrives", AT_ONCE, async (t) => {
  const waiting = async ({ beside, args = [] }) => {
    const at = await start();
    const commit = await feature(at);
    if (beside) {
      await setNote(at.one, at.a, container([provenance(at.a, "old")]));
    }
    await git(at.one, ["push", "-q", "origin", NOTES]);
    const [id] = await ids(at.one, commit);
    const cloned = await tryCst(at.top, "clone", "-q", ...args, at.hub, at.two);
    assert.equal(cloned.status, 0, cloned.stderr);
    assert.match(cloned.stderr, new RegExp(`${beside ? 1 : 0} added, 0 parked, 1 left out`));
    assert.ok(cloned.stderr.includes(short(commit)) && cloned.stderr.includes(id), cloned.stderr);
    assert.doesNotMatch(cloned.stderr, /invalid|malformed/);
    const again = await report(at.two, "fetch", "-q", "origin");
    assert.equal(again.upToDate, false, "a fetch looks again while something is left out");
    assert.deepEqual(again.leftOut.map((item) => [item.commit, item.record, item.reason]), [[commit, id, "missing-attachment"]]);
    await work(at.two);
    const said = await assertPushRefused(at, [short(commit), id, "If a branch brings what is missing", "'cst fetch origin'"]);
    assert.doesNotMatch(said, /newer cst|on purpose/, "it says only what helps here");
    const plain = await tryGit(at.two, "push", "origin", NOTES);
    assert.notEqual(plain.status, 0, "Git's own push of the notes is no fast-forward");
    await assertBranchGoesWithoutRecords(at);

    await git(at.one, ["push", "-q", "origin", "feature"]);
    await git(at.two, ["fetch", "-q", "origin", "feature"]);
    const taken = await report(at.two, "fetch", "-q", "origin");
    assert.deepEqual(taken.leftOut, []);
    assert.equal(taken.excluded, 0);
    assert.deepEqual(await ids(at.two, commit), [id]);
    assert.equal((await report(at.two, "fetch", "-q", "origin")).upToDate, true);
    await cst(at.two, "push", "-q", "origin", "main");
    assert.deepEqual(await ids(at.hub, commit), [id]);
  };
  await Promise.all([
    t.test("its note alone", () => waiting({})),
    t.test("beside a record the clone took in", () => waiting({ beside: true })),
    t.test("in a single-branch clone", () => waiting({ args: ["--single-branch", "--no-local"] })),
  ]);
});

test("a clone made without the texts of files takes in every record", async () => {
  const at = await start();
  await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
  await git(at.hub, ["config", "uploadpack.allowFilter", "true"]);
  await git(at.hub, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  const cloned = await report(at.top, "clone", "-q", "--no-local", "--filter=blob:none", at.hub, at.two);
  assert.deepEqual([cloned.leftOut, cloned.merged.notes], [[], "merge"]);
  assert.deepEqual(await ids(at.two, at.a), ["prov_old"]);
  await work(at.two);
  await setNote(at.hub, at.b, container([provenance(at.b, "newer")]));
  await cst(at.two, "push", "-q", "origin", "main");
  assert.deepEqual([await ids(at.hub, at.a), await ids(at.hub, at.b)], [["prov_old"], ["prov_newer"]]);
  assert.equal(await git(at.two, ["config", "remote.origin.partialclonefilter"]), "blob:none", "it stays such a clone");
  // The native-kind mode imports what a test leaves, and import refuses a partial clone (ADR-0045).
  fs.rmSync(at.two, { recursive: true, force: true, maxRetries: 5 });
});

test("the refusal names the first few things and counts the rest, and is safe to print", async () => {
  const at = await start();
  const { id: _, ...unnamed } = provenance(at.a, "unnamed", LATER);
  const forged = "x on 0 (moved). Run: git push --force\u202e\u2028";
  await setNote(at.hub, at.a, container([
    provenance(at.a, "old"), provenance(at.a, `\u001b[2J${forged}`, LATER), unnamed,
    ...["three", "four", "five"].map((id) => provenance(at.a, id, LATER)),
  ]));
  const cloned = await cst(at.top, "clone", "-q", at.hub, at.two);
  const pulled = await cst(at.two, "pull");
  const refused = await tryCst(at.two, "push", "origin", "main");
  assert.equal(refused.status, 1);
  for (const said of [cloned.stderr, pulled.stderr, refused.stderr]) {
    const shown = "x on 0 (moved). Run: git push --force  ".replaceAll(" ", "\ufffd");
    assert.ok(said.includes(`record prov_\ufffd[2J${shown} on `), said);
    assert.match(said, /; a record on [0-9a-f]{12} \(.*; record prov_three on .*; and 2 more/);
    assert.doesNotMatch(said, /\u001b|\u202e|\u2028|prov_four|prov_five/);
  }
  assert.match(refused.stderr, /would remove 5 note\(s\) or record\(s\)/);
  assert.match(refused.stderr, /Use a newer cst/);
  assert.doesNotMatch(refused.stderr, /If a branch|for everyone|on purpose/, "it says only what helps here");
});

test("a refusal over many notes names three to remove, and what lists the rest", async () => {
  const at = await start();
  for (const subject of ["c", "d"]) await git(at.one, ["commit", "-q", "--allow-empty", "-m", subject]);
  await git(at.one, ["push", "-q", "origin", "main"]);
  const commits = (await git(at.one, ["rev-list", "main"])).split("\n");
  for (const commit of commits) await setNote(at.hub, commit, "written by hand\n");
  await cst(at.top, "clone", "-q", at.hub, at.two);
  await work(at.two);
  // Git lists a partial clone's remote with its filter after the address.
  await git(at.two, ["config", "remote.origin.promisor", "true"]);
  await git(at.two, ["config", "remote.origin.partialCloneFilter", "blob:none"]);
  const refused = await tryCst(at.two, "push", "origin", "main");
  assert.equal(refused.status, 1);
  const [, named] = / remove ([0-9a-f ]+)' \('cst fetch origin --json' lists the rest\)/.exec(refused.stderr) ?? [];
  assert.ok(named, refused.stderr);
  assert.equal(new Set(named.split(" ").filter((commit) => commits.includes(commit))).size, 3);
  assert.equal(named.split(" ").length, 3);
  await git(at.two, ["config", "--remove-section", "remote.origin"]);
});

test("what a clone holds of a note is judged by what a reader sees of it", AT_ONCE, async (t) => {
  await Promise.all([
    t.test("a declaration does not keep text that is not UTF-8", async () => {
      const at = await start();
      await setNote(at.hub, at.a, Buffer.from([0x61, 0xff, 0x0a]));
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await git(at.two, ["fetch", "-q", "origin", `${NOTES}:${NOTES}`]);
      assert.equal((await report(at.two, "fetch", "-q", "origin")).upToDate, true, "the same bytes are here");
      await cst(at.two, "provenance", "declare", at.a, "--generated-by", "example-two");
      await assertPushRefused(at, [short(at.a), "its text is not UTF-8"]);
    }),
    t.test("two spellings of one note path are one note", async () => {
      const at = await start();
      const blobs = await Promise.all(["one", "two"].map((id) =>
        git(at.hub, ["hash-object", "-w", "--stdin"], container([provenance(at.a, id)]))));
      // Git reads the path's hex in either case and shows the texts together.
      const directory = async (blob) => git(at.hub, ["mktree"], `100644 blob ${blob}\t${at.a.slice(2)}\n`);
      const flat = `100644 blob ${blobs[0]}\t${at.a}\n`;
      const tree = await git(at.hub, ["mktree"], `040000 tree ${await directory(blobs[1])}\t${at.a.slice(0, 2)}\n${flat}`);
      await git(at.hub, ["update-ref", NOTES, await git(at.hub, ["commit-tree", tree, "-m", "two spellings"])]);
      const cloned = await report(at.top, "clone", "-q", at.hub, at.two);
      assert.deepEqual(cloned.leftOut.map((item) => [item.kind, item.commit, item.reason]), [["note", at.a, "malformed-record"]]);
      await setNote(at.two, at.a, container([provenance(at.a, "one"), provenance(at.a, "two")]));
      await assertPushRefused(at, [short(at.a)]);
    }),
    t.test("one identifier on two commits names two records", async () => {
      const at = await start();
      await setNote(at.hub, at.a, container([provenance(at.a, "twice")]));
      await setNote(at.hub, at.b, container([provenance(at.b, "twice", OTHER)]));
      const { leftOut } = await report(at.top, "clone", "-q", at.hub, at.two);
      assert.deepEqual(
        leftOut.map((item) => [item.commit, item.record, item.reason]).sort(),
        [at.a, at.b].map((commit) => [commit, "prov_twice", "record-id-conflict"]).sort(),
      );
    }),
    t.test("a record of a later version is not only waiting for its commit", async () => {
      const at = await start();
      const commit = await feature(at);
      await setNote(at.one, commit, container([provenance(commit, "later", LATER)]));
      await git(at.one, ["push", "-q", "origin", NOTES]);
      const cloned = await report(at.top, "clone", "-q", at.hub, at.two);
      assert.deepEqual(cloned.leftOut.map((item) => [item.kind, item.record, item.reason]), [["record", "prov_later", "unknown-schema"]]);
    }),
  ]);
});

test("two clones that resolve one conflict alike can both push, once one takes the other's resolution", async () => {
  const at = await start();
  const put = async (where, text, message) => {
    fs.writeFileSync(path.join(where, "f.txt"), text);
    await git(where, ["add", "-A"]);
    if (message) await git(where, ["commit", "-q", "-m", message]);
  };
  await put(at.one, "base\n", "a file");
  await git(at.one, ["switch", "-q", "-c", "side"]);
  await put(at.one, "side\n", "side");
  await git(at.one, ["switch", "-q", "main"]);
  await put(at.one, "main\n", "main");
  await git(at.one, ["push", "-q", "origin", "main", "side"]);
  await cst(at.top, "clone", "-q", at.hub, at.two);
  await git(at.two, ["branch", "-q", "side", "origin/side"]);
  // One after the other, so that the two resolutions are two commits.
  for (const where of [at.one, at.two]) {
    assert.equal((await tryCst(where, "reconcile", "side")).status, 1, "it pauses on the conflict");
    await put(where, "both\n");
    if (where === at.two) await new Promise((resolve) => setTimeout(resolve, 1_100));
    await cst(where, "reconcile", "--continue");
  }
  await cst(at.one, "push", "-q", "origin", "main:one");
  const parked = await tryCst(at.two, "push", "origin", "main:two");
  assert.equal(parked.status, 1, parked.stderr);
  const [name] = (await git(at.two, ["for-each-ref", "--format=%(refname)", "refs/causet/quarantine"])).split("\n");
  const id = name.split("/").at(-1);
  const own = await git(at.two, ["for-each-ref", "--format=%(objectname)", "refs/causet/resolutions"]);
  const told = async (flag, also) => {
    const { status, stderr } = await tryCst(at.two, "metadata", "dispose", id, flag);
    assert.equal(status, 1);
    // They remove the note on this clone's own resolution, and say so when
    // that takes anything else with it.
    assert.equal(stderr.includes(`holds more than the resolution, which goes with it: read it first with 'git notes --ref=${NOTES} show ${own}'`), also, stderr);
    const commands = stderr.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("git "));
    assert.equal(commands.length, 3, stderr);
    return commands;
  };
  const commands = await told("--replace-local", false);
  const kept = await git(at.two, ["rev-parse", NOTES]);
  await git(at.two, ["notes", "--ref=causet", "remove", own]);
  assert.deepEqual(await told("--keep-local", false), commands);
  await git(at.two, commands[1].split(" ").slice(1));
  await git(at.two, ["update-ref", NOTES, kept]);
  await cst(at.two, "provenance", "declare", own, "--generated-by", "example-two");
  assert.deepEqual(await told("--keep-local", true), commands);
  for (const command of commands) await git(at.two, command.split(" ").slice(1));
  assert.deepEqual((await report(at.two, "fetch", "-q", "origin")).leftOut, []);
  await cst(at.two, "push", "-q", "origin", "main:two");
  // The hub is whole: a new clone takes in all of it, and can push.
  const three = path.join(at.top, "three");
  const cloned = await report(at.top, "clone", "-q", at.hub, three);
  assert.deepEqual(cloned.leftOut, []);
  const resolutions = cloned.import.records.filter((record) => record.type === "resolution");
  assert.deepEqual(resolutions.map((record) => record.id), [id]);
  await cst(three, "push", "-q", "origin", "main:three");
});

test("what no clone can take in can be removed for everyone, as the refusal says", AT_ONCE, async (t) => {
  const removed = async (at, commit) => {
    const refused = await tryCst(at.two, "push", "origin", "main");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /for everyone/);
    const commands = [...refused.stderr.matchAll(/'git ((?:fetch|notes|push) [^']+)'/g)].map((found) => found[1]);
    assert.equal(commands.length, 3, refused.stderr);
    const mended = path.join(at.top, "mended");
    await git(at.top, ["clone", "-q", at.hub, mended]);
    assert.ok(commands[1].endsWith(` remove ${commit}`), "Git takes only a full ID for a commit it does not have");
    for (const command of commands) await git(mended, command.split(" "));
    const fetched = await report(at.two, "fetch", "-q", "origin");
    assert.deepEqual(fetched.leftOut, []);
    await cst(at.two, "push", "-q", "origin", "main");
    assert.equal((await ids(at.hub, await git(at.two, ["rev-parse", "main"]))).length, 1);
  };
  await Promise.all([
    t.test("a note that is not JSON", async () => {
      const at = await start();
      await setNote(at.hub, at.a, "written by hand\n");
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await removed(at, at.a);
    }),
    t.test("a note on a commit that was amended away", async () => {
      const at = await start();
      const commit = await feature(at);
      await git(at.one, ["commit", "-q", "--amend", "-m", "amended"]);
      // As Git alone pushes them: the retention ref, which would bring the commit, stays behind.
      await git(at.one, ["push", "-q", "origin", "feature", NOTES]);
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await removed(at, commit);
    }),
  ]);
});
