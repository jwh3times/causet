/**
 * Where `cst push` writes to, and so what it compares with (#578, ADR-0040's
 * amendment of 2026-12-27): every push URL of the remote, which may not be
 * the repository the remote is fetched from.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  NOTES, AT_ONCE, tryCst, git, cst, report, start, provenance, container, setNote, note, ids,
  refs, short, work, assertPushRefused, assertBranchGoesWithoutRecords, loseObject,
} from "../test-support/push-remotes.js";

test("a push compares with every repository it writes to, not the one the remote is fetched from", AT_ONCE, async (t) => {
  const forked = async (text, configure = (at, fork) => git(at.two, ["remote", "set-url", "--push", "origin", fork])) => {
    const at = await start();
    const fork = path.join(at.top, "fork.git");
    await cst(at.top, "clone", "-q", at.hub, at.two);
    await git(at.top, ["clone", "-q", "--bare", at.hub, fork]);
    await setNote(fork, at.a, text(at.a));
    await configure(at, fork);
    await work(at.two);
    return { ...at, fork };
  };
  const both = (at, fork) => git(at.two, ["remote", "set-url", "--add", "origin", fork]);
  await Promise.all([
    t.test("and sends nothing to the first of two when the second would lose something", async () => {
      const at = await forked(() => "written by hand\n", both);
      const before = await refs(at.fork);
      await assertPushRefused(at, [short(at.a), "push URL 2 of 'origin'"]);
      assert.equal(await refs(at.fork), before);
    }),
    t.test("and compares the first of two again once the second's records came in", async () => {
      const at = await forked((a) => container([provenance(a, "fork")]), async (place, fork) => {
        await setNote(place.hub, place.a, container([provenance(place.a, "old")], { other: "kept" }));
        await git(place.two, ["fetch", "-q", "origin", `${NOTES}:${NOTES}`]);
        await both(place, fork);
      });
      const before = [await refs(at.hub), await refs(at.fork)];
      const refused = await tryCst(at.two, "push", "--json", "origin", "main");
      assert.equal(refused.status, 1, refused.stdout);
      const { error } = JSON.parse(refused.stdout);
      assert.equal(error.code, "conflict-blocked", error.message);
      assert.match(error.message, /its container also holds 'other'/);
      assert.deepEqual([await refs(at.hub), await refs(at.fork)], before);
    }),
    t.test("and leaves both of two with the records of each", async () => {
      const at = await forked((a) => container([provenance(a, "fork")]), both);
      await setNote(at.hub, at.b, container([provenance(at.b, "hub")]));
      const before = [await refs(at.hub), await refs(at.fork)];
      const tried = await report(at.two, "push", "-q", "--dry-run", "origin", "main");
      assert.equal(tried.fetched.length, 2, "a dry run looks once at what the push would take in first");
      assert.deepEqual([await refs(at.hub), await refs(at.fork)], before);
      const pushed = await report(at.two, "push", "-q", "origin", "main");
      assert.equal(pushed.fetched.length, 2);
      for (const place of [at.hub, at.fork]) {
        assert.deepEqual([await ids(place, at.a), await ids(place, at.b)], [["prov_fork"], ["prov_hub"]]);
      }
      assert.equal((await report(at.two, "push", "-q", "origin", "main")).upToDate, true);
    }),
    t.test("also where the remote is given by its address and Git rewrites that for a push", async () => {
      const at = await forked(() => "written by hand\n", (place, fork) =>
        git(place.two, ["config", `url.${fork}.pushInsteadOf`, place.hub]));
      const before = await refs(at.fork);
      const refused = await tryCst(at.two, "push", "--json", at.hub, "main");
      assert.equal(refused.status, 1, refused.stdout);
      assert.equal(JSON.parse(refused.stdout).error.code, "conflict-blocked");
      assert.equal(await refs(at.fork), before);
    }),
    t.test("and refuses to remove a note only that one has", async () => {
      const at = await forked(() => "written by hand\n");
      const before = await refs(at.fork);
      await assertPushRefused(at, [short(at.a), "the push URL of 'origin'"]);
      const said = await tryCst(at.two, "push", "origin", "main");
      assert.ok(!said.stderr.includes(at.fork), "an address can hold a password, so it is not shown");
      assert.equal(await refs(at.fork), before);
    }),
    t.test("and takes in the records only that one has", async () => {
      const at = await forked((a) => container([provenance(a, "fork")]));
      const used = path.join(at.top, "used").replaceAll("\\", "/");
      await git(at.two, ["config", "remote.origin.receivepack", "echo used >>'" + used + "' && git-receive-pack"]);
      const pushed = await report(at.two, "push", "-q", "origin", "main");
      assert.equal(fs.readFileSync(used, "utf8"), "used\nused\n", "the remote's settings hold for its records and its branch");
      assert.equal(pushed.remote, "origin");
      assert.equal(pushed.fetched[0].remote, "origin");
      assert.deepEqual(await ids(at.fork, at.a), ["prov_fork"]);
      assert.equal((await ids(at.fork, await git(at.two, ["rev-parse", "main"]))).length, 1);
      assert.equal(await note(at.hub, at.a), null, "nothing goes where the remote is fetched from");
    }),
    t.test("and sends each of two what it lacks, but no resolution ref one of them has elsewhere", async () => {
      const at = await start();
      const fork = path.join(at.top, "fork.git");
      const resolution = (name) => `refs/causet/resolutions/${name}`;
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await work(at.two);
      await git(at.two, ["update-ref", resolution("same"), at.a]);
      await cst(at.two, "push", "-q", "origin", "main");
      await git(at.top, ["clone", "-q", "--bare", at.hub, fork]);
      for (const [repo, commit] of [[at.two, at.a], [at.hub, at.a], [fork, at.b]]) {
        await git(repo, ["update-ref", resolution("apart"), commit]);
      }
      await both(at, fork);
      const pushed = await report(at.two, "push", "-q", "origin", "main");
      assert.deepEqual(pushed.skipped, [resolution("apart")]);
      assert.equal(await git(fork, ["rev-parse", NOTES]), await git(at.two, ["rev-parse", NOTES]));
      assert.equal(await git(fork, ["rev-parse", resolution("same")]), at.a);
      assert.equal(await git(fork, ["rev-parse", resolution("apart")]), at.b);
    }),
    t.test("and says a push that only one of two took can be run again", async () => {
      const at = await forked((a) => container([provenance(a, "fork")]), both);
      const hook = path.join(at.fork, "hooks", "pre-receive");
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const refused = await tryCst(at.two, "push", "--json", "origin", "main");
      assert.equal(refused.status, 1, refused.stdout);
      const { error } = JSON.parse(refused.stdout);
      assert.equal(error.code, "stale-input", error.message);
      assert.match(error.message, /Some of its push URLs may have them already; running the push again is safe/);
      fs.rmSync(hook);
      await cst(at.two, "push", "-q", "origin", "main");
      for (const place of [at.hub, at.fork]) {
        assert.equal(await git(place, ["rev-parse", NOTES]), await git(at.two, ["rev-parse", NOTES]));
      }
    }),
    t.test("and refuses when Git would read another repository than it writes to", async () => {
      const at = await start();
      const mirror = path.join(at.top, "mirror.git");
      await setNote(at.hub, at.a, container([provenance(at.a, "old")]));
      await cst(at.top, "clone", "-q", at.hub, at.two);
      await git(at.top, ["clone", "-q", "--bare", at.hub, mirror]);
      await git(at.two, ["config", `url.${mirror}.insteadOf`, at.hub]);
      await git(at.two, ["config", `url.${at.hub}.pushInsteadOf`, at.hub]);
      await git(at.two, ["notes", "--ref=causet", "remove", at.a]);
      await work(at.two);
      const refused = await tryCst(at.two, "push", "--json", "origin", "main");
      assert.equal(refused.status, 1, refused.stdout);
      const { error } = JSON.parse(refused.stdout);
      assert.equal(error.code, "not-found", error.message);
      assert.match(error.message, /the push URL of 'origin': a 'url\.<base>\.insteadOf' setting .*--no-records/);
      assert.ok(!refused.stdout.includes("hub.git") && !refused.stderr.includes("hub.git"), "no address is shown");
      assert.deepEqual(await ids(at.hub, at.a), ["prov_old"]);
      await assertBranchGoesWithoutRecords(at);
    }),
    t.test("and shows no address it cannot read", async () => {
      const at = await forked((a) => container([provenance(a, "fork")]));
      // It lists its refs, and then cannot send what they name.
      loseObject(at.fork, await git(at.fork, ["notes", "--ref=causet", "list", at.a]));
      const unread = await tryCst(at.two, "push", "origin", "main");
      fs.rmSync(at.fork, { recursive: true, force: true, maxRetries: 5 });
      const gone = await tryCst(at.two, "push", "origin", "main");
      for (const [refused, text] of [
        [unread, "Could not fetch the records at the push URL of 'origin'"],
        [gone, "Could not read the refs of the push URL of 'origin'"],
      ]) {
        assert.equal(refused.status, 1);
        assert.ok(refused.stderr.includes(text), refused.stderr);
        assert.ok(!refused.stderr.includes("fork.git"), "an address can hold a password, so it is not shown");
      }
    }),
  ]);
});
