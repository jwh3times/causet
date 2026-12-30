# Facts and the fact log

The second half of the [native history contract](README.md), with
[names and operations](operations.md). It defines the fact, the fact-log
entry, how a reader decides which facts it uses, and how import builds both
from cst's records in a Git repository. Its decisions come from
[ADR-0047](../adr/0047-build-n2-as-native-history-with-a-fact-log-and-an-operation-log.md)
decisions 5–8, 11, 13 and 14, and from
[ADR-0030](../adr/0030-define-conflict-policy-for-competing-causal-facts.md) for
disputes. No format compatibility is promised ([README](README.md)).

The examples extend the history of [commits.md](commits.md): a provenance
record on the example commit, replaced by a reviewed copy as
`cst metadata dispose --replace-local` replaces one, with the disposition
that settled it. The [reference vectors](facts-vectors.json) hold every
example whole (§7).

## 1. Object types

| Type | Object | Section |
| --- | --- | --- |
| `08` | fact | §3 |
| `09` | fact-log entry | §4 |

[operations.md §1](operations.md#1-object-type) adds `0a`, the operation.
The store holds all three as metadata objects, as it holds native commits
([commits.md §1](commits.md#1-object-types)): either one absent is corrupt,
and a writer stores them in form `00`. They are not Git objects, and have no
alias row. The shared chain's facts and entries go to every clone from N5
on; the local chain's, and operations, stay in the clone that wrote them
(§3.4).

## 2. Shared parts

### 2.1 An action's actor

An **action's actor** is who did something: who recorded a fact, wrote an
entry or ran an operation. It is
[commits.md §2.2](commits.md#22-actors)'s actor without its role, since an
action has no role to take:

```
actor    bytes            who: UTF-8, not empty
kind     optional u8      01: human; 02: agent
for      optional bytes   who an agent acts for: UTF-8, not empty
```

The rules of commits.md §2.2 hold: `00` and `03`–`ff` are corrupt kinds, an
absent kind is unstated, and `for` is present only with kind agent.

### 2.2 Times

A **time** is when an action happened: a form `00` signature's last two
fields ([commits.md §2.1](commits.md#21-signatures)), under its rules.

```
time     varint   seconds since 1970-01-01T00:00:00Z
offset   i16      the UTC offset, in minutes east of UTC
```

## 3. Facts

### 3.1 Encoding

A **fact** is a claim that arrives after the commits it names (ADR-0047,
decision 5). Its body begins with a state:

```
state     u8                00: a fact; 01: a parked fact
state 00:
  schema    bytes           the record's schema member, exactly
  actor     optional actor  who recorded it: an action's actor (§2.1)
  subject   optional 33 B   the object the record's note is attached to
  names     varint          the number of native IDs that follow
  names ×   33 B            each native ID it holds, the subject's included
                            (§3.2), in byte order
  record                    the rest of the body: the record in canonical JSON
state 01:
  reason    u8              §3.3
  reason 02:
    cause   u8              why import could not take the record (§3.3)
  reason 03:
    copy    varint          which copy of the record it is (§3.3)
  place     bytes           where the original held it (§3.3)
  id        optional bytes  the logical ID it carries
  bytes                     the rest of the body, byte for byte
```

A fact of state `00` is a record of one of
[`native/model`'s record families](../schemas/compatibility.md) with the
native ID of each object it names that the store holds, where its Git ID
stands in Git (§3.2). A **parked fact**, of state `01`, is
what import could not take as a record, or a disputed copy (ADR-0047,
decision 8), or a note container without its records (§5.2, 4). It is kept for the
bridge, and no reader uses it as a record.

### 3.2 The record

- **`record`** is the record in the canonical JSON profile
  ([`causet.canonical-json/v1`](../canonical-json/README.md)), UTF-8, with no
  line feed after it. It is the record a note holds, member for member, with
  its object IDs translated as below; nothing is added, so a listing's
  `attachedTo` is not in it.
- **Translation.** A string member is an **object ID** when the family's
  published schema gives it the object-ID pattern,
  `^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$`, directly or through its `oid` or
  `oidOrNull` definitions. In a fact it is the text form of the native ID of
  what it names, when the store holds that:
  - the native commit or native tag imported from a Git commit or tag, when
    there is one;
  - otherwise the store's object for that Git ID: a tree, content or a
    preserved Git object.

  A reader validates a fact through its Git record (§4.2), so
  `native/model`'s validators serve facts and Git records alike (decision
  5).
- **Required objects, and the rest.** `native/model`'s validators look for
  the object at some of a record's object IDs, its **required** ones, which
  `referenced_objects` in `native/model/src/schemas.rs` lists: a resolution's
  `resolutionCommit` and stage and result blobs are, and its
  `originatingCommit` is not. A disposition's `attachment` is required too. An
  object ID that is not required may name an object the original no longer
  holds, such as a commit collected since. When the store does not hold it,
  it stays in the fact as the record holds it, a Git ID, and `names` leaves it
  out (#532). The one exception is an ID that spells a native ID `names`
  lists: import parks its record (§3.3, cause `03`).
- **Telling them apart.** A string at an object-ID member is a native ID
  exactly when `names` lists it. Its length does not say, since a SHA-256 Git
  ID is as long as a native ID.
- **What is not translated.** Every other member stays as the record holds
  it, though it may look like an ID: a change's identity, including the
  `git:<commit>` form a commit with no `Change-Id` gets
  ([identity contract](../identity/README.md)); a logical ID; a digest, such as
  a disposition's `keptDigest`, a resolution's `signature` or a rebase's
  `planFingerprint`; and a ref name, such as a resolution's `ref`.
- **`schema`** equals the record's `schema` member, a current name or its
  legacy `vcs-lab.` alias.
- **`subject`** is the native form of the object whose note held the record,
  and absent for a record no note holds, such as a disposition.
- **`names`** lists every native ID the record holds at an object-ID member
  and the subject, each once. It is what reachability follows
  (operations.md §5), and readers find a fact's objects without parsing its
  JSON.
- **`actor`** is absent on an imported fact. A fact's ID depends on the
  record, and on which of its objects that are not required the store holds,
  so two clones that import it from different notes commits hold the same
  fact when they hold the same of those. The entry that adds it says who
  recorded it (§4). A fact recorded natively has an actor.

A record the profile refuses, such as one holding a fraction, cannot be a
fact; import parks it (§3.3).

### 3.3 Parked facts

| Reason | What it holds | `place` | `id` | The bytes |
| --- | --- | --- | --- | --- |
| `01` | a note import cannot read: over the note container bounds, not JSON, or not a `causet.note/v1` container | the attachment's Git ID | absent | the note, whole, as Git combines it (§5.2) |
| `02` | a record import cannot take: of a family or version it does not know, invalid by its schema, outside the canonical profile, requiring an object the store does not hold (§3.2), or holding an unheld object's ID that a reader would take for a native one (cause `03`) | the attachment's Git ID | the record's `id`, when it is a string | the record's JSON text, as the note holds it |
| `03` | a repeated copy: a record that gives what an earlier record of the same note gave, a fact or a parked fact of reason `02` | the attachment's Git ID | the record's `id`, when it is a string | the record's JSON text, as the note holds it |
| `04` | a disputed copy, under `refs/causet/quarantine/` | the ref's name after `refs/causet/quarantine/`: the source lineage, `/`, and the record ID | the record ID in the ref's name | the ref's blob, whole |
| `05` | an empty container (§5.2, 4) | the attachment's Git ID | absent | the stored note with the elements of its `records` array removed, unchanged if already empty |

`00` and `06`–`ff` are corrupt. The attachment's Git ID is the note's path
with its fan-out removed, in lowercase hex. A record's JSON text is its
element of the container's `records` array in the note's text (§5.2), from
its first byte to its last. A parked fact is never translated, names nothing,
and has no actor.

A parked fact of reason `02` holds its **cause**, the byte after its reason:
why import could not take the record. It is the first of these checks the
record fails, in this order (§5.2, 2):

| Cause | Name | The record |
| --- | --- | --- |
| `01` | `invalid` | the validators refuse it: not of a note-record family, of a version this build does not know, or invalid by its schema |
| `02` | `non-canonical` | the validators accept it, but it is outside the canonical profile: it holds a fraction, a number beyond 2^53 − 1, or negative zero |
| `03` | `missing-object` | its attachment, or a required object (§3.2), is one the store does not hold; or an object ID the store holds nothing for spells a native ID in the fact's `names`, which a reader would take it for |

A parked fact of reason `03` holds its **copy number**, the varint after its
reason: which copy of the record it is, counting in the note's order from
the one that gave the fact, which is the first. So the second copy holds `2`
and the third `3`, and each copy is a fact of its own, though its other
parts are the same (#568).

A parked fact of reason `02` with no cause, or with cause `00` or
`04`–`ff`, is corrupt, as an unknown reason is, and so is one of reason
`03` with no copy number, or one below `2`. A parked fact of any other
reason holds no cause, and none but `03` holds a copy number. The causes are kept in one place, `Cause` in
`native/history/src/fact.rs`. The cause tells a record parked on purpose from
an import bug: the
original's `metadata validate` reports a missing attachment or referenced
object as an error, and the copy runs the same validators against its own
store and finds the same object missing. So a record parked as
`missing-object` that the copy's validators accept is an import bug, unless
an object ID of it spells a native ID, as the table says.

### 3.4 Scope

A fact's scope is its family's, as the registry in `native/model` defines it
(ADR-0047, decision 6), and it decides which chain of the fact log records
the fact (§4):

| Facts | Chain |
| --- | --- |
| records of the note-record families, and parked facts of reasons `01`–`03` and `05` | **shared**: exchanged with other clones from N5 on |
| dispositions (`causet.disposition/v1`), and parked facts of reason `04` | **local**: the clone's own, never exchanged |

No other family is a fact in N2. The worktree-private journals and forecasts
stay files of their working copy, and workspaces wait for N3.

### 3.5 Example

The provenance record that declares A U Thor the author of the example
commit, imported from its note (417 bytes):

```
00                                                                  state: a fact
146361757365742e70726f76656e616e63652f7631                          schema "causet.provenance/v1"
00                                                                  actor: none
0101d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565  subject: the example's native commit
01                                                                  names: 1
01d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565    the example's native commit
7b226163746f7273223a5b…7d                                           the record, 326 bytes
```

The record, whose `commit` held the Git ID `2425d53e…a887`:

```json
{"actors":[{"actor":"A U Thor <author@example.com>","role":"authored"}],"carriedFrom":[],"changeId":null,"commit":"d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565","createdAt":"2005-04-07T22:13:13.000Z","id":"prov_0e79j2dns3a1b2c3d4e5f","origin":"declared","schema":"causet.provenance/v1","type":"provenance"}
```

Its ID is `bce55fc72f7ff26d687608081068f4b9a8ca558b0fef1dcec89a7d2cf70937e2`.

## 4. The fact log

### 4.1 Entries

The **fact log** is two chains of entries, one per scope (§3.4), each joined
by union (ADR-0047, decision 7). An entry's body:

```
scope      u8               01: shared; 02: local
parents    varint           the number of parent entries
parents ×  33 B             each an entry of the same scope, in byte order
adds       varint           the number of facts it adds
adds ×     33 B             each a fact, in byte order
retires    varint           the number of facts it retires
retires ×  33 B             each a fact, in byte order
actor      optional actor   who wrote it: an action's actor (§2.1)
time       optional time    when (§2.2)
```

A fact is **current** at one or more heads when some entry A that the heads
reach adds it, and no entry that the heads reach retires it with A among its
ancestors. An entry reaches itself and is its own ancestor. So a retire
removes only the adds it has seen, and an add made on a fork concurrent with
the retire survives the join, as an observed-remove set keeps it. A join
never brings back a fact that one side retired and the other merely kept.

Current is not held. The store **holds** every fact an entry has added, and
a retired fact stays held and reachable (operations.md §5); it is only no
longer current.

**The rules:**

- Lists are in byte order with nothing repeated, and every fact an entry adds
  or retires has the entry's scope.
- An entry adds no fact current at its parents, and retires only facts
  current there.
- An entry written natively has an actor and a time, and adds or retires at
  least one fact. An imported entry may have neither, and may change nothing
  (§5.1).

**Why entries retire.** ADR-0047 decision 7 has entries only add. But the
Git-backed reader reads the tip of `refs/notes/causet` alone, and a note can
lose a record: `cst metadata dispose --replace-local` replaces one, and a
duplicated ID is repaired by editing the note. A log that only grew would
keep every replaced record, and disagree with the original about every
dispute it settled. A retired fact stays held and reachable, though no longer
current, so the log still records what a clone learned, and when.

**Why two chains.** ADR-0047 decisions 7, 10 and 11 speak of one chain and
its head. But decision 6 gives each fact its family's scope, and a
clone-local disposition must never travel with the shared facts N5 sends.
In one chain, an entry that names a local fact, or has a local entry among
its ancestors, could not be sent whole. Two chains keep what is exchanged
closed under parents.

### 4.2 Which facts a reader uses

A reader reads the facts current at both chains' heads in the current view
(operations.md §3.2). Import's view names the notes ref's entry as the
shared head (operations.md §4.2), or the carry entry on top of it when the
clone holds facts recorded natively (§4.4), so a notes ref rewritten
between two imports leaves its old history's entries held and their facts
no longer current, as the Git-backed reader reads the new tip alone.

The record source hands `cst provenance` and `cst receipts` every current
fact of state `00` that a note held, one `causet.note/v1` container per
subject, as the Git-backed source hands over every record a note holds:
neither command judges records, there or here. A container lists its
records in order of `createdAt`, then of their bytes, since a fact keeps
no position in its note. The readers that judge records, such as
`cst metadata validate`, apply this section's rule. A current fact of
state `00` is **used** when the record is valid and its logical ID is not
conflicted:

- **Valid** means `native/model`'s validators accept the fact's Git record
  (§6), with its attachment, in the Git algorithm of the import's snapshot,
  as the Git-backed reader runs them over the original's records. They
  check an object ID's length and the kind of object it names, so they read
  Git IDs, never native ones. A check that reads a ref or a retention
  commit, such as a resolution's, reads the snapshot and the objects it
  names.
- **A logical ID is conflicted** when two or more facts current in the
  shared chain carry it, each of state `00` or parked for reason `02` or
  `03`; or when a parked fact of reason `04` current in the local chain
  carries it (ADR-0047, decision 7; ADR-0030). Every copy is then unused
  until the dispute is settled. A logical ID is the record's `id` member,
  across the note-record families; dispositions are not checked against
  them.

These are the Git-backed reader's rules, `record-id-conflict` and
`parked-record-conflict`, restated over facts. The parked facts of reason
`03` keep a record that one note holds more than once conflicted, and
counted as often as the note holds it, as the Git-backed reader counts every
copy.

**Dispositions** name records by their **Git digest**: the SHA-256 of the
record and its attachment as `native/model`'s `record_digest` writes it,
with Git IDs. A reader computes a fact's Git digest from its Git record
(§6). A disposition settles nothing by being current; as in Git, settling a
dispute changes the shared chain, and the disposition records what was
decided, so a later import or exchange does not raise it again.

### 4.3 Example

The entry imported from the second notes commit, which replaced the record of
§3.5 by its reviewed copy (149 bytes):

```
01                                                                  scope: shared
01                                                                  parents: 1
016aaf5d41520d346c8446321544baa882b3e154766fa6b4cb417a6394778cdddc    the first notes commit's entry
01                                                                  adds: 1
01ca02fe39fb7ee0c598c1fa9ce10caf584de19a00ea71568dd2f9f5f3d7da8ed5    the reviewed copy
01                                                                  retires: 1
01bce55fc72f7ff26d687608081068f4b9a8ca558b0fef1dcec89a7d2cf70937e2    the record of §3.5
01                                                                  actor: present
2243204f204d6974746572203c636f6d6d6974746572406578616d706c652e636f6d3e  actor "C O Mitter <committer@example.com>"
00                                                                  kind: unstated
00                                                                  for: none
01                                                                  time: present
c8e2d69204                                                          time 1112912200
fe5c                                                                offset −420
```

Its ID is `4bdf04e317551be65133573a27fc90d6e7f822f2f5185a6c019d12e73238583e`.
At it, the reviewed copy and the parked fact of an unknown version that the
first entry added are current. The record of §3.5 is retired: still held,
and no longer current.

### 4.4 Recording facts natively

`cst provenance declare` and `cst provenance review` record provenance facts
in a native repository (ADR-0047 decisions 3 and 12, #426), behind
`CAUSET_EXPERIMENTAL=native`. Each writes, in one container:

- **one fact** of state `00`: a `causet.provenance/v1` record, `origin`
  `declared` and `carriedFrom` empty, attached to a native commit, which is
  its `commit`, its subject and its one name. Its `changeId` is the native
  commit's change ([commits.md §3](commits.md#3-native-commits)), or null.
  Its actor is the command's (§2.1);
- **one shared entry** that adds that fact and retires none, whose parents
  are the current view's shared heads, with the command's actor and the
  clock's time at offset `+0000`;
- **one operation**
  ([operations.md §3](operations.md#3-operations)) whose view is the
  current one with that entry as the only shared head.

So `cst op undo` of the write takes the fact out of the current view when
nothing has been written on the fact log since; when entries written since
build on its entry, the fact stays current and undo warns
([operations.md §2.6](operations.md#26-undoing-and-restoring), #526). A
re-import keeps the fact current through its carry entry
([operations.md §4.2](operations.md#42-the-import-operation)). No write
changes a native commit's ID, as decision 5 has it: a fact is never a field
of a commit.

- **`cst provenance declare <commit>`** takes what the Git-backed command
  takes: the record's actors from `--authored-by`, `--generated-by` and
  `--reviewed-by`, and `CAUSET_AGENT` as a `generated` actor, with `--kind`
  and `--for` describing the one actor when exactly one is declared. The
  record is the one the Git-backed command writes, its IDs native. Who
  records the fact is `--actor <name>`, whose kind is unstated, or without
  it the agent `CAUSET_AGENT` names; with neither the write is refused
  (`usage-missing-argument`). A commit that has provenance already is
  refused (`already-exists`), as the Git-backed command refuses one.
- **`cst provenance review <commit>`** records a review, which always
  arrives after its commit (decision 3), so it is written beside any
  provenance the commit has. The reviewer records it: `--actor <name>`, with
  `--kind human|agent` and `--for <name>`, or the agent `CAUSET_AGENT`
  names, as `cst branch` declares its actor
  ([operations.md §2.4](operations.md#24-writing-branches)). The record's one
  actor is that reviewer in the role `reviewed`, with its kind and `for`. A
  commit that a current record already names the same reviewer on, in the
  role `reviewed`, is refused (`already-exists`), whether a review or a
  declaration wrote it. In a Git-backed repository the command is refused
  (`unsupported-feature`), and #525 is its Git-backed form.
- **What no fact names.** A subject that resolves to an operation, a fact, a
  fact-log entry, a ref snapshot or an annotation is refused
  (`invalid-identifier`) before anything is written: a shared fact is
  exchanged, and nothing exchanged may reach the operation log
  ([operations.md §7](operations.md#7-verification)). Any other object that
  is not a commit is refused (`not-found`).
- **A note no record can join.** Both commands are refused where the
  Git-backed `cst provenance declare` refuses to write the record into the
  commit's note, with its code: `wrong-record-family` for a note that is JSON
  but no `causet.note/v1` container, which is a parked fact of reason `01`
  (§3.3), and `resource-bound-exceeded` for a note that is over a note
  container bound, or that the record would take over it. The bounds measure
  both the stored note (§5.2) and the whole note the Git-backed command
  would write, including its final newline. The copy starts with the current
  parked note of reason `01` or empty container of reason `05` (§5.2, 4), or
  the default empty container when neither is present. It adds every current
  record of the commit, including those recorded here, and the proposed
  record. An undo or restore selects the container and records together
  through the view's shared heads.
  This refusal comes after `already-exists`. Beside a note that is not JSON, or is
  only whitespace, the fact is recorded as beside no note: it retires
  nothing, and the inventory (§5.6) and the bridge (§6) join the two (#566).
- **Output:** the document the Git-backed `cst provenance declare` prints,
  `commit`, `changeId` and `provenance`, its IDs native, with `operation`,
  the ID of the operation written. A refusal under `--json` is the failure
  envelope, and writes nothing.

## 5. Import

### 5.1 The notes

Import builds the shared chain from the notes history (ADR-0047, decision 8).

- **The notes ref** is `refs/notes/causet`, or `refs/notes/vcs-lab` in a
  repository that uses the **legacy names**: one whose snapshot holds neither
  `refs/notes/causet` nor a ref under `refs/causet/`, which the Git-backed
  cst refuses until it is migrated. A migrated repository holds both names, and
  import reads only the current ones, as the Git-backed reader does
  (decision 8). When the snapshot has no notes ref, the shared chain is
  empty.
- **One entry per commit** of its history: every commit the notes ref
  reaches through parents, as Git parses them. Its parents are its notes
  commit's parents' entries.
- **Its facts** are the notes commit's tree, read as §5.2 says. The entry
  adds the facts the tree gives that are not current at its parents, and
  retires those current there that the tree does not give. So the facts
  current at each entry are exactly what the Git-backed reader would read
  at that commit, but for a tree stored out of Git's order (§5.2).
- **Its actor** comes from the notes commit's committer line, as
  [commits.md §5.2](commits.md#52-deriving-a-native-commit) derives an
  author's actor: no kind, and no actor when that is empty or there is no
  line. **Its time** is the line's time and offset when the line is in form
  `00`, and absent otherwise.
- **The head** of the shared chain is the notes ref's commit's entry, or,
  in a clone holding facts recorded natively, the carry entry on top of it
  ([operations.md §4.2](operations.md#42-the-import-operation)).

A notes commit is a carrier commit: it gets an entry, and no native commit
unless a root reaches it too
([commits.md §5.1](commits.md#51-which-commits-and-tags)).

### 5.2 Reading a note

A notes tree is read as the Git-backed reader reads it: a note's path is its
attachment's Git ID, in 2-digit fan-out directories, in either case. Only a
regular file is a note: a tree, a symbolic link or a commit at a note's path
gives no fact, since Git's `notes.c` reads none of them as a note and the
Git-backed reader reports nothing for one, so the copy reports what the
original reports (#428). The entry itself stays in the notes commits the
store holds.

An attachment has **one note** in a tree. `git notes` writes one path for
it, but a tree may spell its ID at several, flat and fanned out or in both
cases, and Git combines what they hold as it loads the tree (#531). Import
combines them alike, from that tree alone, in byte order of path. That is
the order of every tree Git writes; in a tree whose entries are stored out of
it, Git goes by the stored order, and import still by path. It starts from
the first, and each later one in turn:

- adds nothing when it is empty, is not content, or is byte for byte the text
  so far;
- replaces a text so far that is empty or not content;
- otherwise is appended: the text so far loses one trailing line feed, if it
  has one, and then two line feeds and the later one's bytes follow.

So two containers that differ are together one note that is not a readable
container, and no record in them is read.

A note's **text** is its bytes decoded as UTF-8, with replacement, without the
ECMAScript whitespace around them. A byte order mark, U+FEFF, is such
whitespace, and U+0085 is not. `noteContainerBytes` measures the note's bytes
before either step, and a note over it is never decoded. Every Git-backed
reader and writer of a note takes its text by the same rule (#563).

Each note gives facts:

1. **A note that is not a readable container** is one parked fact of reason
   `01`.
2. **Each record** in its `records` array, in order, is a fact when import
   can take it: of a note-record family, in a version this build knows,
   valid by its schema, inside the canonical profile, with its attachment
   and every required object (§3.2) in the store, and with no unheld object's
   ID that spells a native ID in the fact's `names`. Otherwise it is a parked
   fact of reason `02`, whose cause is the first of those checks it fails
   (§3.3).
3. **A record that gives what an earlier record of the note gave** gives a
   parked fact of reason `03` instead, with its copy number (§3.3), so every
   copy is counted and its logical ID stays conflicted. What it repeats is a
   fact, whether or not its text is the earlier record's, or a parked fact of
   reason `02`, which holds the text, so there the text is the same (#568).
   Both name their attachment, so no record of another note in the tree can
   give them.
4. **A readable container whose `records` array is empty** is one parked fact
   of reason `05`, whether or not the store holds its attachment. No record
   stands for the note, and the Git-backed reader counts it and checks its
   attachment all the same (#533).
   **A nonempty container** also gives an empty container of reason `05`
   when it has any member besides `schema` and `records`, or uses the legacy
   schema name. These affect the size of a rewrite (§4.4). Import keeps the
   combined bytes, cutting out the first element through the last, inclusive,
   from the last `records` array. This preserves whitespace around the elements
   and the original bytes before UTF-8 replacement. A standard container
   holding only the current schema and records needs no such fact.

   A view imported by a build that kept only the records of a nonempty
   container has no fact for its other members. Re-importing the original
   supplies that fact for the new view. Restoring an earlier view still
   measures only what that view holds.

A record that is valid by its schema but not by the checks across records,
such as a resolution whose ref is missing, is still a fact: the reader's
validators reject it, as the Git-backed reader's do (§4.2).

### 5.3 Local facts

The local chain holds the original's **local facts**, which are:

- a parked fact of reason `04` for each ref under `refs/causet/quarantine/`,
  or `refs/vcs-lab/quarantine/` with the legacy names (§5.1), whose
  remainder is a source lineage and a record ID. Its bytes
  are the content the ref names, and empty when it names anything else: the
  Git-backed reader parks a record by the ref's name alone. Other refs there
  are snapshot only;
- a fact for each disposition in `causet/dispositions.json` under the
  original's common directory, or `vcs-lab/dispositions.json` with the legacy
  names (decision 8), so the copy settles what its
  original settled. A file import cannot read, and a disposition it cannot
  take by §5.2's tests, give nothing: the Git-backed reader reports and
  ignores them, and no reader's answer depends on a disposition (§4.2).
  A disposition's tests are those of its published schema,
  [`causet.disposition/v1`](../schemas/disposition.v1.schema.json), and its
  one object ID is its `attachment`, which a reader translates as a record's
  (§3.2). Each object a disposition names is a root of import's walk, as a
  record's is (§5.5).

Each import writes **at most one local entry**, with no actor and no time.
Its parents are the local chain's heads in the current view of the store it
adds to (§4.2), none in a new one. It adds each local fact not current there, and retires each
fact current there that the original no longer gives, as the shared chain's
entries do (§5.1). So the facts current in the local chain are always the
original's local facts, and a dispute settled on the original after an import
is settled on the copy by the next. An import that would change nothing
writes no entry. A fresh import with no local facts writes none either, and
the local chain is empty.

### 5.4 What is not imported

- **`workspaces.json`** waits for N3, and `migration.json` is not read: a
  native repository has no migration window, and import reads current and
  legacy names alike (decision 8).
- **Refs that carry no record** give no fact: `refs/causet/retention` and
  `refs/causet/resolutions/*`, whose commits the facts that name them keep
  reachable (operations.md §5), and every other ref under `refs/causet/` and
  `refs/vcs-lab/`. [operations.md §4.1](operations.md#41-which-refs-become-names)
  assigns every ref.
- **Worktree-private records,** under the original's Git directory, are never
  read.

### 5.5 Which commits facts reach

Every commit and Git tag a fact's object IDs name is a root of import's walk
([commits.md §5.1](commits.md#51-which-commits-and-tags)), and so gets a
native commit or tag, except a **resolution's** `resolutionCommit`, which is
also its subject. That commit is a carrier, made only to keep a resolution's
blobs, so it stays a preserved Git object, which the fact names, unless
another root reaches it.

Import therefore reads the records before it derives commits: the object IDs
in the records it can take are roots, but for those naming nothing the store
holds, and each record is translated once the roots' native commits exist.
Only then can import tell that an unheld ID spells a native one, so a record
parked for that alone (§3.3, cause `03`) has given its roots all the same.

**A fact keeps reachable what import brought; it brings nothing.** An import
brings only what the original's refs and its worktrees' `HEAD`s reach at the
time, and removes nothing an earlier import brought
([ADR-0045](../adr/0045-build-n1-as-a-whole-content-store-with-lossless-git-import.md),
decisions 2 and 3; [objects.md §9](../native-store/objects.md#9-the-alias-map)).
A Git repository also answers for objects no ref reaches until it collects
them, so its validators may find a required object, or a note's attachment,
that the copy lacks. The copy then parks the record as `missing-object` and
reports a `missing-referenced-object` or a `missing-attachment`, as the
original would once it collected them. cst retains what a record requires as it
publishes the record (ADR-0025). For records published before it did,
`cst metadata retain --apply` on the original, before the import, keeps the
objects of each record it accepts, but not of a quarantined one, such as a
record whose ID is conflicted. An attachment whose note holds no record needs
a ref that reaches it.

### 5.6 The metadata inventory

`cst metadata status` and `cst metadata validate` on a native copy make the
Git-backed report with the same validators, over the same records:

- **The records** are the shared chain's current facts, each as its Git
  record (§6) in a note container on its attachment, and its parked facts of
  reasons `01`–`03` as their bytes at their place, so a note or record the
  original reports is reported alike. A parked fact of reason `05` is an
  empty container on its attachment, which is counted and checked as any
  note's is. Where that object has a record too, as when one is recorded
  natively (§4.4), the empty container is not counted beside the record's, as
  the Git-backed command writes the record into that note. It raises no
  `parked-fact` warning, since it holds no record a reader could use. A
  parked fact of reason `01` that is not JSON joins the record's container in
  the same way, as the record the Git-backed command makes of it,
  `{"type":"legacy-note","text":…}`, before the others: its text is the
  note's (§5.2), and a note that is only whitespace adds no record. A note
  of reason `01` that the records cannot join, as §4.4 has it, stays a note
  of its own beside theirs. That happens when a record was there before the
  note, when records written at the same time cross a bound only together,
  since each write measures the view it started from, or when an earlier
  build wrote the record (#566). A container the copy makes of records is
  stored nowhere, so neither bound of a stored note applies to it, here or
  for `cst provenance` and `cst receipts`. Its records are read however long
  native IDs or decoding made them (#563), and however many there are: a
  record made natively outlives a re-import
  ([operations.md §4.2](operations.md#42-the-import-operation)), so beside
  a full imported note it makes one more than `noteContainerRecords` (#575).
  Both bounds still hold for a note the original stored, which is a parked
  fact of reason `01` when it is over one, and for a write (§4.4). A parked
  fact of reason `02` or `03` that the validators accept, such as a record
  holding a fraction, is reported unused with a `parked-fact` warning naming
  its reason, since no reader uses it (§3.3). Beside its `attachment`, the
  warning carries the reason as a property, `reason`, its two digits as a string (`"02"` or
  `"03"`), so a reader need not parse the message for it. A reason-`02`
  warning also carries the cause by its name, `cause` (`"non-canonical"`),
  and its message names it, as in "reason 02, a record import cannot take:
  outside the canonical profile". A reason-`03` warning has no `cause`
  property.
- **The quarantine** is the local chain's parked facts of reason `04`, and
  **the dispositions** its disposition facts, as Git records, in order of
  `decidedAt`, then of `id`, in a registry of `causet.dispositions/v1`. A
  registry or disposition import could not take gave no fact (§5.3), so the
  copy lists only those it took, and reports no diagnostic for the rest. A
  disputed copy whose fact holds no bytes is reported as a missing parked
  blob, whether its ref named no content or empty content. Resolution and checkpoint refs are read from the
  snapshot, and the lineage from the root commits its branches, tags and
  remote-tracking names reach, by their Git IDs, so it is the original's.
- **What a native repository does not have is reported empty**: tracked
  specification manifests and worktree-private state, which wait for N3's
  working copy, and the workspace registry, which is not imported (§5.4).
  No migration warning arises.
- **Names.** Records are reported under the current names, whichever names
  the original kept them under: a native repository has no migration window.
- **IDs.** Each Git ID the report shows is shown as the native ID of what it
  names, as `cst provenance` shows it, or as it is when the store holds
  nothing for it; record digests are Git digests (§4.2), and the lineage's
  ID is the original's.

## 6. The bridge

A fact's **Git record** is its record with every native ID its `names` lists
translated back to the Git ID of what it names
([commits.md §7](commits.md#7-the-git-encoding)), and every other object ID
as it is, a Git ID already (§3.2). Its subject's Git ID is its attachment. It
has the original record's Git digest (§4.2), though not its note's bytes: the
canonical profile reorders members, and the bridge writes the note container
(N6). One order is put back: a resolution's
`base`, `ours` and `theirs` stages hold their members in the order cst
writes them, `mode`, then `blob`, then any other as the fact holds it,
because the resolution's signature hashes each stage in the order it is
written, outside the profile
([`ordered-three-way-blobs/v1`](../canonical-json/README.md#encoder-registry)).
So every resolution cst wrote validates on the copy as on the original
(#428). A record written by hand in another order may validate on the
original and not on the copy, which cannot know the order its note held.

A parked fact crosses back as its bytes at its place, with two exceptions
when its attachment also has current records (§5.6).

- A note of reason `01` that the records can join crosses in their note as
  a `legacy-note` record, or as nothing when it is only whitespace.
- For an empty container of reason `05`, the bridge puts the attachment's
  current records into its `records` array and writes a single note,
  preserving the container's other members.

So a fact crosses as its record in a note, IDs translated (ADR-0047, Constraints).

## 7. Reference vectors

[facts-vectors.json](facts-vectors.json) holds this half's examples whole,
with [operations.md](operations.md)'s. Its `notes` hold the note on the
example commit at each of two notes commits, as cst writes a note. Each entry
of `vectors` has `name`, `object` and `body` in hex, and:

- for an object, its `id`;
- for a fact of state `00`, its `record` as the original holds it, its
  `names` and, for one a note holds, its `attachment` and `gitDigest`;
- for a merged view, the `sides` and `base` operations it merges, and no
  `id`, since a view is part of an operation.

The facts are the record of §3.5, a record of an unknown version beside it in
the first note, parked by reason `02` with cause `invalid`, the second copy
a note holding that record twice would give, parked by reason `03`, the
reviewed copy, and the disposition, whose digests are those of the two copies. The entries
are the two notes commits', each committed by
`C O Mitter <committer@example.com>` at −0700, at 1112912100 and
1112912200, and the local chain's.

## 8. Verification

`cst fsck` checks every fact and entry against these rules. A fresh import
derives them again, byte for byte
([storage.md §7](../native-store/storage.md#7-determinism)). A fact whose record its validators refuse is not corrupt: it is
unused, as a Git record is. Whether a reader uses a fact is never stored; the
derived catalogs that answer it quickly are rebuilt from the log (ADR-0047,
decision 14).
