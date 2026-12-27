# Compatibility, migration, and resource bounds

This document is the published contract for how causet treats a stored record
it did not write: what may change inside one schema version, which versions each
family reads and writes, what a reader does with a version it does not know, and
how large a record may be before it is refused or quarantined. It extends the
[schema catalog](README.md) (ADR-0015 phase 0b, issue #11 item 4) and is decided
by [ADR-0020](../adr/0020-freeze-per-family-compatibility-and-resource-bounds.md).

**Authority.** `RECORD_FAMILIES` and `RESOURCE_BOUNDS` in the Rust record model
(`native/model/src/registry.rs`) are the runtime authority (until #243,
`src/schemas.js`); the tables below are their published description.
`test/schema-compatibility.test.js` fails the suite when this document and the
runtime registry disagree, and exercises each disposition against the real CLI.

## 1. What may change inside one version

Catalog documents are open: a reader tolerates unknown members and must never
rewrite a record to drop them. Within one `family/vN`, a writer may:

- add an optional member;
- add a value to a member whose vocabulary readers already treat as opaque;
- widen an accepted value (a nullable member that was never null before);
- relax a resource bound upward.

A change that is none of these requires a new version `vN+1`:

- removing or renaming a member, or making an optional member required;
- changing a member's type, cardinality, or unit;
- changing the meaning of an existing value, or narrowing an accepted set;
- changing any byte layout a hash or signature covers.

Two consequences follow. A reader must not treat "member absent" as an error
unless the catalog document lists it in `required`, and a writer must not emit a
member whose meaning an older reader would get wrong — that is a version bump,
not an addition.

## 2. Version rules per family

`Written` is what this build emits, `also read` is what it additionally accepts,
and `unknown version` is what it does with anything else in that family. A
version in `also read` is migrated forward as section 3 describes.

| Family | Scope | Written | Also read | Unknown version | Store |
| --- | --- | --- | --- | --- | --- |
| `causet.note` | note-container | v1 | — | ignore | refs/notes/causet note blobs |
| `causet.landing` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.application` | note-record | v1, v4 | — | quarantine | refs/notes/causet note containers |
| `causet.reconciliation` | note-record | v6 | — | quarantine | refs/notes/causet note containers |
| `causet.rebase-application` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.rebase` | note-record | v3 | v1, v2 | quarantine | refs/notes/causet note containers |
| `causet.amendment` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.interactive-absorption` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.provenance` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.resolution` | note-record | v1 | — | quarantine | refs/notes/causet note containers |
| `causet.reconciliation-operation` | private | v4 | — | refuse | `<git dir>/causet/reconciliation.json` |
| `causet.rebase-operation` | private | v3 | — | refuse | `<git dir>/causet/rebase.json` |
| `causet.forecast` | private | v2 | v1 | refuse | `<git dir>/causet/forecasts/<id>.json` |
| `causet.rebase-forecast` | private | v3 | — | refuse | `<git dir>/causet/forecasts/<id>.json` |
| `causet.workspaces` | shared-local | v1 | — | refuse | `<common dir>/causet/workspaces.json` |
| `causet.workspace` | shared-local | v1 | — | refuse | entries of `<common dir>/causet/workspaces.json` |
| `causet.quarantined-record` | shared-local | v1 | — | refuse | refs/causet/quarantine/<lineage>/<record id> blobs |
| `causet.dispositions` | shared-local | v1 | — | refuse | `<common dir>/causet/dispositions.json` |
| `causet.disposition` | shared-local | v1 | — | refuse | entries of `<common dir>/causet/dispositions.json` |
| `causet.migration` | shared-local | v1 | — | refuse | `<common dir>/causet/migration.json` |
| `causet.spec-manifest` | tracked | v4 | v1, v2, v3 | refuse | `.causet/specs/**` |
| `causet.metadata-envelope` | envelope | v1 | — | refuse | `manifest.json` of a metadata export directory |
| `causet.proof-bundle` | envelope | v2 | v1 | refuse | a file handed to cst verify-proof |
| `causet.capabilities` | advertisement | v1 | — | refuse | produced on demand by cst capabilities; served by a gateway |

`causet.application` writes two versions on purpose: `cst cherry-pick`
publishes `v1` and reconciliation publishes the richer `v4`. Both are current;
neither supersedes the other.

CLI-output families (`causet.merge-plan/v1` and the rest of the catalog's
CLI-output table) are not persisted and carry no compatibility rule. They are
produced fresh by the command that prints them, so a consumer sees exactly the
version of the build it ran.

### Why the dispositions differ by scope

The rule follows from who wrote the record and what is lost by guessing.

- **Shared-portable notes are quarantined, never refused.** They arrive by
  `git fetch` from clones that may run a newer vcs-lab, so an unknown version is
  an ordinary event, not a fault. An unknown record is reported by
  `cst metadata status`, excluded from coverage proof and planning, and left on
  disk untouched. A single bad record from a peer must never stop local work,
  and untrusted input must never be interpreted (NFR-SEC-03).
- **Note containers are ignored and protected.** A container of another version
  yields no records, and `appendNote` refuses to rewrite it: `git notes add -f`
  replaces the whole blob, so publishing a receipt into a container this build
  cannot read would destroy the peer's data. Publishing fails closed instead.
  Unparsable note text is different — it is preserved as one opaque
  `legacy-note` record so a rewrite keeps it.
- **Worktree-private journals and forecasts are refused.** Resuming an
  operation means acting on a queue, a cursor, and recovery fields; interpreting
  those from a version we do not understand could move refs the writer never
  intended. The state is local and disposable, so refusing costs only the
  operation: recover with the build that wrote it, or delete the file.
- **The shared-local workspace registry is refused.** It is the only record of
  which worktrees vcs-lab materialized, and every mutation rewrites the whole
  file, so consuming a version we do not understand would silently drop its
  members.
- **The disposition registry is refused, and so is a parked record.** Both are
  shared-local, both are written only by this build, and both carry a decision a
  person made: the registry says which digest of a disputed fact was kept, and a
  parked record is the copy that lost. Interpreting either from a version we do
  not understand could return the wrong copy of a causal fact to service, so the
  command refuses and says which build to read it with. `cst metadata status`
  is the exception its scope already allows: it reports an unreadable parked
  record as a diagnostic and keeps scanning, exactly as it does for a
  workspace registry it cannot parse (ADR-0030).
- **Tracked spec manifests are refused forward and migrated backward.** They are
  committed, derived, and rebuildable, so an unreadable one is repaired by
  re-indexing rather than guessed at.
- **Envelopes and proof bundles are refused.** Both are documents handed
  between hosts and read before anything in them is trusted. Import is an
  explicit, auditable act on untrusted input, and verification exists precisely
  to not trust the sender, so a version mismatch is reported rather than
  partially applied. A v1 proof bundle is still read: it carries no Git
  bindings, so a verifier reports only the self-consistent tier for it and says
  which conclusions that leaves unavailable (ADR-0031).
- **Capability documents are refused.** A client cannot negotiate from a
  document it does not understand: every conclusion it would draw — which
  versions to send, which records to withhold, which bound applies — would be
  drawn from members it could not read. Refusing costs exactly one exchange and
  names the version, so the remedy is obvious (ADR-0033). The document is also
  the one input a client reads *before* it has decided anything about the peer,
  which is why `capabilityDocumentBytes` is checked before it is parsed.

## 2.1 Superseded values inside a version

A value can be retired without retiring its family, when nothing branches on
it. The `proof` member of a coverage classification is the current case.

| Member | Retired value | Replaced by | Since |
| --- | --- | --- | --- |
| `proof` (`causet.merge-plan/v1`, `causet.rebase-plan/v1` and `/v2`, `causet.rebase/v1` and `/v2`, `causet.rebase-forecast/v1` and `/v2`) | `signed-shaped-landing-receipt` | `receipt-commit` | v0.12.0 |

The old label printed the word *signed* in every plan for a record that nothing
signs. Renaming it is permitted inside the version because the value is opaque
to every reader: `proof` is carried and displayed, never branched on. Writers
emit `receipt-commit`; a record written by an earlier build keeps
`signed-shaped-landing-receipt` and is passed through unchanged, so no record
changes meaning and nothing is narrowed.

Retiring a value that a reader **does** branch on is a different change and
needs a version bump, because it narrows an accepted set.

## 2.2 The legacy spelling of every identifier

Records written before issue #159 name their family `vcs-lab.<family>/vN`,
inside their own hashed bytes. **`vcs-lab.` is a permanent, read-only alias of
`causet.`** ([ADR-0039](../adr/0039-migrate-vcs-lab-identifiers-to-causet-without-rewriting-records.md) §2):

| Stored spelling | Read as | Written by this build | Until |
| --- | --- | --- | --- |
| `vcs-lab.<family>/vN`, every family above | `causet.<family>/vN`: the same readable versions, scope, unknown-version rule and quarantine | Never | Forever: the records are permanent |

- A reader classifies a legacy spelling as the `causet.*` family it names, and
  reports `legacyName: true`. Nothing else in the tables above changes.
- A record is **never rewritten** to the new spelling, because that would change
  its bytes and its hashes. A record read under the old spelling is carried as
  it is, including when its note container is rewritten to add a record.
- A legacy-spelled record is never quarantined for its spelling, only for its
  version, exactly as its `causet.*` equivalent would be.
- The catalog publishes each `$id` as `causet.*` and accepts both spellings in
  the `schema` member. The capability document lists each exchanged family's
  legacy spelling under `aliases` (ADR-0039 §4).

**Locations follow the repository, not the build.** The store column above names
where records live in a repository that uses the current names. A repository
holding metadata from before issue #159 keeps `refs/notes/vcs-lab`,
`refs/vcs-lab/*`, `<git dir>/vcs-lab/` and `.vcs-lab/specs/` until `cst migrate`
moves them (ADR-0039 §3).

`test/schema-compatibility.test.js` checks that the alias resolves for every
family and version, and that no writer emits a `vcs-lab.*` identifier.
`test/legacy-fixture.test.js` reads a repository written by v0.19.1.

## 2.3 `createdAt` is read by the published format

Every record's `createdAt` is a timestamp in the ECMAScript date-time string
format: `YYYY[-MM[-DD]][THH:mm[:ss[.sss]]][Z|±HH:mm]`, with `±YYYYYY` for
expanded years, inside the range of a time value. The catalog has always
declared it `"format": "date-time"`, and every writer emits
`new Date().toISOString()`.

Before v0.22.0 the JavaScript validator asked V8's `Date.parse`, which also
reads strings outside that format (`"1"`, `"March 7, 2006"`, `"2020/01/02"`,
`"2020-01-01 10:00"`) from a fallback the language leaves to each
implementation. No other reader could reproduce it, so such a record was valid
to one build and malformed to another. Both validators now apply the format
alone (#173), and a record whose `createdAt` is outside it is malformed.

This is the runtime meeting the published contract, not a narrowing of it, so
no family's version changes (owner decision, 2026-10-13). No record this
project has written is affected.

## 2.4 Members added inside a version

Each row is an optional member added under section 1's first rule. A record
without it validates exactly as before, and a reader that predates it
tolerates it, as every reader tolerates unknown members.

| Member | Family | Meaning | Added by |
| --- | --- | --- | --- |
| `actors[].kind`, `actors[].for` | `causet.provenance/v1` | The actor's declared kind, `human` or `agent`, and the human or organisation an agent acts for; `for` is present only with kind `agent` ([ADR-0047](../adr/0047-build-n2-as-native-history-with-a-fact-log-and-an-operation-log.md), decision 3) | #414 |

An absent `kind` is unstated, never a claim of either kind. A build that
predates `kind` and `for` reads such a record correctly, but when it carries
provenance through a rewrite it writes the carried actors without them: the
claim is lost on that copy, never changed. The original record keeps it.

## 3. Migration

Only two families read a version they do not write.

**`causet.spec-manifest` v1, v2, and v3 migrate to v4 on indexing,
not on read.** Historical reads retain parser v1 and the stored schema. The
new writer uses fence-aware parser v2; every older manifest bypasses unchanged
source/blob caches. Migration verifies the old source, matches surviving real
declarations by location, and retains their IDs through sparse overrides when
occurrence keys shift. Missing prior source or conflicting IDs refuse migration
before writing metadata. Unknown parser/ID versions refuse even with
`--force`. The v1 CRLF source-hash compatibility rule is retained.

[ADR-0026](../adr/0026-version-fence-aware-markdown-boundaries.md) specifies the
fence grammar, correspondence rules, and recovery. A legacy merge input whose
boundaries change blocks new automatic planning with
`parser-migration-required`; unaffected legacy inputs may participate without
rewriting history. Old semantic forecast approvals and pending semantic
decisions cannot authorize v2 results. Regenerate the forecast, or abort and
restart the pending operation. Raw exact-resolution records retain their
existing byte-based approval rules.

**`causet.proof-bundle` v1 is read but never written.** A v2 bundle is a
strict superset: the v1 members and the repository-backed comparison are
unchanged, and v2 adds the bound source inventory, reachability and inclusion
proofs, and the anchors. Nothing migrates a v1 bundle forward — it is a document
someone already produced, not a store — so a v1 bundle simply reaches a lower
tier of conclusion, which the verification result states.

**`causet.rebase` v1 is read but never written and never rewritten.** A v2
receipt is a strict superset: every v1 member means what it always did, and v2
adds `recreatedMerges`. A v1 receipt was necessarily written by a rewrite with
no merge in range, because no earlier build could execute one, so reading it as
a rewrite that recreated nothing is exact rather than an assumption
(ADR-0034).

**The rebase journal and rebase forecast are refused at v1 rather than
migrated.** Both are worktree-private and both describe *a rewrite in flight*.
An older journal's queue cannot express what the current one carries — a
recreated merge and its parent mapping, or a declared interactive action and the
pause it is waiting in — so resuming from one would mean guessing a shape and
moving refs from the guess. A v1 forecast pins a v1 plan fingerprint, and a v2 plan hashes the
preserved topology, so no v1 forecast can approve a v2 plan — refusing it by
version says *regenerate*, where accepting it would say *stale* for a reason the
reader could not act on. A forecast costs one command to regenerate; a journal
in flight is finished or aborted with the build that wrote it (ADR-0020,
ADR-0034).

**`causet.forecast` v1 is read but never written and never rewritten.** A v1
forecast is accepted by `forecastForPlan` and read field by field; it is not
back-filled, and the staleness and fingerprint checks apply to it unchanged. It
has no catalog document; the catalog lists it as superseded.

No migration ever runs implicitly on a shared-portable record. Note records are
migrated only by publishing a new record, never by rewriting a peer's note.

## 4. Resource bounds

Every bound is a constant in `RESOURCE_BOUNDS` (`native/model/src/registry.rs`), not
configuration, so every implementation of this contract agrees. Bounds are
checked before a record is interpreted — a note over `noteContainerBytes` is
never parsed — and each fails closed in the way its scope requires: a
shared-portable input is quarantined, and a worktree-private, shared-local,
tracked, or imported input refuses the command.

`noteContainerBytes` measures a note's blob as it is stored. The whitespace
around a note's container is no part of it and is ignored, as ECMAScript's
`trim` takes it: a byte order mark (U+FEFF) is whitespace, and U+0085 is not.

| Bound | Bytes or count | Applies to | On excess |
| --- | --- | --- | --- |
| `noteContainerBytes` | 8388608 | One `refs/notes/causet` note blob, and one `refs/causet/quarantine/**` parked-record blob | Quarantine: no records, `oversize-record` warning from `cst metadata status`, and `appendNote` refuses to rewrite it, `cst metadata import` to merge into it, a reconciliation or rebase to look in it for a resolution retained before, and `cst verify-proof` a proof that rests on it. A parked blob over the bound is reported by `cst metadata status` and refused by `cst metadata dispose`; parking a record that would cross it is refused |
| `noteContainerRecords` | 4096 | Records in one note container | Quarantine: no records, the same `oversize-record` warning, and `appendNote` refuses to rewrite it; an append that would cross the bound is refused |
| `localStateBytes` | 67108864 | One `vcs-lab/**` JSON file in the git or common directory | Refuse before reading the file |
| `specManifestBytes` | 8388608 | One `.causet/specs/**` manifest, in the working tree or at a revision | Refuse |
| `envelopeManifestBytes` | 16777216 | `manifest.json` of a metadata envelope | Refuse |
| `envelopeBundleBytes` | 2147483648 | The `objects.bundle` size an envelope declares | Refuse |
| `envelopeRecords` | 1000000 | Records one envelope declares | Refuse |
| `provenanceActors` | 64 | Actors in one `causet.provenance/v1` record | Refuse the write; a landing's provenance is the union of every absorbed commit's actors, so this bounds what one branch can accumulate before the claim stops being reviewable by a person |
| `proofBundleBytes` | 16777216 | One `causet.proof-bundle/v1` or `/v2` document handed to `cst verify-proof` | Refuse before reading the file. A producer whose proofs would exceed it refuses to emit and names the member that did not fit, rather than truncating: a truncated proof cannot be told apart from an omission, which is the attack the bound inventory exists to catch |
| `capabilityDocumentBytes` | 1048576 | One `causet.capabilities/v1` document read by `cst capabilities --against` or from a gateway | Refuse before parsing the document |

Bounds divide in one more way once a peer is involved. **Bounds are the
receiver's**: the bound that governs what this build may send is the peer's, and
the bound that governs what it may be sent is its own. A capability document
advertises the bounds that apply to exchanged families, so a sender withholds an
over-bound record and reports it rather than sending it to be refused
(ADR-0033). `ADVERTISED_BOUNDS` in `native/cli/src/capabilities.rs` and the
table below must together name every bound in the table above, each
unadvertised one carrying its reason, so a new bound cannot be added without
deciding whether a peer needs it.

| Unadvertised bound | Why a peer does not need it |
| --- | --- |
| `localStateBytes` | worktree-private and shared-local state, which no exchange carries |
| `specManifestBytes` | tracked manifests, which move with ordinary Git content rather than through an exchange |

`read_json` in `native/cli/src/store.rs` is the single reader for every worktree-private and
shared-local document, which is why `localStateBytes` is enforced there and
covers the reconciliation journal, the rebase journal, every stored forecast, and
the workspace registry at once. The same reader refuses malformed JSON as a
domain error naming the file rather than surfacing a bare `SyntaxError`.

### Transport bounds

These bound the Git plumbing rather than a record family, and are enforced in
the Rust engine (`native/engine`: `process.rs`, `session.rs`, `merge_tree.rs`). They are listed here so the complete set of limits
is in one place.

| Bound | Value | On excess |
| --- | --- | --- |
| `maxBuffer` for every Git process | 256 MiB | The command fails with the Git invocation error |
| `SESSION_TIMEOUT_MS` | 60000 ms | Object session: disabled, reads fall back to one process per query. Merge-tree session: the forecast fails |
| `SESSION_INFO_BUFFER_BYTES` | 1 MiB | Object session reports `response-too-large`, is disabled, and falls back |
| `SESSION_CONTENT_BUFFER_BYTES` | 64 MiB | As above; contents are base64 in the response, so the effective object ceiling per batch is lower |
| `MERGE_TREE_RESPONSE_BYTES` | 64 KiB | The merge-tree session fails; there is no fallback for it |
| Worker stderr capture | 64 KiB | Silently truncated, keeping the tail |

### Bounds that deliberately do not exist yet

Naming these is part of the contract; they are growth limits, not safety limits,
and each needs a retention design rather than a constant.

- No cap on the number of notes, note targets, or causal records in a
  repository. `cst metadata status` reads every note in one batch and holds the
  whole inventory in memory.
- No cap on operation-journal queue length, on the number of stored forecasts
  (nothing prunes `<git dir>/causet/forecasts/`), on registered workspaces, or
  on retained checkpoint-history and resolution refs.
- No cap on tracked path count, spec file size, or blocks per document outside
  the benchmark commands.

The per-file `localStateBytes` bound is what keeps each of these from becoming
an unbounded single read today. ADR-0013's incremental-catalog row is the
decision point at which repository-wide retention and pagination get designed.

## 5. Changing this contract

A change to any table here changes a published contract, so it needs the same
treatment as a schema change (NFR-TEST-03): a new ADR when it reverses a
durable decision, a version bump when it breaks a reader, a migration test when
it changes what an older record means, and an update to `RECORD_FAMILIES` or
`RESOURCE_BOUNDS` in the same commit — the suite fails if the runtime and this
document disagree.

## 6. Known inconsistency

`cst metadata validate` reports an unsupported `causet.spec-manifest` version
as a warning and keeps scanning, while `materializeManifest` refuses the same
manifest with an error. This is deliberate — validation is a report over
everything present, and only a command that must interpret a manifest fails —
but the two severities are worth knowing about when reading a validation report.
