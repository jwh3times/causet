# Names and operations

The last part of the [native history contract](README.md). It defines names,
the operation log that moves them, how concurrent operations merge, how
import turns a Git repository's refs into names, and what keeps an object
reachable. Its decisions come from
[ADR-0047](../adr/0047-build-n2-as-native-history-with-a-fact-log-and-an-operation-log.md)
decisions 9–11, 13 and 16. No format compatibility is promised
([README](README.md)).

The examples continue [facts.md](facts.md)'s: the example repository is
imported with a branch `main`, the tag `v1` and a remote-tracking `origin`.
Then Ada Lovelace moves `main` to the commit she made in
[commits.md §7](commits.md#7-the-git-encoding) while an agent acting for her
deletes it, and she chooses her side. The
[reference vectors](facts-vectors.json) hold every example whole (§6).

## 1. Object type

| Type | Object | Section |
| --- | --- | --- |
| `0a` | operation | §3 |

The store holds it as a metadata object, as
[facts.md §1](facts.md#1-object-types) says of facts. An operation belongs
to its clone, and is never exchanged (decision 10).

## 2. Names

### 2.1 What a name is

A **name** is a kind and a name within it, and a value:

| Kind | Code | Example | Written by |
| --- | --- | --- | --- |
| branch | `01` | `main` | `cst branch`, and import |
| tag | `02` | `v1` | `cst tag`, and import |
| remote-tracking | `03` | `origin/main` | import only, until N5 defines remotes |

`cst op undo` and `cst op restore` (§2.6) also write names of every kind:
they put a view back, remote-tracking names included, as the operation they
undo or restore left them.

A branch may be **local**: N5 never sends a local branch unless asked
(decision 9). Only a branch is local.

A name's **value** is resolved, naming one target, or conflicted. A
**target** is what a name names:

- **an object:** a native commit, a native tag, a tree, a preserved Git tree
  or content. It is never a preserved commit or tag, which have native forms;
- **a name,** of any kind, which makes the name **symbolic**, as
  `origin/HEAD` names `origin/main`. The target need not exist, and is one
  step, not where a chain of symbolic names ends;
- **absent:** only inside a conflicted value, for a side that deleted the
  name.

A **conflicted name** is one two operations moved apart: it names every side
until someone chooses (decision 10). Its value is a list of **adds**, the
sides, and one fewer **removes**, the bases they moved from, as jj records
one. `main`, moved from the example commit to Ada's on one side and deleted
on the other, adds Ada's commit and absent, and removes the example commit.

### 2.2 Encoding

A name:

```
kind      u8        01: branch; 02: tag; 03: remote-tracking
name      bytes     the name, without its kind's namespace
local     u8        00: not local; 01: local
count     varint    n, the number of adds, at least 1
adds ×    target    n targets
removes × target    n − 1 targets
```

A target:

```
form      u8        00: absent; 01: an object; 02: a name
form 01:  33 B      the object's native ID
form 02:  kind u8, then name bytes, as above
```

**The rules:**

- A name is not empty and contains no `00`; its bytes need not be UTF-8, as
  a Git ref's need not.
- `local` is `01` only on a branch.
- A **resolved** value has one add, which is not absent. A deleted name is
  not held at all, so a single absent add is corrupt.
- A **conflicted** value has two adds or more and is **simplified**: no
  remove equals an add, and not every add is the same target. One that is
  not is corrupt.

**Simplifying** a value repeats one step while it can: take the first remove
that equals some add, and drop it and the first add equal to it. Then, when
every add left is the same target, the value resolves to it, and to no name
at all when that target is absent.

### 2.3 Listing names

`cst branch` and `cst tag` list names (ADR-0047 decision 12), behind
`CAUSET_EXPERIMENTAL=native` as `log` is
([reading.md](reading.md)). A native repository's names are its current
view's (§3.2), read when a command runs. Neither command starts a Git
process.

Every reader takes the names from the current view, so a revision such as
`main` names what the current view's `main` names. A ref of the snapshot
that became no name (§4.1), such as `HEAD` or `refs/notes/causet`, is read
from the snapshot, and `HEAD`, symbolic to `refs/heads/main`, then follows
the view's `main`. `cst for-each-ref` lists both, the view's names as their
full refs.

- **What each lists:** `cst branch` the branches, with `-r` or `--remotes`
  the remote-tracking names, and with `-a` or `--all` both. `cst tag` the
  tags. `-l` and `--list` take patterns, each a glob matched against the name
  without its kind's namespace, in which `*` crosses `/`, as Git's
  `ref-filter` matches them. A listing shows the names any pattern matches,
  in order of kind, then of name in byte order.
- **Three outputs,** as reading.md §1 has them:
  - `--format=<template>` prints as `git branch --format` and
    `git tag --format` print the Git-backed original, byte for byte, IDs
    translated. Its fields are those `cst for-each-ref` implements, read
    from the name's full ref (`refs/heads/<name>` and the rest), less
    `%(HEAD)`, which marks what `HEAD` names. A symbolic name is followed to
    the object it ends at, as Git follows a symbolic ref, and one that ends
    at no name is left out, as Git leaves out a broken ref.
  - `--json` prints `causet.names/v2`, every name listed, a symbolic one
    that ends at no name and a conflicted one included. v2 holds a
    conflicted name's adds and removes where v1 required a target.
  - With neither, they print cst's own: a name a line, a symbolic one
    followed by ` -> ` and the name it names, with that name's kind when it
    is another, as `to-tag -> tag v1`, and a conflicted one followed by its
    adds, as `main (conflicted: 0136ed38eb3a, absent)`. Beside branches, a
    remote-tracking name is `remotes/<name>`.
- **A conflicted name** names no one object. `--format` and
  `cst for-each-ref` leave it out, as Git leaves out a ref that resolves to
  nothing, and say so on stderr:
  `warning: the branch main is conflicted, so it is left out`. A revision
  that names it, such as `main` or `main~1`, is refused
  (`ambiguous-match`), naming its sides and how to choose one (§2.4),
  with deleting it offered only when `HEAD` does not name it: nothing
  guesses a side. As a ref would, it shadows the later rules a
  short name is tried by.
- **Refused:** `--json` with `--format`, and a name given to `-r` or `-a`
  without `-l`, as Git refuses it (`usage-conflicting-options`); `%(HEAD)`,
  because `HEAD` is no name, and every field `cst for-each-ref` does not
  implement, such as `%(subject)`;
  deleting a tag, and copying or renaming a branch; and
  Git's other options, such as `-v`, `--sort` and `--contains`
  (`unsupported-feature`); every option Git does not have
  (`usage-unknown-option`).

### 2.4 Writing branches

`cst branch` writes branches (ADR-0047 decision 12), each invocation
exactly one operation (§3.2), whatever it changes:

- **`cst branch [--local] <name> <start-point>`** creates a branch at the
  commit `<start-point>` names, through tags. One that exists is refused
  (`already-exists`). The start point is required: `HEAD` is no name until N3
  defines workspaces (§4.1).
- **`-f` or `--force`** creates the branch or moves it there, keeping its
  local mark unless `--local` or `--no-local` says otherwise.
- **`-d`, `-D` or `--delete <name>...`** deletes each, in one operation, a
  name given twice once. A name that is not a branch is refused
  (`not-found`), and nothing is deleted. So is the branch the snapshot's
  `HEAD` names, following its symbolic refs (`no-match`), as Git refuses to
  delete the branch it has checked out: `HEAD` would name nothing, and every
  read that defaults to it would fail. N3 decides what a workspace's `HEAD`
  protects (§4.1).
- **`--local <name>` and `--no-local <name>`** mark an existing branch local,
  or not.
- **Choosing a side** of a conflicted branch (§3.3) is a write like any
  other: `-f <name> <start-point>` resolves it to that commit, as
  `Resolved branch main (conflicted: 0136ed38eb3a, absent) to <id>.`, and
  `-d <name>` deletes it, as `Deleted branch main (was conflicted: …).`. A
  start point that is a conflicted name is refused (`ambiguous-match`), as
  every revision that names one is (§2.3).
- **The actor** is declared, never inferred: `--actor <name>`, with
  `--kind human|agent` and `--for <name>`, or without `--actor` the agent
  `CAUSET_AGENT` names. A write with neither is refused
  (`usage-missing-argument`). `--for` needs an agent. The time is the
  clock's, at offset `+0000`. The command is every argument after the
  program's name, as given.
- **A new name** keeps Git's rules for `refs/heads/<name>`
  (`git check-ref-format --branch`), so the bridge can make a ref of it
  (`invalid-identifier`), and is neither a directory of a branch held nor
  held under one, as `a` and `a/b` would be (`already-exists`). A start
  point that names no commit is refused (`no-match`).
- **Output:** a line for each change, as `Moved branch main from <id> to
  <id>.`, then `Operation <id>.`, IDs to 12 digits; with `--json`, the
  operation as `cst op show --json` prints it.
- **Refused:** a remote-tracking name, which import alone writes until N5
  (`unsupported-feature`); `-d` with `-f` or `--local`, a write with `-l` or
  `--format`, and more than a name and a start point
  (`usage-conflicting-options`).

### 2.5 Reading the operation log

`cst op log [-<n> | -n <n> | --max-count=<n>] [--json]` lists the
operations the current heads reach through parents, newest first, each
before every operation it follows. Each shows its ID, `(current)` on each
current head, and its actor, time and command, where it has them.
`cst op show [<operation>] [--json]` shows one, the current one by default,
or the one a prefix of at least 4 hex digits of its ID names, with its
parents and its view: both chains' heads and every name. With several
current heads there is no current operation, since their merge (§3.3) is
no operation, so `cst op show` without one is refused (`ambiguous-match`),
naming them. `--json` prints
`causet.operations/v1` and `causet.operation/v1`. Both read the store alone.

**Where Git cannot be matched:**

- **`HEAD`.** With a detached `HEAD`, `git branch` lists
  `(HEAD detached at <id>)` first, under `--format` too. `HEAD` is no name,
  so `cst branch` never lists it.
- **A symbolic ref to a ref that becomes no name,** such as a branch naming
  `HEAD` or `refs/stash`, is snapshot only (§4.1), so neither command lists
  it, though Git does.
- **Replacement.** Git reads an object through `refs/replace/`, and a native
  repository never does: the equality tests compare with Git's
  `--no-replace-objects`
  ([commits.md §7.1](commits.md#71-what-native-history-does-not-carry)).

### 2.6 Undoing and restoring

`cst op undo [<operation>]` and `cst op restore <operation>` are cst's own
writes over the operation log (ADR-0047 decision 12, #425). Each writes
exactly one operation that follows the current heads, as every write does
(§3.2), so each can itself be undone, and neither changes an earlier
operation. An operation is named as `cst op show` names one, by a prefix of
at least 4 hex digits of its ID.

- **`cst op restore <operation>`** writes that operation's view: every name,
  its local mark, and both chains' heads.
- **`cst op undo [<operation>]`** reverses that operation's change, the
  current one by default, refused with several current heads as
  `cst op show` is (`ambiguous-match`). An operation records only the view
  it leaves, so its change is the step from the view before it, its parents'
  merge (§3.3), to its own. The view undo writes is:
  - **Each name** merged 3-way, as §3.3 merges sides: the base is the
    undone operation's view, the first side the current view and the second
    the view before it. So a name nothing has moved since goes back, a name
    the undone operation left alone stays as it is now, and one moved again
    since is conflicted, naming where it is now and where it was before,
    until `cst branch` chooses (§2.4). Its local mark follows the same rule.
  - **Each chain of the fact log,** whose heads are joined by union and never
    merged 3-way, takes the current heads, less the undone operation's, with
    the heads before it, less any that is an ancestor of another. A chain the
    undone operation left alone stays as it is now. When nothing has built on
    the entries the undone operation added, its facts are current no more.
    When entries written since have, they and its facts stay, and undo says
    so on stderr, for each such chain:
    `warning: the shared facts operation <id> added stay current: entries written since build on them`,
    or `the local facts`. The entries it added are those its heads reach
    and the heads before it do not, so an operation that moved a chain back,
    as an undo does, added none.
    Undo writes no entry. Native fact writes add facts and never retire one
    ([facts.md §4.4](facts.md#44-recording-facts-natively)), and whether
    undo should retire the facts later entries keep is #526's.

  Undoing an undo reverses it, so `cst op undo` twice leaves the view it
  started from.
- **The actor** is declared as `cst branch`'s is (§2.4), and the command is
  every argument after the program's name, `op undo …` or `op restore …`.
- **Output:** a line for each change, as `cst branch` says its own, each
  name in order of kind, then of name: `Created branch topic at <id>.`,
  `Moved branch main from <id> to <id>.`, `Deleted tag v1 (was <id>).`,
  `Resolved branch main (conflicted: …) to <id>.`,
  `Conflicted branch topic: absent, <id>.`, `Branch topic is local.` and
  `Branch topic is not local.`;
  then for each chain whose heads moved
  `Moved the shared fact-log heads from <ids> to <ids>.`, with `none` for
  no head; then `Operation <id>.`, IDs to 12 digits. With `--json`, the
  operation as `cst op show --json` prints it.
- **Nothing to write.** When the view would be the current one, and one
  operation, the one current head, holds it, no operation is written: undo
  prints `Nothing to undo: the current view already leaves operation <id>'s change undone, so no operation was written.`,
  restore `The current view is already operation <id>'s, so no operation was written.`,
  and with `--json` each prints the current operation. With several current
  heads the write is also their merge, so it is written.
- **Refused:**
  - undoing an operation with no parent, import's into a new store, whose
    undoing would leave no name (`precondition-not-met`);
  - a view without the branch the snapshot's `HEAD` names, which the current
    view holds, as `cst branch -d` refuses it (`no-match`). A view in which
    that branch is conflicted is written, as a concurrent write can leave
    it, and `cst branch -f` chooses (§2.3);
  - `cst op restore` without an operation (`usage-missing-argument`), and
    either given more than one (`usage-conflicting-options`);
  - every other option (`usage-unknown-option`).

  A refusal writes nothing.

### 2.7 Writing tags

`cst tag` writes tags (ADR-0047 decision 12, #426), each invocation exactly
one operation (§3.2), as `cst branch` writes branches (§2.4):

- **`cst tag <name> <object>`** creates a lightweight tag: a tag that names
  the object itself. The object is required, as `cst branch`'s start point
  is, and may be a commit, a tag, a tree or content, as `git tag` takes one.
  A tag that exists is refused (`already-exists`).
- **`-a`, `--annotate` or any `-m <message>`** creates an annotated tag: a
  native tag ([commits.md §4](commits.md#4-native-tags)), stored in the
  operation's container, that the name targets. It is made as
  commits.md §4.2 requires of a tag made natively:
  - **Its message** is what `git tag` writes for the same `-m` messages:
    each a paragraph, joined by a blank line, cleaned up as Git's default
    `strip` mode cleans one, with `#` as the comment character. An empty
    message is written as an empty message, as Git writes one. `-a` without
    `-m` is refused (`usage-missing-argument`): nothing opens an editor.
  - **Its tagger** is the operation's actor in form `00`: `Name <email>`
    split as Git splits an identity, or the whole actor as the name with an
    empty email, as `claude-opus-5-5 <>`; at the operation's clock time and
    offset `+0000`. An actor that is neither is refused
    (`invalid-identifier`).
  - **Its one actor** is the operation's, with its kind and `for`, in the
    role `generated` when it is an agent and `authored` otherwise.
- **`-f` or `--force`** creates the tag or moves it there; choosing a side
  of a conflicted tag is that write, as for a branch (§2.4).
- **The actor** is declared as `cst branch`'s is (§2.4), and the command is
  every argument after the program's name.
- **A new name** keeps Git's rules for `refs/tags/<name>`
  (`git check-ref-format` and `git tag`'s own: not `HEAD`, and not beginning
  with `-`), and the directory rule of §2.4 among tags
  (`invalid-identifier`, `already-exists`).
- **What no name names.** An operation, a fact, a fact-log entry, a ref
  snapshot or an annotation is refused (`invalid-identifier`), before
  anything is written: no name may reach the operation log (§7), and the
  fact log is reached through its heads alone.
- **Output:** a line for each change, as §2.6 words them, as
  `Created tag v2 at <id>.` or `Moved tag v2 from <id> to <id>.`, the ID of
  an annotated tag its native tag's; then `Operation <id>.`. With `--json`,
  the operation as `cst op show --json` prints it.
- **Refused:** a write with `-l` or `--format`, and more than a name and an
  object (`usage-conflicting-options`); deleting a tag, a message from a file
  or an editor, signing, and Git's other options (`unsupported-feature`);
  every option Git does not have (`usage-unknown-option`).

A re-import moves a tag written natively back to the original's, as it
moves every name (§4.2).

## 3. Operations

### 3.1 Encoding

An **operation** records one change to a clone's names or facts, with
everything it leaves (decision 10). Its body:

```
parents    varint           the number of parent operations
parents ×  33 B             each an operation, in byte order
actor      optional actor   who ran it: an action's actor (facts.md §2.1)
time       optional time    when it ran (facts.md §2.2)
command    varint           the number of arguments
command ×  bytes            the command's arguments, after the program's name
view                        what it leaves
```

A **view** is every name and the heads of both chains of the fact log:

```
shared     varint, then 33 B ×   the shared chain's heads, in byte order
local      varint, then 33 B ×   the local chain's heads, in byte order
names      varint                the number of names
names ×    name                  §2.2, in order of kind, then of name in byte order
```

**The rules:**

- Lists hold nothing twice. No head is an ancestor of another head of its
  chain, and each is an entry of that chain's scope.
- No two names share a kind and a name.
- An operation has at least one parent, except import's into a new store
  (§4.2).
- An operation that a command runs has an actor and a time. Import's has
  neither, so a fresh import is byte-identical
  ([storage.md §7](../native-store/storage.md#7-determinism)).
- **A body's encoding never changes within a type**
  ([objects.md §2](../native-store/objects.md#2-identity-input)). N3, which
  adds workspaces to the view (decision 10), defines a new type for it.

### 3.2 The operation heads

The clone's current state is held in one directory, `.cst/op-heads/`. It
holds one empty file for each **operation head**, named by the operation's
ID in 64 lowercase hex digits. It is the only mutable thing native history
has. A writer never takes a lock (decision 10):

1. **Write** the operation and every object it names, in a new container
   ([storage.md §4.2](../native-store/storage.md#42-several-containers)).
2. **Add** the operation's head file, created exclusively.
3. **Remove** the head file of each of its parents. One already gone is not
   an error.

Two writers that start from the same head therefore both add theirs, and
neither loses the other's: the clone has two heads until the next operation
merges them. A crash before step 2 leaves objects nothing names. A crash
between 2 and 3 leaves a head that is an ancestor of another, which every
reader skips.

**Reading.** The **current heads** are the clone's heads, less any that is an
ancestor of another. With one, its view is the **current view**. With
several, the current view is their merge (§3.3), which a reader computes
without writing anything. The next operation has all of them as parents, and
its view is that merge with its own change.

Every command reads that view, and every write, `cst branch`'s,
`cst tag`'s (§2.7), a provenance fact's
([facts.md §4.4](facts.md#44-recording-facts-natively)), `cst op undo`'s
and `cst op restore`'s (§2.6) or import's, is that next operation. A store with no `op-heads/`, which a build before the
operation log imported, has no current view: it is refused
(`precondition-not-met`), and is imported again into a new directory, as no
format compatibility is promised ([README](README.md)). Each writer writes
its container under a temporary name of its own, since writers take no lock
([storage.md §4](../native-store/storage.md#4-containers)).

This differs from ADR-0047's words, "the one mutable pointer: the current
operation". A pointer replaced by renaming loses one of two concurrent
writes: each writer reads the same operation, and the second rename wins.
A set of heads is jj's answer to the same problem, and keeps every write an
addition but for removing a head that another operation has superseded.

Other names under `.cst/` stay reserved
([objects.md §10](../native-store/objects.md#10-the-cst-directory)).

### 3.3 Merging concurrent operations

The **merge** of several operations, the **sides**, is a view:

- **The base** is the sides' latest common ancestors: the operations that
  are ancestors of every side, an operation counting as its own ancestor,
  and that are not ancestors of another such operation. With one, its view
  is the base. With none, the base is the empty view. With several, the
  base is their merge, by this rule, which ends because each step merges
  older operations.
- **Each name** is merged 3-way. Order the sides by byte order of their IDs,
  and take each name's value on each side and in the base, a missing name
  being one absent add. The merged value's adds are the first side's adds,
  then for each later side its adds and the base's removes. Its removes are
  the first side's removes, then for each later side its removes and the
  base's adds. That value is then simplified (§2.2), and a name that resolves
  to absent is left out.
- **A branch's local mark** is the base's, `00` when the base has no such
  branch, unless a side that holds the branch marks it otherwise; then it is
  that side's. A mark has two values, so every side that differs from the
  base agrees.
- **The fact log's heads** are the union of every side's, for each chain,
  less any that is an ancestor of another. Facts are never merged 3-way:
  their log is joined by union (facts.md §4.1).

So a name only one side moved takes that move, one both sides moved to the
same target takes it, and one they moved apart is conflicted. A later
operation resolves it by setting a resolved value.

### 3.4 Example

The operation import writes into a new store (240 bytes):

```
00                                                                  parents: 0
00                                                                  actor: none
00                                                                  time: none
01                                                                  command: 1
06696d706f7274                                                      "import"
01                                                                  shared heads: 1
0139deba682a85f74b9faafec22565ab90c4355eb7493f25d436cf990141a10409    the second notes commit's entry
01                                                                  local heads: 1
014ffcff81a6811eedbb80b62aef35a11eed15b5c8f5109c13f4bfc01f6c947a90    the local entry
04                                                                  names: 4
01 046d61696e 00                                                    branch "main", not local
01                                                                  adds: 1
01 01d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565  the example's native commit
02 027631 00                                                        tag "v1"
01                                                                  adds: 1
01 011d742c3ccb83c886824c7fcf70bfc01719a2c3c2aed3081a56923a50b7d14a67  the native tag
03 0b6f726967696e2f48454144 00                                      remote-tracking "origin/HEAD"
01                                                                  adds: 1
02 03 0b6f726967696e2f6d61696e                                      the name: remote-tracking "origin/main"
03 0b6f726967696e2f6d61696e 00                                      remote-tracking "origin/main"
01                                                                  adds: 1
01 01d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565  the example's native commit
```

Its ID is `f49d099ac0f5e00492724c8609ce1b5d955ee94233509392a943700322555726`.

Two operations follow it at once. Ada's, `666ae48c…b0b5`, moves `main` to
her commit. The agent's, `49a1a11f…f547`, deletes `main`. Their base is the
import's operation, and their merge holds `main` conflicted:

```
01 046d61696e 00                                                    branch "main", not local
02                                                                  adds: 2
00                                                                  absent: the agent's side, first by ID
01 0136ed38eb3ac4beb9513896a23becb6a197364390e245514082875e5f041c51fa  Ada's commit: her side
01 01d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565  removes: the example commit, the base
```

Every other name, which neither side moved, is as the import left it. Ada
then chooses her side, in an operation whose parents are both.

## 4. Import

### 4.1 Which refs become names

Every ref of the imported snapshot
([objects.md §6](../native-store/objects.md#6-ref-snapshots)) has exactly
one outcome (decision 9):

| Ref | Outcome |
| --- | --- |
| `refs/heads/<name>` | a branch `<name>`, not local; workspace branches such as `causet/ws/<slug>` included |
| `refs/tags/<name>` | a tag `<name>` |
| `refs/remotes/<name>` | a remote-tracking name `<name>`, such as `origin/main` |
| `refs/notes/causet` | facts: the shared chain ([facts.md §5.1](facts.md#51-the-notes)) |
| `refs/notes/vcs-lab` | facts with the legacy names ([facts.md §5.1](facts.md#51-the-notes)); otherwise snapshot only |
| `refs/causet/quarantine/*` | facts: parked disputed copies in the local chain ([facts.md §5.3](facts.md#53-local-facts)) |
| `refs/vcs-lab/quarantine/*` | as `refs/causet/quarantine/*` with the legacy names; otherwise snapshot only |
| `refs/causet/retention`, `refs/causet/resolutions/*`, every other ref under `refs/causet/` or `refs/vcs-lab/` such as checkpoints and rebase anchors | snapshot only; the facts keep what retention kept (§5) |
| `HEAD`, every other `refs/notes/*` ref, `refs/causet-remote/*`, `refs/stash`, `refs/replace/*`, `refs/bisect/*`, `refs/worktree/*`, and every other ref | snapshot only |

**Snapshot only** means the ref stays in the snapshot for the bridge, and is
never shown as a name. No outcome but a name is ever shown as one.

- **A direct ref** that becomes a name targets the native form of its
  object: the native commit or tag imported from a preserved one, and
  otherwise the object itself.
- **A symbolic ref** that becomes a name targets a name when its target ref
  is in one of the three namespaces, such as `refs/remotes/origin/HEAD`
  naming `refs/remotes/origin/main`. When it is not, the ref is snapshot
  only.
- `HEAD` is not a name: N2 has no working copy, and N3 defines what a
  workspace points at.

### 4.2 The import operation

An import that changes the current view writes one operation, after its
objects and before its snapshot, in its container:

- **Its view's names** are the snapshot's, by §4.1. They replace the names
  the clone had: a branch moved natively since the last import is moved back
  to the original's, as a re-import of a shadow should.
- **Its shared head** is the notes ref's entry, or none without a notes
  ref. The Git-backed reader reads the ref's tip alone, so a notes ref
  rewritten between two imports leaves no earlier tip's facts current
  (#423).
  **A fact recorded natively outlives the import** (#426): when facts that
  carry an actor, which only a fact recorded natively does
  ([facts.md §3.2](facts.md#32-the-record)), are current at the current
  view's shared heads and not at the notes ref's entry, import writes one
  more shared entry, the **carry entry**, and it is the shared head instead.
  Its parent is the notes ref's entry, or none without one; it adds those
  facts, in byte order, and retires none; and it has no actor and no time,
  as an entry import writes. So the imported facts are current as the
  Git-backed reader reads them, and beside them every fact the clone
  recorded since. The carry entry depends on its parent and the facts alone,
  so an import that finds nothing new writes the same one and leaves the
  view as it is.
  **Its local head** is the local entry this import wrote
  ([facts.md §5.3](facts.md#53-local-facts)), whose parents are the current
  view's local heads, or those heads when it wrote none; none in a new store
  without local facts.
- **It has no actor and no time**, and its command is `import`, whatever
  arguments it was given.
- **Its parents** are the current operation heads. Import into a new store
  has none,
  so a fresh import writes the same operation every time.
- **An import that would leave the current view as it is writes no
  operation,** so an import that finds nothing new adds nothing
  ([storage.md §4.2](../native-store/storage.md#42-several-containers)).

Adding its head file is import's last step: for an existing store it follows
the replacement of `snapshot`
([objects.md §10](../native-store/objects.md#10-the-cst-directory)), and for
a new store it precedes the rename of `.cst-import/`. An incremental import
equals a full one in every object but its operation, its local chain's
entry ([facts.md §5.3](facts.md#53-local-facts)), whose parents record the
clone's own history, and its carry entry, which records the clone's own
facts; it leaves the view the full one leaves but for the local chain's
heads, at which the same facts are current, and the carry entry, at which
the facts the clone recorded are current too. Import into a
store with several current heads follows them all, from their merged
view's local heads, as every write does (§3.2), unless it would leave
their merged view as it is: then it writes no operation, as above, and the
heads stay until the next write. Import into a store with none is refused,
as every command is.

An import into an existing store that stops after replacing `snapshot` and
before adding its head leaves the new snapshot beside the old view: `HEAD`
and every other snapshot-only ref are the new import's, and the names are
the earlier view's. The next import of the same original writes the
operation it did not, and leaves the two in agreement.

## 5. Reachability

An object is **reachable** when one of three roots reaches it (decision 11):

- **the names:** every target of every name in the current view, a
  conflicted name's adds and removes included;
- **the fact log:** both chains' heads in the current view, each entry's
  parents, and the facts it adds and retires;
- **the operation log:** every operation reached from the heads through
  parents, and everything its view reaches.

The current view is a head's view or the merge of the heads' views, so the
operation heads reach all three.
Everything a reachable fact names is reachable (facts.md §3.2), as is
everything a reachable object names by the store's rules: a native commit's
tree and parents, a native tag's target, a tree's entries. The ref snapshot
stays a root of its own for the bridge
([objects.md §6](../native-store/objects.md#6-ref-snapshots)).

So `refs/causet/retention` has nothing left to do in a native repository
(ADR-0025): a resolution's carrier commit and the blobs a record names are
reachable through the facts that name them. Import reads it, derives
nothing, and keeps it in the snapshot. N2 prunes nothing; garbage collection
is #326's (decision 16).

## 6. Reference vectors

[facts-vectors.json](facts-vectors.json) holds this part's examples with
[facts.md](facts.md#7-reference-vectors)'s: the four operations above, and
the merged view of Ada's and the agent's, with the operations it merges and
their base. Their inputs:

| Operation | Actor | Time | Command |
| --- | --- | --- | --- |
| import | none | none | `import` |
| Ada moves `main` | `Ada Lovelace <ada@example.com>`, human | 1762732900 +0100 | `branch --force main <her commit>` |
| the agent deletes `main` | `claude-opus-5-5`, agent, for `Ada Lovelace <ada@example.com>` | 1762732950 +0100 | `branch --delete main` |
| Ada chooses her side | Ada, human | 1762733000 +0100 | `branch --force main <her commit>` |

A commit's ID in a command is its native ID in full. The commands show the
shape of the field; `cst branch`'s options are N2's to define.

## 7. Verification

`cst fsck` checks every operation against these rules, every head file for
an operation the store holds, and that every target, head and parent is
held. A conflicted name is not corrupt: it is a state that `cst branch`
resolves.

It also checks that no fact names an operation. Only an operation's parents
and the heads directory name one, and no name, entry, commit or tag can, so
nothing an exchange sends (N5) reaches the operation log, as long as no fact
does: a fact may name any object, and a shared one is exchanged
(facts.md §3.4).
