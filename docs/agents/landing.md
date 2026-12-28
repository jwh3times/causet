# Committing and landing

This repository lands its own work with `cst`, so a commit or a push done the Git way loses records
that cannot be made again. The wiki's landing procedure
([Human-action-19](https://github.com/jwh3times/causet/wiki/Human-action-19)) is the full sequence.
This file holds what agents have got wrong running it. The `land` skill reads it as its guide
([merging settings](merging.md)): `land` waits for the checks and confirms the release, and this
file's "Landing" section is how it merges.

## All source control goes through `cst`

This repository dogfoods `cst`, so every source-control command run here is a `cst` command, never
a bare `git` one. Where a skill, a procedure or a habit says `git <command>`, run
`cst <command>`. A command `cst` doesn't define runs Git with the same arguments, so `cst add`,
`cst switch`, `cst status` and the rest lose nothing. The commands it does define are the forms
that keep the records:

| To | Run | Not |
| --- | --- | --- |
| Commit | `cst commit -m "<subject>" --generated-by <model id>` | `git commit`, which records no provenance |
| Start a branch | `cst fetch origin`, then `cst branch <branch> origin/main`, which also switches to it | `git switch -c` |
| Fetch or pull | `cst fetch origin`, `cst pull --ff-only` | `git fetch`, `git pull`, which bring no records |
| Push a branch | `cst push -u origin <branch>` (the Windows checkout: see "Pushing from the Windows checkout") | `git push`, which carries no records |
| Catch a branch up with `main` | `cst git merge --ff-only origin/main`, or `cst git merge origin/main` when it can't fast-forward | `cst merge origin/main`, which records a landing on the branch |
| Land | `cst merge <branch> --compact -m "<PR title> (#<N>)"` on `main` | GitHub's merge button, `git merge` |
| Clone | `cst clone <url>` | `git clone` |

`cst git <command>` runs Git's own form of a command `cst` defines. A command `cst` defines
(`init`, `commit`, `branch`, `merge`, `rebase`, `cherry-pick`) refuses a Git option it doesn't
take, so `cst branch -d` fails and names `cst git branch`. Use `cst git` only where this file
says to, for an operation that must not write records: catching a branch up, pushing the notes
from the Windows checkout, removing the note of a stale landing or of a commit no pushed branch
holds, deleting a landed branch, and a throwaway branch that will never be merged.

Read-only inspection writes nothing, so a shared skill's snippet that only reads (`git diff`,
`git log`, `git merge-base`, `git ls-remote`, `git rev-parse`) may run as written. A snippet that
writes a commit, a branch, a merge or a remote ref runs through `cst`.

## Every commit is `cst commit`

Every commit on a ticket branch is
`cst commit -m "<subject>" --generated-by <your exact model id>`. That includes the docs and
changelog commit `open-pr` makes, and docs-only tickets. A skill that says "commit" means `cst commit`
here.

- Provenance is recorded when the commit is written. It cannot honestly be added later, so a landing
  made from plain `git commit`s carries none: `cst provenance <landing>` shows `entries: []`. More than
  ten landings went out that way before the rule stuck.
- Give the model id exactly, with no context-window suffix such as `[1m]`.
- `cst commit` takes its message only from `-m` (there is no `-F`). Pass a message file as
  `-m "$(cat <file>)"`.
- Never declare `--reviewed-by` as yourself. A provenance entry is a claim by whoever runs the
  command, and at commit time no review has happened.
- A throwaway branch that will never be merged, such as one exercising a workflow, uses
  `cst git commit`, Git's own commit (see "Exercising a new workflow").

## Branch before the first commit

After a landing the checkout is on `main`. Before the next change's first commit, create its branch
with `cst branch <branch> origin/main` and check `git branch --show-current` is not `main`.

When a push fails, investigate with read-only commands (`git status -sb`,
`git branch --show-current`, `git ls-remote origin`). Never retry with another refspec, and never
push `HEAD` without knowing which branch it is: `git push -u origin HEAD` from `main` once
fast-forwarded `origin/main` with no PR, no CI and no landing receipt. Admins bypass the
pull-request rule ("Repository rules" in `docs/testing.md`), so nothing on GitHub stops it.

## Landing

Landing is the owner's call ([dev-flow.md](dev-flow.md#the-owners-steps-per-ticket)). When the
owner says to land:

- **Use the build that has the fix.** The `cst` on `PATH` is an installed release and can be many
  versions behind. Land with `native/target/release/cst` (`cst.exe` on Windows) built from the
  branch.
- **Check `main` right before merging.** Run `git ls-remote origin refs/heads/main`. If it moved
  since review, stop and ask, even after "land it": approval to land covers the reviewed state.
  When the only move is `version.yml`'s `chore(release): v<x.y.z> [skip ci]` commit by
  `release-stamper[bot]`, which touches only `CHANGELOG.md` and `changelog.d/`, say so in the
  question.
- **Wait for the previous landing's stamp.** About a minute after each landing, `version.yml`
  pushes that commit and the landing's tag (ADR-0049), so `main` moves again. Land the next branch
  after that run finishes (`gh run list --workflow version.yml`), from `cst pull --ff-only`. A
  landing pushed while it runs is either rejected, as in "Another landing got there first" below,
  or lands first, and then the stamp's push is refused harmlessly and the next run versions both.
- **Name the landing after its PR.** Pass `-m "<PR title> (#<N>)"` to `cst merge`. For a branch
  that added no `changelog.d/` fragment, `version.yml` writes the landing's subject into its
  changelog section as the one entry, so without `-m` the section reads
  "Compact merge <branch>", as v0.32.9's does.
- **Check the tree after merging.** `git diff --quiet <branch> HEAD` must succeed before anything is
  pushed, and `cst provenance HEAD` must show a `carried` entry. The exception is a
  `chore/take-skills` branch opened by the `jwh3times/skills` Consumers workflow: the workflow
  commits with plain Git, so its landing has nothing to carry and `cst provenance HEAD` printing
  "No provenance has been declared for the commits inspected." is expected.
- **A `chore/take-skills` PR is rebuilt while it is open.** The Consumers workflow force-pushes it
  onto each new `main`, re-pinning `skills-lock.json` to the newest upstream commit each time, and
  can bring new upstream content after the owner was told what it held (#543 was rebuilt three
  times in two hours; #545 took new content after the owner had seen it). Before landing one,
  compare its head with the head the owner was shown. A rebuild onto a new `main` whose own diff
  (`git diff <head>^ <head>`) is unchanged apart from the pinned commit in `skills-lock.json` is the
  same change; new content is a commit the approval did not cover, so stop and ask.
- **Diverged notes.** When the local `refs/notes/causet` and origin's have both moved,
  `cst fetch origin` imports origin's records and writes a merge, after which the push is a fast
  forward. When it left something out, which it names, it writes no merge of the notes and
  `cst push` refuses (#578). Fast-forward local `main` to `origin/main` before `cst merge`.
- **Another landing got there first.** If another session lands while yours is unpushed, both
  pushes are rejected. Remove your stale landing's note (`cst git notes --ref=causet remove <landing>`)
  so its record doesn't reach origin, reset `main` to `origin/main` (`cst git reset --hard
  origin/main`, on the clean `main` checkout only), `cst pull --ff-only`, and merge again. The tree
  no longer equals the branch's, so check instead that `git diff origin/main HEAD` equals the
  branch's own diff from its base.
- **The main checkout is busy.** When the main checkout holds a branch with someone's work in it,
  don't stash or switch it. `main` is checked out nowhere else, so a clean linked worktree can check
  out `main` and run the whole procedure. Remove that worktree afterwards.
- **Stacked pull requests.** Land the base, retarget the child with `gh pr edit --base main`, then
  land the child. Its earlier CI result still holds when the landing tree equals the reviewed tree.
- **Pushing from the Windows checkout.** Its `refs/causet/retention` diverged from origin's, so
  until the owner decides, push the notes with `cst git push origin refs/notes/causet`, then
  `cst push --no-records origin main`. Git compares no content, so read the `cst fetch origin` line
  first: when it left anything out or parked anything, don't push the notes, and never force them,
  because that removes it from origin (#578). Git may reject the push as not a fast-forward, but it
  accepts it in a checkout that fetched with an earlier build. Bring in the missing commit or use a
  newer `cst`, and fetch again; after disposing of a parked record, fetch again too. Pushing the
  notes this way sends neither the retention nor the resolution refs, so a note on a commit that no
  pushed branch holds (amended or reset away, or a recorded resolution's) is left out by every other
  clone and stops its `cst push`. Before pushing the notes, remove a note on such a commit
  (`cst git notes --ref=causet remove <commit>`), and push a resolution's ref with them. A work
  branch goes the same way, the notes first and then `cst push --no-records -u origin <branch>`. A
  plain `cst push` there would publish that history, which can't cleanly be taken back. The wiki's
  step 3 has the details. `cst metadata validate` there reports two `workspace-path-missing`
  warnings for old `vlab-evidence` paths: they come from that machine's local registry, not the
  landing.

## After a landing

- The working branch is not advanced: GitHub marks the PR merged because the landing keeps the
  branch head as a parent, but the branch still points at the absorbed commit. Start the next change
  from `origin/main`.
- A landing that moved `package.json`'s release line leaves the local `cst` reporting the old
  version, and a full `npm test` then fails in install-script, integration, native-cli and
  release-packaging. Run `npm run build:native` before the next full run.
- `Closes #N` closes the issue when the landing reaches `main`, before a closing comment can be
  posted. Use `Part of #N` unless the PR really finishes the issue, and post the closing comment
  separately when it does. GitHub reads a closing keyword anywhere in the PR body, not only in the
  link line. "Close #469 by hand" in a decision's heading closed #469 when #470 landed, even
  though the body opened with `Part of #469`. So never write `close`, `fix` or `resolve` (or
  `closes`, `fixed` and the like) directly before `#N` in a PR body. Write "close the issue by
  hand" or "#N stays open" instead.
- Never delete the branch as part of a landing or of the bookkeeping after it: deleting it is a
  separate step that needs the owner's own words. GitHub already deletes a merged PR's remote
  branch, so check `git ls-remote origin 'refs/heads/<branch>'` first; usually only
  `cst git branch -d <branch>` is left.

## Reds that are not the code

Failures with a known cause outside the change, and what clears them. Each remedy is tried once;
a second red is reported with its log, not tried again.

- **`release.yml`'s "Attest what a user downloads" fails with `error fetching tlog entry - (404)
  Not Found`.** `actions/attest-build-provenance` wrote the attestation to Sigstore's public
  transparency log and could not read the entry back. v0.32.13's release run hit it after every
  earlier job had passed, and re-running the failed job once cleared it. Nothing is published
  before that step, and the publish step is safe to repeat: it uploads to a release that already
  exists, and npm skips a version already published. The remedy is
  `gh run rerun <run id> --failed`. `release.yml` is a deploy, which `land` never re-runs, so the
  owner runs it: `land` reports this red with that command, then confirms the prerelease with
  `gh release view v<version>`.

## Promotion and npm

A landing releases a prerelease by itself ("Releases" in `docs/testing.md`). Choosing which version
becomes stable (`promote.yml`) and publishing npm by hand are the owner's decisions, not follow-ups.
When asked for the npm publish command, give `scripts/publish-npm.ps1` after `npm login`, never
`npm publish` in a checkout.

- PR CI runs the SHA-256 suite mode on Ubuntu only, and only for a change under `native/`, `test/`
  or `test-support/`. The reftable mode, and SHA-256 on Windows, run only on manual dispatch and in
  `promote.yml` ([Continuous integration](../testing.md#continuous-integration)). So a test added
  since the last full run can still fail a promotion. Before landing a change that adds tests
  touching object ids or refs, run those modes locally or dispatch `ci.yml`. Reftable needs Git
  2.45 or later.
- `gh run view --log-failed` refuses while a run is still in progress. Read a finished job's log
  with `gh api --allow-escape-sequences repos/jwh3times/causet/actions/jobs/<job id>/logs`. Without
  the flag, gh prints only a refusal when the log contains terminal escape sequences.
- A Windows corpus job can hit its 90-minute timeout on a slow runner even when nothing hangs.
  Compare its duration with the same job on the PR run before treating it as a regression.

## Exercising a new workflow

A workflow's `workflow_dispatch` can't be started until the file is on `main`. Exercise a new one
from a throwaway branch off `main` with a temporary `push:` trigger:

- Commit there with `cst git commit`, Git's own commit: it is never merged, so it gets no records.
- Pin its inputs in the branch (a fixed seed, a small count), so it can't collide with a real run,
  and force any failure you need in `test-support/`.
- Exercise a second path, such as a comment on an existing issue or reopening a closed one, by
  re-running the same run (`gh run rerun <id>`) instead of pushing again.
- Never add the temporary trigger to the real workflow on the ticket branch.
- Afterwards close what it filed as not planned, record the evidence on the issue, and ask the owner
  before deleting the branch.
