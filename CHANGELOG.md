# Changelog

Every landing on `main` is a version, with one dated section here. Branches never edit this file:
each writes its entries to `changelog.d/`, and after the landing `version.yml` stamps them into
the section for the version it mints and tags the landing; a landing with none, Dependabot's
included, gets a section from its title (ADR-0049). `[Unreleased]` stays empty.

## [Unreleased]

No unreleased changes.

## [0.36.39] - 2026-12-30

### Fixed

- **Native repositories keep all records visible after a re-import.** If a commit already
  had a native review, importing a note with 4,096 records hid all 4,097 records from
  `cst receipts`, `cst provenance`, and the metadata reports. These commands now show
  all of them. Stored notes and new writes still have a 4,096-record limit (#575).

## [0.36.38] - 2026-12-29

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#588)

## [0.36.37] - 2026-12-29

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#586)

## [0.36.36] - 2026-12-29

### Fixed

- **Native provenance writes now count the whole imported note.** `cst provenance declare`
  and `cst provenance review` include fields beside `records` when checking the 8 MiB
  limit. A rewrite exactly at the limit succeeds. One byte over, the command refuses
  without recording anything. Undo and restore bring those fields back with the records.
  Re-import an older copy to include fields its original import omitted. Earlier views
  keep the data they had when imported (#574).

## [0.36.35] - 2026-12-29

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#583)

## [0.36.34] - 2026-12-28

### Added

- The documentation index now links to the Dependabot review and merge guides.
  The review guide explains how to reproduce CI's locked Rust build and where
  to check crate usage, license notices and workflow pins.

## [0.36.33] - 2026-12-28

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#572)

## [0.36.32] - 2026-12-28

### Changed

- **`cst fetch` and `cst clone` now name what they leave out, and say why.** The line said only
  `1 excluded as invalid`, and did not count a whole note `cst` could not read. It now reads, for
  example, `1 left out: the note on 1a2b3c4d5e6f (not a record container)`, names the first three
  and counts the rest. The next fetch looks at them again, so a record that was waiting for its
  commit comes in once that commit is here. In `--json`, the new `leftOut` lists each one with its
  commit and reason, and `excluded` is now their number, whole notes included (#578).
- **`cst metadata dispose` now says how to settle a conflict two clones resolved the same way.** The
  second clone's push stops with the first one's resolution parked. The command's advice was to
  delete that parked copy, and the next push then removed the first one's record from the remote. It
  now prints the three Git commands that take the remote's resolution in place of the local one, and
  warns when they remove any other record from this clone (#578).

### Fixed

- **`cst push` no longer removes records from the remote that this clone does not have.** A fetch
  left out any note or record this clone could not take in: one it could not read, one a later
  version of `cst` wrote, or one on a commit not in this clone. The next `cst push` then removed it
  from the remote with no message; `cst clone` followed by `cst push` was enough. Now `cst push`
  compares its notes with the ones at each address it pushes to, and refuses with
  `conflict-blocked`, before it sends anything, when a note or record there would go. The message
  names what would be lost and what helps, and `cst push --no-records` still pushes branches. It
  also refuses, with `not-found`, when an `insteadOf` setting keeps it from reading an address it
  would push to. Update `cst` in every clone that pushes: an earlier version still removes such
  records. Notes removed that way are still in the history of the remote's `refs/notes/causet`
  (#578).
- **Removing or editing a note by hand no longer reaches the remote through `cst push`.** `cst`
  cannot tell that from a record it never had, so it refuses, and the next `cst fetch` brings a
  removed note back. To remove one from the remote on purpose, remove it here and run
  `cst git push origin refs/notes/causet` before fetching again (#578).
- **A partial clone now takes in the remote's records.** After `cst clone --filter=blob:none`, a
  fetch brought in none of them and reported `0 excluded`, and the next push removed them from the
  remote (#578).
- **A record you already rejected is no longer parked again** when the resolution ref it names
  points at another commit here (#578).

## [0.36.31] - 2026-12-27

### Fixed

- **A record in a note with a byte order mark around it is no longer lost.** `cst provenance` showed
  such a record, but `cst metadata validate` called its note malformed, `cst metadata export` and
  `cst fetch` left it out without saying so, and `cst merge-plan` and proofs ignored it when it was
  a landing's receipt. Every command now reads it. An earlier version of `cst` rejects a proof bundle
  that rests on such a note (#563).
- **The 8 MiB limit on a note now counts all of it, the whitespace around its records included.**
  `cst metadata validate` already counted that whitespace, but the other commands ignored it. For a
  note that whitespace takes over the limit, `cst provenance` no longer shows its records;
  `cst provenance declare`, `cst metadata import` and `cst fetch` refuse to add to it, with
  `resource-bound-exceeded`; `cst reconcile` and `cst rebase` refuse when a resolution
  they saved before has such a note; and `cst verify-proof` rejects a proof that rests on one. A
  refused `cst fetch` still updates branches, but brings in no records until that note is replaced
  or removed (#563).
- **A native copy now reads a note's text as the original does** (experimental). `cst import`
  accepted a note with the control character U+0085 around it, and one that whitespace takes over
  8 MiB, where the original refuses both. A copy could also hide a commit's records when its longer
  IDs took them over 8 MiB together. Importing the repository into an existing copy again corrects
  it (#563).

## [0.36.30] - 2026-12-27

### Fixed

- **Recording provenance on a native copy now treats a note `cst` can't read as the original does**
  (experimental). When a commit's note was not JSON, or only whitespace, `cst provenance declare` on
  the copy left `cst metadata status` and `cst metadata validate` counting that note twice, and
  `validate` exiting 1 where the original exits 0. The copy now counts it once, with any text kept
  as a `legacy-note` record. A copy declared on by an earlier version also reports correctly,
  without importing again. When the note is JSON but not a `cst` record container, or is over the
  limit of 8 MiB or 4,096 records, or would be with the new record, `cst provenance declare` and
  `cst provenance review` on the copy are now refused, with the code `declare` gives on the
  original: `wrong-record-family` or `resource-bound-exceeded`. Before, they recorded a fact that
  could not have been written into that note. One recorded that way by an earlier version stays,
  and is still counted apart from the note (#566).

## [0.36.29] - 2026-12-24

### Fixed

- **A native copy now counts every copy of a record that one note repeats** (experimental). `cst
  import` kept only one copy of a repeated record it can't take, and at most two of one it can. On
  the copy, `cst metadata status` and `cst metadata validate` then counted too few records, could
  miss `record-id-conflict`, and could exit 0 where the original exits 1. Both now answer as the
  original does. The format of a repeated copy changed, so a copy made before this version that
  holds a repeat of a record import can take is reported as corrupt, and importing into it fails:
  import the repository into a new directory. Any other older copy still works, and importing the
  repository into it again corrects its counts. Earlier versions of `cst` report a new copy that
  holds a repeat as corrupt (#568).

## [0.36.28] - 2026-12-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#570)

## [0.36.27] - 2026-12-23

### Fixed

- **A native copy now uses a record that names a commit the repository has since collected**
  (experimental). A record can name objects `cst` does not need to check it, such as the commit a
  conflict resolution came from. Once Git had collected such a commit, `cst import` set the whole
  record aside, so `cst receipts` and `cst metadata status` on the copy left it out while the
  original used it. The copy now uses the record and shows that commit's Git ID, as the original
  does. A record is still set aside when an object it does need is missing. To correct a copy made
  before this version, import the repository into it again. Earlier versions of `cst` report a copy
  that holds such a record as corrupt (#532).

## [0.36.26] - 2026-12-22

### Fixed

- **A native copy now counts a note that holds no records** (experimental). A Git note can be a valid
  record container with nothing in it. `cst import` kept no trace of one, so
  `cst metadata status` and `cst metadata validate` on the copy left it out of their count, and
  passed when it was attached to a commit the repository no longer holds. The copy now counts the
  note and reports a missing attachment, as the original does. To correct a copy made before this
  version, import the repository into it again. Earlier versions of `cst` report a copy that holds
  such a note as corrupt (#533).

## [0.36.25] - 2026-12-22

### Fixed

- **A native copy now reads one note where Git does** (experimental). A Git notes tree can hold one
  commit's note at several spellings of its path, such as flat and fanned out, and Git joins them
  into one note. `cst import` read each spelling as a separate note, so
  `cst metadata validate` and `cst provenance` on the copy could accept records the original
  refuses, or refuse records it accepts. Import now joins them by Git's rule. To correct a copy
  made before this version, import the repository again into a new directory (#531).

## [0.36.24] - 2026-12-21

### Changed

- **Native-kind timing reports now separate scratch setup from record reads.** With
  `CAUSET_KIND=native CAUSET_KIND_TIMING=1`, compare Git-backed and native reads by command,
  see time spent in each import phase and count Git processes observed inside `cst`.
  Missing measurements are flagged separately from command failures (#561).

## [0.36.23] - 2026-12-21

### Added

- **The native-kind suite can report where comparison time goes.** Set `CAUSET_KIND_TIMING=1`
  alongside `CAUSET_KIND=native` to see elapsed time and direct Git and `cst` process counts
  by phase for each suite file that runs the comparison hooks. Timing is off by default (#395).

## [0.36.22] - 2026-12-21

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#560)

## [0.36.21] - 2026-12-21

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#557)

## [0.36.20] - 2026-12-15

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#556)

## [0.36.19] - 2026-12-15

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#555)

## [0.36.18] - 2026-12-13

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#553)

## [0.36.17] - 2026-12-13

### Changed

- ci(version): run the stamp job in the release environment (#554)

## [0.36.16] - 2026-12-13

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#552)

## [0.36.15] - 2026-12-11

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#551)

## [0.36.14] - 2026-12-11

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#550)

## [0.36.13] - 2026-12-08

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#547)

## [0.36.12] - 2026-12-08

### Changed

- **The real-repository corpora report what import's large-file delta attempts cost** (#328,
  part of #297). Each job's summary has a second table: for each import, how many versions it
  compressed as a delta (`docs/native-store/storage.md` §5.1), how many of those it wrote and how
  many lost to their chunks, the seconds all the attempts and the losing ones took, with the
  losing ones' share of the import, and the bytes the losing deltas came to. The same figures are
  broken down by the share of each version's bytes in chunks the store did not hold yet, in
  tenths, with the bytes the written deltas took against what their versions would have taken as
  chunks: the evidence for any rule that skips an attempt early, which would change §5.1. The
  `CAUSET_TEST_IMPORT_REPORT` test hook's JSON carries them as `deltas`. Asked for a report,
  import compresses one more frame for each written delta to measure its chunks; that changes its
  time, never a byte it stores or prints. Nothing is gated on these numbers.
- **The corpora report each import's peak memory on Windows too.** A process there cannot read
  its own without unsafe code, so the check runs each import under PowerShell 7 and reads its
  peak working set from outside once it ends (`test-support/peak-memory.js`). It is the whole
  import's figure; the phases' figures stay Linux's. Running the suites on Windows now needs
  PowerShell 7 (`pwsh`).

## [0.36.11] - 2026-12-08

### Changed

- docs: compare a rebuilt take-skills PR with the head the owner saw (#546)

## [0.36.10] - 2026-12-08

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#545)

## [0.36.9] - 2026-12-08

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#543)

## [0.36.8] - 2026-12-08

### Changed

- **Experimental: a native repository records why import parked a record it could not take**
  (#536, part of #311). A parked fact of reason `02` now holds a cause, the first of import's
  checks the record failed: `invalid` (the validators refuse it), `non-canonical` (it holds a
  fraction, a number beyond 2^53 − 1 or negative zero) or `missing-object` (the store does not
  hold its attachment or an object it names). `cst metadata validate` and `cst metadata status`
  give the `parked-fact` diagnostic of such a record a `cause` member beside `reason`, such as
  `"non-canonical"`, and its message names the cause. A reason-`02` parked fact with no cause, or
  one that is no cause, is corrupt, and `cst fsck` reports it (`docs/native-history/facts.md`
  §3.1, §3.3, §5.6). The parked fact's encoding changed, so a native repository an earlier build
  imported is re-imported: N2 has no format compatibility promise (ADR-0042, decision 5). The
  reference vectors in `docs/native-history/facts-vectors.json` changed with it.
- **The native-kind comparison puts back fewer parked records.** A record a native copy reports
  unused with a `parked-fact` warning is put back as the original reports it only when it is a
  repeated copy (reason `03`) or was parked as `non-canonical`, which the generated histories make
  on purpose. One parked as `missing-object` names an object Git holds and the store does not, an
  import bug, and is now a difference.

## [0.36.7] - 2026-12-07

### Changed

- docs: a read-only Codex agent is told it only reads; there is no read-only sandbox (#541)

## [0.36.6] - 2026-12-07

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#539)

## [0.36.5] - 2026-12-02

### Changed

- Name the native-kind comparison in `corpora.yml's` trigger comment (#538)

## [0.36.4] - 2026-12-02

### Changed

- **The native-kind comparison holds N2's copies to four tighter rules** (#535, part of #311,
  ADR-0047 decision 17). `compareCopy` in `test-support/native-kind.js` is the comparison the
  native-kind mode, the generated-history corpus and the real repositories all run:
  - `cst branch --json`, `cst log --json` from the commits the `log` comparison walks, and
    `cst show --json` of the tags the `show` comparison shows have no original, but must now exit 0
    with no Git on `PATH` and print JSON that parses, as `cst op log` and `cst op show` must. The
    unit suites run only small histories, so a read that refuses a corpus's history shows only
    here;
  - after the undo-and-restore probe, the copy's own `cst metadata validate`, `cst metadata status`
    and `cst receipts`, each `--json`, must print and exit exactly as they did before the probe: an
    operation's view holds both fact-log chains' heads beside the names;
  - a record a native copy reports unused with a `parked-fact` warning is put back as the original
    reports it only for reason `02` or `03`. A warning of any other reason, or of none, is now a
    difference;
  - two refusals of a record read agree only when both print a `causet.error/v1` envelope with the
    same `code`. They used to agree whatever each said.
- **Experimental: a native repository's `parked-fact` diagnostic carries its reason as a
  property.** `cst metadata validate` and `cst metadata status` give it a `reason` member beside
  `attachment`, the parked fact's reason as two digits (`"02"` or `"03"`), so a reader need not
  parse the message (`docs/native-history/facts.md` §5.6).

### Fixed

- **`cst provenance --all` of a revision that names no commit refuses as it does without `--all`.**
  On an unborn `HEAD`, or a name that resolves to nothing, it now refuses with
  `revision-not-resolved`, exit 1, "Git revision '…' did not resolve to a commit.", where it used
  to fail with `git-command-failed`, exit 128, passing on `git rev-list`'s error. A script that
  checked for exit 128 there should check for the code instead.
- **Experimental: a native repository refuses such a revision as the Git-backed cst does.**
  `cst provenance` there, with `--all` or not, said `not-found`. It now gives the same code, exit
  status and message as the Git-backed cst, which the tighter refusal rule above found in 15 of the
  suites' repositories.

## [0.36.3] - 2026-12-01

### Added

- **The native-kind suite mode and the corpora hold N2's reads to the original** (#428, ADR-0047
  decision 17). `compareCopy` in `test-support/native-kind.js` is the comparison the native-kind
  mode, the generated-history corpus and the real repositories all run. Beside N1's commands, it
  now compares each copy's answers with its original's, IDs translated:
  - `cst branch -a` and `cst tag` with every `--format` field they have, against `git branch` and
    `git tag`;
  - `cst log` from every commit a name reaches, and `cst show -s` of every annotated tag of a
    commit, against `git log` and `git show`, in one `--format` holding every placeholder that
    prints alike on every host, with full IDs only;
  - the records: `cst metadata validate` and `status`, `cst receipts` and `cst provenance --all`,
    against the Git-backed cst. That cst reads a bare scratch repository that borrows the
    original's objects, so the repository a test left is never written. The copy is held to the
    rules `docs/native-history/facts.md` gives it, such as reporting a parked fact unused where the
    original uses its record;
  - `cst op log` and `cst op show`, which have no original and need only answer.

  Every one of these runs with no Git on `PATH`. On copies nothing reads afterwards, the copy is
  then written, undone with `cst op undo` and restored with `cst op restore`, and its names must
  answer as the original's again. The causet real repository now carries its records, which
  `corpora.yml` fetches. A difference the checks found and this change does not fix is listed in
  `KNOWN_DIFFERENCES` against the issue that closes it: #531, #532 and #533. A listed difference
  that its test no longer shows fails that test, and N2 cannot exit while any is listed.

### Fixed

- **Experimental: a native copy no longer judges every resolution cst wrote invalid.** The fact
  holding a record keeps it in the canonical profile, which sorts each resolution stage's members,
  while the resolution's signature hashes them in the order cst writes them. The copy's Git record
  now puts `mode` back before `blob`, so `cst metadata validate` on a native repository no longer
  reports `resolution-signature-mismatch` where the original reports none
  (`docs/native-history/facts.md` §6).
- **Experimental: import reads only a regular file at a note's path as a note,** as Git's `notes.c`
  does. A tree, a symbolic link or a commit there now gives no fact, so a native copy no longer
  reports a malformed record that the original does not (facts.md §5.2). A tree note and an empty
  blob note had been the same parked fact.
- **Experimental: native `cst log` and `cst show` re-encode a commit in any common single-byte
  encoding, as Git does,** where they refused every encoding but UTF-8 and ISO-8859-1. That covers
  ISO-8859-2 to 10 and 13 to 16, windows-1250 to 1257 except 1255, and KOI8-R, by the names Git's
  `iconv` knows them by on every host. A commit holding a byte its encoding leaves undefined prints
  as it is stored, as Git prints it. git/git's iso-8859-8 commit had made `cst log` refuse its
  history (`docs/native-history/reading.md` §2). A test holds every byte of every table to the host
  Git, and the tables come from `scripts/generate-charsets.mjs`.

## [0.36.2] - 2026-12-01

### Added

- **The generated-history corpus carries cst's records** (#427, ADR-0047 decision 17). About five
  histories in eight now hold the records the Git-backed cst writes, in both stages, so N2's checks
  have them to run on. `test-support/generated-records.js` writes them as cst's writers shape them,
  with IDs and times from the seed, so a seed still gives the same corpus on every host:
  - compact and hard-squash landings, rebases and reconciliations, each change with a `Change-Id`,
    their applications and receipts, and the provenance each change declared, carried as cst
    carries it;
  - a conflict resolved in a reconciliation into a work branch, retained under
    `refs/causet/resolutions/<signature>/<result blob>`, and the work branch then landed;
  - provenance declared after its commit;
  - incoming copies parked under `refs/causet/quarantine/`, disputing local records, and disputes
    settled by a disposition in `causet/dispositions.json`, keeping the local record or replacing
    it;
  - what import parks: notes that are a tree, empty, not JSON or not a container; a record of an
    unknown version, one its schema refuses, and receipts whose timings hold fractions; and a
    record ID given twice;
  - all of it under the names used before #159, `refs/notes/vcs-lab` and `refs/vcs-lab/*`.

  Each record kind is a case of its own, so the corpus CI checks, one history per case, holds them
  all, reftable histories included. After each stage, the Git-backed `cst metadata validate` must
  report exactly the diagnostics the generator made on purpose, so a record written wrong by
  accident fails its history in any seed. A history under the legacy names is validated after
  `cst migrate` migrates a copy. That copy keeps both sets of names, as every migrated repository
  does, and N1's checks run on it too. The weekly rotating-seed run uses the same generator. N1's
  import, reconstruction and incremental checks pass on every record-carrying history. A
  history the seed gives no records is byte-identical to before, but the corpus digests changed
  with the new cases. A change to `test-support/generated-records.js` now runs `corpora.yml` on
  its pull request. No behavior of `cst` changes.

## [0.36.1] - 2026-11-30

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#528)

## [0.36.0] - 2026-11-30

### Added

- **Experimental: native `cst tag`, `cst provenance declare` and `cst provenance review` (#426,
  ADR-0047 decision 12).** In a native repository, behind `CAUSET_EXPERIMENTAL=native`:
  - **`cst tag <name> <object>`** creates a lightweight tag. With `-a` or `-m <message>`, it creates
    an annotated one instead: a native tag whose tagger is the operation's actor, as
    `Name <email>` or a bare name with an empty email, at offset `+0000`, and whose one actor is
    that actor (`generated` for an agent, `authored` otherwise). Its message is what `git tag -m`
    writes for the same messages. `-f` creates or moves a tag. The object may be a commit, a tag,
    a tree or content.
  - **`cst provenance declare <commit>`** declares a commit's provenance as the Git-backed command
    does, with the same record and the same refusal for a commit that already has provenance.
    `--actor <name>` or `CAUSET_AGENT` names who recorded it.
  - **`cst provenance review <commit>`** records a review, which always arrives after its commit,
    beside any provenance the commit has. The reviewer is `--actor <name>`, with `--kind` and
    `--for`, or `CAUSET_AGENT`. A second review of a commit by the same reviewer is refused.
  - **Each write is one operation** that names its actor as `cst branch` does, and `cst op undo`
    reverses it. A provenance write adds one fact through one fact-log entry, and none changes a
    native commit's ID. Each prints the lines `cst op undo` prints for a change. `declare` and
    `review` print the Git-backed declaration's document instead, with the operation's ID.
  - **Refused:** a tag target or a fact's commit that is an operation, a fact or a fact-log entry,
    before anything is written, so nothing exchanged can reach the operation log.

### Changed

- **A fact recorded natively outlives a re-import.** When the clone holds facts recorded natively
  that the original's notes do not, import writes one carry entry on top of the notes ref's entry
  that keeps them current. An incremental import then differs from a full one in that entry
  (`docs/native-history/operations.md` §4.2). Names still go back to the original's, so a tag
  written natively is gone after a re-import.
- **In a Git-backed repository, `cst provenance review` is refused** (`unsupported-feature`), and
  the refusal names `cst provenance declare <commit> --reviewed-by <actor>`. It used to be read as
  `cst provenance` of a revision named `review`. Its Git-backed form is #525.

## [0.35.4] - 2026-11-29

### Changed

- **Three agent-guide statements match the tree again.** `docs/agents/landing.md` says `cst commit`
  takes its message only from `-m` (there is no `-F`), rather than taking no other flag.
  `docs/agents/local-runs.md` names Node 24 images, the supported floor, for Linux evidence from
  Windows: `node:24-alpine3.22` ships no Git, and `apk add git`, run as root, gives Git 2.49.
  From the Windows checkout, a work branch now pushes the notes first and then
  `cst push --no-records -u origin <branch>`, the same order as `main` and as `cst push` itself
  uses. `landing.md`, the `git push` refusal in `docs/agents/guard.md` and the wiki's
  Human-action-19 step 3 all say so.

## [0.35.3] - 2026-11-29

### Changed

- **The CI and promotion summaries match what the workflows do.** `AGENTS.md`, `README.md`,
  `docs/agents/landing.md` and `docs/agents/open-pr.md` described the pull request CI matrix from
  before the native-kind and SHA-256 modes joined it. Each now states the rule briefly and points to
  "Continuous integration" in `docs/testing.md`: a code PR runs the default suite on Ubuntu and
  Windows, and a change under `native/`, `test/` or `test-support/` adds the native-kind mode on
  both and SHA-256 on Ubuntu. `AGENTS.md` and `docs/testing.md` also said `promote.yml` always
  moves npm's `latest`. It moves it, and checks that npm has the version, only when the repository
  variable `NPM_PUBLISH` is `true`; otherwise it makes the version stable by its GitHub release
  alone.

## [0.35.2] - 2026-11-28

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#518)

## [0.35.1] - 2026-11-28

### Added

- **causet has an icon.** `docs/brand/favicon.svg` is a causal diamond: one event, two concurrent
  events that follow it, and the event that joins them. `docs/brand/README.md` gives its colors,
  the raster sizes a page renders from it and the `<link>` tags a page uses. The repository keeps
  only the SVG, since every file in it is text.

## [0.35.0] - 2026-11-28

### Added

- **Experimental: `cst op undo` and `cst op restore` (#425, ADR-0047 decision 12).** In a native
  repository, behind `CAUSET_EXPERIMENTAL=native`:
  - **`cst op undo [<operation>]`** reverses an operation's change to the names and the fact log,
    the current operation by default, so running it twice leaves the view it started from. Each
    name is merged 3-way from the undone operation's view: a name nothing moved since goes back,
    one the operation left alone stays as it is now, and one moved again since becomes a conflicted
    name, such as `topic (conflicted: absent, 0136ed38eb3a)`, until `cst branch` chooses. Each
    fact-log chain goes back to the heads before the operation, so the facts an undone import
    added are current no more. Undo writes no fact-log entry: when entries written since build on
    the ones the operation added, its facts stay current, and undo says so on stderr.
  - **`cst op restore <operation>`** returns every name, its local mark and both fact-log chains to
    that operation's view.
  - **Each is one operation** that follows the current heads, names its actor as `cst branch` does,
    and never changes an earlier one. Each prints a line per change, as `cst branch` does, then the
    operation, or with `--json` the operation as `cst op show --json` prints it
    (`causet.operation/v1`). When the view would not change, nothing is written, and the command
    says so.
  - **Refused:** undoing the import that made the store, which would leave no name, and a view
    without the branch `HEAD` names, as `cst branch -d` refuses it.

## [0.34.1] - 2026-11-28

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#513)

## [0.34.0] - 2026-11-28

### Added

- **Experimental: concurrent operations merge, and a name two writers moved apart is a conflicted
  name until `cst branch` chooses (#424, ADR-0047 decision 10).** In a native repository, behind
  `CAUSET_EXPERIMENTAL=native`:
  - **Merging.** Two writers that ran at once leave two operation heads, and every read now takes
    their merge as the current view: each name merged 3-way from their latest common ancestors, and
    each fact-log chain's heads joined. The next operation, a `cst branch` write or an import, names
    both heads as its parents. Before, a clone with several heads was refused.
  - **Conflicted names.** A name one writer moved takes that move, and one both moved to different
    places names both sides. `cst branch` and `cst tag` list it with its sides, as
    `main (conflicted: 0136ed38eb3a, absent)`, where `absent` is a side that deleted it.
    `--format` and `cst for-each-ref` leave it out and say so on stderr. A revision that names it,
    such as `cst log main`, is refused (`ambiguous-match`), naming its sides and how to choose one.
  - **Choosing a side.** `cst branch -f <name> <start-point>` resolves a conflicted branch, and
    `-d` deletes it, each in one operation that follows both writers.
  - **`cst op log`** walks from every current head and marks each `(current)`. With several heads,
    **`cst op show`** without an operation names them and asks for one.

### Changed

- **`cst branch --json` and `cst tag --json` print `causet.names/v2`** in a native repository, whose
  name holds a `target` or, for a conflicted name, `conflicted` with its `adds` and `removes`.
  `causet.names/v1` required a target, which a conflicted name has none of.

## [0.33.3] - 2026-11-28

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#510)

## [0.33.2] - 2026-11-27

### Changed

- **The import checks hold what N2 derives from cst's records (#422, ADR-0047 decisions 4 and
  17).** `test/native-import.test.js` imports a history the Git-backed cst wrote records into, in
  sha1 and sha256. Two fresh imports write byte-identical native commits, tags, facts and fact
  logs. An import after new commits, new records and a settled dispute holds what a full import
  holds. A `cst provenance declare` on the original after a first import changes no native
  commit's ID, including that of a commit only a record reached until a branch named it. No
  import behavior changed: the import already met the contract.
- **An incremental import's local chain is compared by what is current in it (#422).** Its one
  entry names the store's own local heads (`docs/native-history/facts.md` §5.3), so it can never
  equal a full import's, as its operation cannot. The shared check in
  `test-support/import-checks.js`, which the generated-history and real-repository corpora run,
  leaves that entry out and requires the facts current in the local chain to be the full import's.
  `docs/native-history/operations.md` §4.2 now says that an incremental import differs from a full
  one in that entry and the view's local heads, as well as in its operation.

## [0.33.1] - 2026-11-27

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#509)

## [0.33.0] - 2026-11-27

### Added

- **Experimental: a native repository keeps an operation log, and `cst branch` writes through it
  (#423, ADR-0047 decisions 9, 10 and 12).** In a native repository, behind
  `CAUSET_EXPERIMENTAL=native`:
  - **Operations.** Each change to names or facts is an operation (store type `0a`) naming its
    parent operations, its actor, its time, its command and the view it leaves: every name and
    both fact-log chains' heads. The clone's state is `.cst/op-heads/`, one file per head. A writer
    adds its own head and removes its parent's without taking a lock, so two writers that run at
    once both keep theirs. Operations belong to the clone and are never exchanged, and `cst fsck`
    refuses a fact that names one.
  - **Import** writes the first operation, with no actor or time, holding the snapshot's names, the
    notes ref's entry as the shared chain's head and the local chain's head. A re-import moves every
    name back to the original's, and its operation follows the clone's own. An import that would
    leave the view as it is writes no operation.
  - **`cst branch` writes:** `cst branch <name> <start-point>` creates a branch, `-f` moves one,
    `-d` deletes several at once and `--local` and `--no-local` mark one. Each run writes exactly
    one operation, and prints a line for each change and the operation's ID, or the operation with
    `--json`. Its actor is declared, never inferred: `--actor <name>`, with `--kind human|agent`
    and `--for <name>`, or `CAUSET_AGENT`. A new name keeps Git's rules for a branch ref, and
    names that would clash as directories, as `a` and `a/b` do, are refused. The branch `HEAD`
    names is not deleted, as Git keeps the branch it has checked out.
  - **`cst op log`** lists the operations newest first, with `-<n>`, `-n <n>` and `--max-count`,
    and **`cst op show [<operation>]`** shows one and its view, the current one by default. Their
    `--json` documents are `causet.operations/v1` and `causet.operation/v1`.

### Changed

- **Native reads take names and the fact log's heads from the current view (#423).** `cst log`,
  `cst show`, `cst rev-parse`, `cst for-each-ref`, `cst branch`, `cst tag` and the fact-log readers
  follow a branch moved natively, and `HEAD`, symbolic to `refs/heads/main`, follows the view's
  `main`. `HEAD` and the refs that are no name, such as `refs/notes/causet`, still come from the
  import's snapshot, which the bridge keeps. A notes ref rewritten between two imports no longer
  leaves its earlier tip's facts current. The catalogs of current facts are fingerprinted by the
  view's heads, so a catalog written under one view is rebuilt under another.
- **A native store imported before this build is refused, and is imported again (#423).** It has no
  operation log, so every command in it, an import into it included, says so and names the way
  forward: native formats promise no compatibility yet (ADR-0042). Two operation heads, which two
  writers running at once leave, are refused until merging them is built (#424); both operations
  are kept, and `cst fsck` still runs.

## [0.32.34] - 2026-11-26

### Changed

- **The shared guard hook reads `cst` as Git.** `docs/agents/guard.md` names `cst git` and `cst` as
  Git wrappers, so once this repository takes the guard from jwh3times/skills#92, its universal
  rules (force-pushes, pushes to `main`, branch and push deletes, discarding a dirty tree, `git rm`
  of a protected path) also stop `cst reset --hard`, `cst git push --force` and the like. Nothing
  changes for `cst` or its packages.

## [0.32.33] - 2026-11-26

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#503)

## [0.32.32] - 2026-11-26

### Added

- **Native repositories keep derived catalogs of their history under `.cst/catalogs/` (#421).**
  Three indexes, derived from the objects alone, answer quickly what the objects answer slowly: a
  change ID's native commits, the current facts naming an object, and the current facts carrying a
  logical ID (ADR-0047 decision 14). Each file records a fingerprint of the objects it was derived
  from and a checksum of its own bytes. A read that finds a catalog missing, damaged, written by
  another version or derived from other objects, as after an incremental import, derives it again
  and writes it back. A catalog that can't be written is derived again by the next read. The
  catalogs are never exchanged and are no part of the store's contract: the store, import and
  `cst fsck` read none of them. `cst provenance` in a native repository now reads the facts on the
  commits it inspects through the by-object catalog instead of decoding every fact. Its answers
  are unchanged.

## [0.32.31] - 2026-11-26

### Fixed

- **Asking `cst fetch`, `pull`, `push` or `clone` for help now shows Git's help and moves no
  records (#499).** `cst push --help` used to publish the clone's notes and retention to the remote
  before Git printed its help. `cst fetch --help` and `cst pull --help` fetched records after Git's
  help exited, and `cst clone --help` failed with an error about the cloned directory. Help is read
  the way Git's option parser reads it: `--help`, `--help-all`, `-h`, or a cluster of short options
  that reaches `h` (`-qh`). An option's value (`push -o -h`, `push -oh`) and anything after `--` are
  not help, so those commands still move records. Help with `--json` is refused with
  `usage-unknown-option`, as `cst pull --json` is, because Git prints its help on standard output.

## [0.32.30] - 2026-11-25

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#497)

## [0.32.29] - 2026-11-25

### Changed

- **Pull requests that touch native code or a suite now run the SHA-256 suite mode on Ubuntu.**
  It used to run only on a manual `ci.yml` dispatch and at promotion. The rule is the one that
  already adds the native-kind mode: a change under `native/`, `test/` or `test-support/`, or an
  unknown change set. A suite or fixture that assumes SHA-1 now fails before it lands, not when a
  version is promoted. Pushes to `main` don't repeat it, and nothing changes for `cst` or its
  packages.

### Fixed

- **The sha256 suite mode passes again.** The `cst log` placeholder test on commits Git reads but
  no Git writes, in `test/native-log.test.js`, built its history in whatever object format
  `GIT_DEFAULT_HASH` chose but always read it as SHA-1, so `GIT_DEFAULT_HASH=sha256 npm test`
  failed there. That blocked the promotion of v0.32.0. The test now states the format and runs in
  both SHA-1 and SHA-256, so a regression shows in the default suite too. Nothing changes for `cst`
  or its packages.

## [0.32.28] - 2026-11-25

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#496)

## [0.32.27] - 2026-11-24

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#495)

## [0.32.26] - 2026-11-24

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#493)

## [0.32.25] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#492)

## [0.32.24] - 2026-11-23

### Added

- **How `test-prover` runs this repository's tests.** `docs/agents/test-proof.md` gives the shared
  `test-prover` skill the single-test commands for the Node suites (rebuilding the release `cst`
  first) and the Rust tests (`cargo test` by crate and target), what a scratch worktree needs, and
  the network-only suite it leaves alone. `docs/agents/issue-tracker.md` documents the board's new
  `Due` date field. Nothing changes for `cst` or its packages.

## [0.32.23] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#490)

## [0.32.22] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#489)

## [0.32.21] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#488)

## [0.32.20] - 2026-11-23

### Added

- **This repository's guard rules.** `docs/agents/guard.md` lists the commands and paths the shared
  `scripts/guard.mjs` guard stops here on top of its shared rules: the bare `git` forms of the
  commands `cst` defines, `cst commit` without `--generated-by`, GitHub's merge and `npm publish`
  are denied; a push to `main`, a hard reset, removing a landing's note and deleting a branch ask
  first; ignored logs, packed artifacts and `node_modules/` are protected. The doc map names it.
  Nothing changes for `cst` or its packages.

## [0.32.19] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#486)

## [0.32.18] - 2026-11-23

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#485)

## [0.32.17] - 2026-11-22

### Changed

- Take the latest shared skills and scripts from `jwh3times/skills` (#484)

## [0.32.16] - 2026-11-22

### Changed

- **The lists of shared skills name `dependabot`.** The skills sync in 0.32.15 installed it from
  `jwh3times/skills`; `docs/agents/docs.md` and `THIRD_PARTY_NOTICES.md` now list it with the
  others. Nothing changes for `cst` or its packages.

## [0.32.15] - 2026-11-22

### Changed

- Take the latest shared skills and scripts from jwh3times/skills (#482)

## [0.32.14] - 2026-11-22

### Changed

- **The landing guide names a release red that is not the code.** A new "Reds that are not the
  code" section in `docs/agents/landing.md` records the attestation failure that held up 0.32.13's
  prerelease: Sigstore's transparency log answering `error fetching tlog entry - (404) Not Found`
  in `release.yml`'s "Attest what a user downloads" step. Re-running the failed job once cleared
  it, and nothing is published before that step. `release.yml` is a deploy, which the `land` skill
  never re-runs, so it now reports this red with the owner's command, `gh run rerun <run id>
  --failed`. Nothing changes for `cst` or its packages.

## [0.32.13] - 2026-11-22

### Changed

- **The `land` skill has its settings here.** The skills sync in 0.32.12 installed `land`, which
  takes an approved pull request through its checks, its merge and its release. The new
  `docs/agents/merging.md` points it at `docs/agents/landing.md` as its guide, gives it no merge
  command of its own, since this repository lands with `cst merge --compact` rather than GitHub's
  merge button, and names `release.yml` as the deploy to watch. `docs/agents/landing.md`,
  `docs/agents/docs.md` and `THIRD_PARTY_NOTICES.md` now name `land` among the skills from
  `jwh3times/skills`. Nothing changes for `cst` or its packages.

## [0.32.12] - 2026-11-21

### Changed

- Take the latest shared skills and scripts from jwh3times/skills (#479)

## [0.32.11] - 2026-11-21

### Changed

- Take the latest shared skills and scripts from jwh3times/skills (#478)

## [0.32.10] - 2026-11-21

### Changed

- **The landing guide now names each landing after its pull request.** `docs/agents/landing.md`
  gives `cst merge <branch> --compact -m "<PR title> (#<N>)"`: for a branch with no
  `changelog.d/` fragment, `version.yml` makes the landing's subject its changelog entry, so
  without `-m` the section reads "Compact merge <branch>", as 0.32.9's does. The guide also says
  a landing of a `chore/take-skills` branch from the `jwh3times/skills` Consumers workflow is
  expected to show no provenance, because that workflow commits with plain Git. Nothing changes
  for `cst` or its packages.

## [0.32.9] - 2026-11-21

### Changed

- Compact merge origin/chore/take-skills

## [0.32.8] - 2026-11-21

### Changed

- chore: take the latest shared skills and scripts from jwh3times/skills (#474)

## [0.32.7] - 2026-11-21

### Changed

- chore: take the latest shared skills and scripts from jwh3times/skills (#473)

## [0.32.6] - 2026-11-21

### Fixed

- **The landing guide's command for reading a finished job's log works again.**
  `docs/agents/landing.md` now gives
  `gh api --allow-escape-sequences repos/jwh3times/causet/actions/jobs/<job id>/logs`. Without
  the flag, `gh` prints only a refusal when the log contains terminal escape sequences, which
  Actions logs do. Nothing changes for `cst` or its packages.

## [0.32.5] - 2026-11-21

### Changed

- **The landing guide now warns that a closing keyword anywhere in a PR body closes the issue.**
  `docs/agents/landing.md` says never to write `close`, `fix` or `resolve` directly before `#N`
  in a pull request body unless the PR finishes that issue. GitHub closed #469 when #470 landed
  because a decision's heading read "Close #469 by hand", even though the body opened with
  `Part of #469`. Nothing changes for `cst` or its packages.

## [0.32.4] - 2026-11-20

### Changed

- **Each landing's changelog section is now stamped after it lands** (#469). A branch writes its
  entries to its own `changelog.d/<branch-slug>.md` fragment and never edits `CHANGELOG.md`. On
  each push to `main`, the new `version.yml` turns the landing's fragment, or its title when it
  has none, into the dated section, tags the landing, and pushes both with the release GitHub
  App's token. `release.yml` then reads the version from that tag once `ci.yml` passes, builds and
  installs the set, and publishes the GitHub prerelease with the stamped section as its notes; it
  no longer pushes a tag. Pull requests no longer renumber their sections after each other's
  landings, and a Dependabot landing gets a section of its own. A landing whose build fails now
  keeps its tag but gets no release, which `promote.yml` already refuses. ADR-0049 records the move
  and amends ADR-0048; `docs/agents/releases.md`, `landing.md`, `dev-flow.md`, the docs map,
  `docs/testing.md` and `AGENTS.md` describe it. A `changelog.d/` fragment counts as
  documentation, so a documentation-only pull request still skips the suites. Nothing changes for
  `cst` or its packages.

## [0.32.3] - 2026-11-18

- **Claude Code asks less often for read-only commands in this repository.**
  A new project `.claude/settings.json` allows, without a prompt, the reads
  agents run most here: the board, label and run-watch forms of `gh`; the
  check-only npm scripts `sync:agents:check`, `lint:agents` and `test:docs`;
  and the read-only `cst` forms (`status`, `log`, `diff`, `show`,
  `--version`, `provenance` of `HEAD`, and `metadata validate` and
  `metadata status`). Claude Code already allows Git's own read-only
  commands, but now that all source control here goes through `cst`, those
  reads would otherwise prompt each time. Commands that write, and
  `cst provenance declare`, still ask. Nothing changes for `cst` or its
  packages.

## [0.32.2] - 2026-11-17

- **All source control in this repository goes through `cst`.** `AGENTS.md`
  states the rule for every contributor and agent: where a skill or procedure
  says `git <command>`, run `cst <command>`. A new section of
  `docs/agents/landing.md` names the command for each operation: committing,
  starting a branch, fetching, pulling, pushing, catching a branch up with
  `main`, landing and cloning. Each comes with the Git form it replaces and
  the records that form would drop. It lists the few places where Git's own
  form, run as `cst git <command>`, is right, and lets a shared skill's
  read-only snippets run as written. The guide's remaining commands, and
  `docs/agents/local-runs.md`'s steps for catching up a machine, now use
  `cst`. Pushing a work branch from the Windows checkout now follows the same
  route as pushing `main`. Nothing changes for `cst` or its packages.

## [0.32.1] - 2026-11-17

- **Agents read this repository's working lessons from the tree.** Three
  guides join the settings in `docs/agents/`, so Codex, Claude Code and any
  other harness read the same rules. `landing.md` covers committing with
  `cst commit --generated-by`, branching before the first commit, the traps
  of landing, and what promotion and npm publishing leave to the owner.
  `local-runs.md` covers running suites, qualification chains and
  measurements on a development machine without touching this checkout, and
  the environmental failures that look like regressions. `verification.md`
  covers checking a claim before reporting it: controls, broader validation
  patterns, issue comments over stale bodies, performance against the
  process floor, and when whole-store cost needs the corpora. `AGENTS.md`
  now requires every work-branch commit, `ship`'s included, to be a
  `cst commit`. `docs/agents/dev-flow.md` records the owner's steps per
  ticket and how to present a decision, and `docs/agents/issue-tracker.md`
  notes that board writes need `gh`'s `project` scope. Nothing changes for
  `cst` or its packages.

## [0.32.0] - 2026-11-17

- **Experimental: import writes the local chain, and `cst metadata status`
  and `cst metadata validate` read the fact log** (#420, ADR-0047 decisions
  7, 8, 11 and 12). In a native repository:
  - **Disputes and dispositions.** Import writes the fact log's local chain,
    which is never exchanged. Each disputed copy under
    `refs/causet/quarantine/` becomes a parked fact. Each disposition in
    `dispositions.json` becomes a fact, its `attachment` translated to a
    native ID.
  - **Settling on re-import.** Each import writes at most one local entry,
    whose parents are the chain's heads. So a dispute settled on the
    original after an import is settled on the copy by the next import. An
    import that changes nothing writes nothing.
  - **Legacy names.** A repository that keeps its records under the legacy
    names (`refs/notes/vcs-lab`, `refs/vcs-lab/*`, `.git/vcs-lab/`) is
    read under them alike. Its facts are the ones its current names would
    give.
  - **Not imported.** `refs/causet/retention` stays in the snapshot, and
    nothing is derived from it. `workspaces.json` and `migration.json` are
    not imported.
  - **`cst metadata status` and `cst metadata validate [--strict]`**, with
    and without `--json`, answer as they answer on the Git-backed original,
    and start no Git process:
    - Git IDs are shown as native IDs. Record digests and the lineage ID
      stay the original's.
    - Records are reported under the current names.
    - Spec manifests, the workspace registry and worktree-private state are
      reported empty, since a native repository has no working copy yet.
  - **The `parked-fact` warning.** A parked note or record is reported where
    the original held it, so the original's diagnostics arise. One that the
    validators accept but import parked, such as a record holding a
    fraction (#459), is reported unused with a new `parked-fact` warning.
  - **Refused.** The other `cst metadata` commands are refused.

  The Git-backed `cst metadata status` and `validate` are unchanged, and run
  the same Git processes. `docs/native-history/facts.md` §5.3 and §5.6 are
  the contract. Like every native command, all of this needs
  `CAUSET_EXPERIMENTAL=native` and is not a contract.

## [0.31.0] - 2026-11-15

- **Experimental: import writes the fact log, and `cst provenance` and
  `cst receipts` read it** (#419, ADR-0047 decisions 5–8). In a native
  repository:
  - **Import** reads the history of `refs/notes/causet` into the fact log's
    shared chain, with one entry per notes commit (store type `09`). Each
    entry adds the facts its notes tree gives that are not current at its
    parents, and retires those it no longer gives. Its actor and time come
    from the notes commit's committer line.
  - **A fact** (store type `08`) is a record import can take, in canonical
    JSON. Its object IDs are the native IDs of what they name, at the fields
    its family's published schema marks.
  - **Parked facts.** A note import cannot read, a record it cannot take
    and a repeated copy are kept as parked facts, which no reader is
    handed. Records it cannot take include those of an unknown version,
    invalid ones, and those naming objects the store lacks or holding a
    fraction, as every reconciliation's timings do.
  - **Roots.** The commits records name, such as a landing's absorbed
    commits, get native commits too.
  - **`cst fsck`** checks every fact and entry: a fact's record is
    canonical, and its names are its object IDs and its subject. An entry
    keeps the log's rules of parents, scope, adds and retires.
  - **`cst provenance [<revision>] [--all]` and `cst receipts`**, with and
    without `--json`, answer as they answer in the Git-backed original, IDs
    translated, and start no Git process. `cst provenance declare` is
    refused.

  Recording a fact changes no native commit's ID. Until the operation log
  holds them (#423), a chain's heads are the entries no other names as a
  parent. The local chain of disputed copies and dispositions, the legacy
  `refs/notes/vcs-lab` name, and `cst metadata status` and `validate` are
  #420's. `docs/native-history/facts.md` is the contract, and
  `native/model` now lists each note-record family's object-ID fields, held
  to the published schemas by a test. Like every native command, all of this
  needs `CAUSET_EXPERIMENTAL=native` and is not a contract.

## [0.30.0] - 2026-11-15

- **Experimental: `cst branch` and `cst tag` list a native repository's
  names** (#418, ADR-0047 decisions 9 and 12). Import's ref snapshot now
  becomes names:
  - `refs/heads/*` become branches, `refs/tags/*` tags and `refs/remotes/*`
    read-only remote-tracking names;
  - a symbolic ref names a name when its target is in one of those three
    namespaces, as `origin/HEAD` names `origin/main`;
  - cst's records (`refs/notes/causet`, `refs/causet/*`, `refs/vcs-lab/*`)
    and every other ref, `refs/stash` and `refs/replace/*` among them, stay in
    the snapshot for the bridge and are never shown as names.

  In a native repository, `cst branch` lists the branches, `-r` the
  remote-tracking names and `-a` both, and `cst tag` the tags. `-l` and
  `--list` take patterns matched as Git's `ref-filter` matches them, `*`
  crossing `/`.
  - **`--format`** prints byte for byte what `git branch --format` and
    `git tag --format` print on the Git-backed original, IDs translated, for
    every field `cst for-each-ref` implements. `%(HEAD)` is refused, since a
    native repository's `HEAD` is no name.
  - **Without `--format`** both print cst's own listing, a name a line and a
    symbolic one as `alias -> main`. With `--json` they print the new
    `causet.names/v1` document.
  - **Refused:** creating, moving, copying or deleting a branch or tag, which
    the operation log and native writes bring (#423, #426); Git's other
    options, such as `-v`, `--sort` and `--contains`; `-r` or `-a` given a
    name. Each has a registered code, and under `--json` is the failure
    envelope.

  Neither command starts a Git process. `docs/native-history/operations.md`
  §2.3 is their contract, including where Git cannot be matched: a detached
  `HEAD`'s line, and a symbolic ref to a ref that is no name. `cst log`'s
  decorations (`%d`, `%D`, `%S`, `%(decorate)`, `%(describe)`) stay refused;
  #455 tracks them. Like every native command, all of this needs
  `CAUSET_EXPERIMENTAL=native` and is not a contract.

## [0.29.0] - 2026-11-15

- **Experimental: `cst log` and `cst show` read native history the way Git
  reads it** (#417, ADR-0046 decision 2, ADR-0047 decision 12). In a native
  repository:
  - **`--format`** prints byte for byte what `git log --format` and `git show
    -s --format` print on the Git-backed original, IDs translated. That holds
    for every placeholder a native commit's own fields answer:
    - every author and committer form, `%ad` in each implemented `--date`
      mode;
    - `%B %f %e %x`, `%m`, and `%(trailers)` with all its options;
    - the `%+`, `%-` and space prefixes, padding, truncation and `%w()`
      wrapping;
    - `%C` colours, printed as Git prints them off a terminal: as nothing.

    Non-UTF-8 and malformed commits print exactly. A placeholder whose source
    native history does not hold yet is refused before anything prints:
    - decorations, which wait on names (#418);
    - `%N`, which waits on facts (#419);
    - the reflog, Git signatures and the mailmap;
    - human dates and `%C(always,…)`.
  - **`cst log`** walks as Git's revision walk does, newest first. It takes
    `<rev>`, `^<rev>` and `<a>..<b>`, a range marked as Git's `limit_list`
    marks it, and `-n`, `--skip`, `--reverse`, `--first-parent`, `--merges`,
    `--no-merges` and `--date`.
  - **`cst show`** prints commits and annotated tags, a tag of a tag down to
    its commit, each commit once.
  - **Without `--format`** both print cst's own human output, with each
    commit's change identity, lineage and actors. With `--json` they print the
    new `causet.log/v1` and `causet.show/v1` documents.
  - **Refused:**
    - `show --format` without `-s`, since Git would follow it with a patch;
    - a patch, paths, `a...b`, and Git's named formats such as `--oneline`;
    - every other option.

    Each is refused with a registered code, and under `--json` as the failure
    envelope.

  Import now also writes a native tag, store type `07`, straight after each
  annotated tag a name reaches, and a later import adds the ones a store from
  an earlier build lacks. `cst fsck` re-derives each imported tag. Every
  native command names an annotated tag by its native tag, as it names a
  commit by its native commit. `docs/native-history/reading.md` is the new
  contract for both commands, including the few places Git itself cannot be
  matched. Like every native command, all of this needs
  `CAUSET_EXPERIMENTAL=native` and is not a contract.

## [0.28.1] - 2026-11-14

- **cst's records are read through one record source** (#415). `cst
  provenance`, `cst receipts`, `cst graph` and `cst metadata status` and
  `validate` now take their records from a single source. In a Git-backed
  repository that source is the notes, as before. This prepares a native
  repository to answer the same commands from its fact log (#419, #420;
  ADR-0047), without any reader's parsing, validation or output changing.
  Nothing changes for `cst`: every suite mode, the conformance fixtures and
  the frozen oracle answers pass unchanged.

## [0.28.0] - 2026-11-14

- **Provenance says whether an actor is a human or an agent, and whom an
  agent acts for** (#414, ADR-0047 decision 3). A `causet.provenance/v1`
  actor takes two optional members: `kind`, `human` or `agent`, and `for`,
  the human or organisation an agent acts for, present only with kind
  `agent`. `cst provenance declare <commit> --kind agent --for <actor>`
  states them, and `--kind human` states the other kind. A kind describes
  one actor, so the declaration must name exactly one, `CAUSET_AGENT`
  included. Otherwise it is refused with `usage-conflicting-options`, as is
  `--for` with `--kind human`. An unknown kind or an empty `--for` is
  `usage-invalid-option-value`, and `--for` without `--kind` is
  `usage-missing-argument`. `cst commit` does not take them. `cst provenance`
  shows them after the actor as `(human)`, `(agent)` or `(agent for <actor>)`,
  and its JSON reports them in `actors`. A record without them validates and
  reads exactly as before, and an absent kind means the kind is unstated.
  The record model refuses any other kind, and any `for` that is not a
  non-empty string with kind `agent`. The published schema records the
  addition, and so does `docs/schemas/compatibility.md`, in a new section on
  members added inside a version. Provenance carried through a hard squash,
  cherry-pick, reconcile or rebase keeps both. Where the carried sources
  disagree about one actor's kind or principal, the carried actor leaves that
  member out, whatever order the sources come in. A build older than this one
  drops both members when it carries provenance. The record it carried from
  keeps them. `cst --help` lists the new flags.

## [0.27.2] - 2026-11-13

- **npm is published by hand with `scripts/publish-npm.ps1`** (#448). While
  npm/cli#9969 keeps automatic npm publishing off (#139), a maintainer runs
  `pwsh -File scripts/publish-npm.ps1 -Version <x.y.z>` after `npm login`. It
  publishes the release's own tarballs from its GitHub release, never a
  checkout. It refuses a tarball whose digest is not the one `SHA256SUMS`
  lists, and a main package that does not pin both platform packages at the
  version. A main package published from a checkout would install without
  `cst`. It publishes the platform packages first, then the main package,
  skips any version npm already has (so a rerun is safe), and takes
  `-DryRun`. It needs PowerShell 7. Nothing changes for `cst` or its
  packages.

## [0.27.1] - 2026-11-13

- **ADR-0048 is accepted** (#440). Every landing releases a version of its
  own, and one dispatch of `promote.yml` makes a version the stable release.
  The owner accepted it after v0.26.0, v0.26.1 and v0.27.0 released
  themselves on landing and v0.27.0 became the stable release that way. This
  documents a decision and changes no behavior.

## [0.27.0] - 2026-11-13

- **Node.js 24 is the new floor** (#445). Node 20 reached end of life on
  2026-04-30. The npm package now declares `engines.node` `>=24`, so
  installing `cst` through npm, running its launcher when install scripts did
  not run, and developing from a checkout all need Node.js 24 or newer. The
  installed `cst` still needs no Node.js, and `install.sh` and `install.ps1`
  are unchanged. CI runs every suite on Node 26, the active LTS, and a full
  qualification also runs the default and session-on modes on Node 24, the
  floor. The suites' store reader dropped its fallback for a Node that cannot
  read zstd. That fallback mistranslated a commit a later import adds, and it
  failed the 0.26.1 promotion on Node 20.

## [0.26.1] - 2026-11-12

- **`/what-next` puts an active handoff first.** When `handoff_map.json`
  names one for this repository, the report leads with it and recommends
  `/lets-go`, and one whose document has not reached this machine is shown
  as pending. It still changes nothing, and a machine without the handoffs
  config skips the check.

## [0.26.0] - 2026-11-12

**Every landing is a version, and native repositories arrive.** This is the
first version a landing released by itself (ADR-0048); a later one becomes
the stable release by one dispatch. Since 0.25.1, experimental native
repositories have come in: `cst import` copies a Git repository's whole
history into N1's content store (ADR-0045), losslessly, verifiably,
deterministically and incrementally; a native repository answers Git's
inspection commands itself; and it has a history of its own that `cst log`
reads (N2, ADR-0047). The suites gained reftable, SHA-256 and native-kind
modes, and corpora of generated histories and real repositories.

- **Every landing is a version, and one dispatch makes a version stable**
  (#440, ADR-0048). When `ci.yml` passes on a push to `main`, `release.yml`
  tags the landing with the version its newest changelog section names,
  builds and installs that version, and publishes it as a GitHub prerelease.
  The install scripts keep installing the stable release, and
  `install.sh --version <x.y.z>` reaches any landing's build.
  `gh workflow run promote.yml -f version=<x.y.z>` runs the whole release
  gate on that version's tag and, when every gate passes, makes its GitHub
  release the latest. npm takes part in both, under `next` and then
  `latest`, once the repository variable `NPM_PUBLISH` is `true`; while
  npm/cli#9969 blocks publishing from CI (#139), npm is published by hand. A pull request's newest
  changelog section must now name the version its merge will mint, which a
  new `changelog` job checks, and `package.json` on `main` names the release
  line: a release build writes its own version into it. The hand release
  procedure, its preparation branch and its draft releases are gone.

- **N1's storage gate counts N1's objects, and native history's bytes are
  reported beside it** (#437). Since #416, import has written a native
  commit for each commit a name reaches. Native commits are N2's objects, but
  they counted against N1's storage gate (ADR-0044 item 2, release gate 11),
  and git/git's store, 126,093,364 bytes, failed against Git's 113,030,000.
  ADR-0044 is amended: a phase's storage gate counts its own objects and its
  predecessors', and a later phase's objects are reported, never gated,
  until that phase exits. What native history may cost against Git is
  decided at N2's exit. The real-repository check now gates an import
  written without native history, through a test-only hook,
  `CAUSET_TEST_IMPORT_WITHOUT_HISTORY=1`, and each job's summary gains a row
  for the bytes native history adds, never checked. `corpora.yml` also runs
  for a pull request that touches the native import, store or history
  crates, since only the corpora measure what a store holds. No behavior of
  `cst` changes.

- **Experimental: a native repository names each commit by its native
  commit, in every command** (#435). `cst rev-parse`, `cat-file`, `ls-tree`,
  `for-each-ref` and import's `HEAD is at` line now print a commit's native
  commit ID wherever import derived one, as `cst log` does, and take that
  ID, a unique prefix of it, or the commit's Git ID. `cat-file` shows a
  native commit as Git shows the commit: `-t` prints `commit`, `-s` and
  `--batch` give its Git bytes, and `-p` names its tree and parents by their
  native IDs. The preserved Git commit a native commit derives from is no
  longer an object to any command: its ID and its prefixes name nothing. A
  commit with no native commit keeps its preserved ID: a carrier such as a
  notes commit, a commit only `refs/stash` or a similar ref reaches, and
  every commit of a store imported before #416. `cst log`'s `%h` and a
  prefix are unique among the same objects, so every `%h` resolves in every
  command. A new option, `cst rev-parse --git-id`, prints the Git ID of what
  each revision names. A command that prints a commit ID now reads the
  store's every index once, about 60 ms on an import of this repository,
  and also reads every native commit once when it meets a commit that has
  none, such as a notes or stash commit. `docs/native-history/commits.md` §6 records the rules.
  Like every native command, all of this needs `CAUSET_EXPERIMENTAL=native`
  and is not a contract.

- **Experimental: a native repository has history, and `cst log` reads it**
  (#416), the first slice of N2 (ADR-0047). Import now also writes a native
  commit, store type `06` of `docs/native-history/commits.md`, straight after
  each Git commit that a branch, a tag or a remote-tracking ref reaches:
  - its tree and parents, as native objects;
  - its author and committer;
  - its message's encoding, and the message byte for byte;
  - an `authored` actor from its author line;
  - its `Change-Id`, `Derived-From` and `Origin-Commit`, lifted as
    Git-backed cst lifts them.

  A carrier commit, such as a notes commit, gets none. A later import gives
  one to a commit a name reaches only by then. In a native repository,
  `cst log [<revision>] --format=<format>` prints a revision's history in
  Git's order, byte for byte with `git log --format` on the original, with
  native commit IDs, and runs no Git. Its placeholders are
  `%H %h %T %t %P %p %an %ae %ad %cn %ce %cd %s %b %n %%`. Every other
  option and placeholder, paths, and a message in an encoding other than
  UTF-8 or ISO-8859-1 are refused. `cst fsck` also checks each native commit,
  re-deriving an imported one from the Git commit it came from. A store
  imported before this change has no native commits, and `cst log` asks for
  it to be imported again. Like every native command, all of this needs
  `CAUSET_EXPERIMENTAL=native` and is not a contract.

- **The generated-history corpus runs weekly on a new seed, without
  blocking anything** (#336). `corpora.yml` checks only the seed
  `causet-n1`, kept fixed so release gate 11 fails the same way twice, and a
  fixed seed finds nothing new once it passes. A new workflow,
  `rotating-corpus.yml`, checks 1,000 histories of the ISO week's seed
  (`weekly-<year>-W<week>`) on Ubuntu and Windows every Thursday, and on
  manual dispatch with an optional seed. It gates nothing, and `corpora.yml`,
  its seed and gate 11 are unchanged. A failure turns the run red, and its
  last job, the only one allowed to write issues, opens one `needs-triage`
  issue per seed. The issue lists each failing host and history with its
  problems, the command that reproduces it, and the run's link. A later
  failure of that seed comments on the seed's issue instead, reopening it if
  it was closed. To file it, the corpus test writes a JSON report when
  `CAUSET_GENERATED_REPORT` names a file. No behavior of `cst` changes.

- **Experimental: import holds the commits, tags and trees it reads on disk,
  not in memory** (#405). Since #347, git/git's import peaked at 3.1 GB,
  most of it the Git bytes of every commit, tag and tree import reads before
  it encodes them. Import now writes each object's bytes to a file named
  `import.objects` as it reads them, keeps only where each one sits, and
  reads them back from that file, never from Git again. The file follows
  `import.metadata`: it sits in `.cst-import/` for a new store and beside
  `import.lock` for an existing one, and is removed before the store is put
  in place and on every failure. The next import replaces one a killed import
  left, and no command reads it. An import therefore needs more temporary
  disk while it runs: on git/git about 2.6 GB more, about 4.2 GB with the
  held metadata. The store it writes is byte-identical to before, and the
  format is unchanged. The import report (`CAUSET_TEST_IMPORT_REPORT`) gains
  `heldObjects`, the file's peak size, and each real repository's job summary
  in `corpora.yml` gains a column for it. Both are reported, never checked.

- **The incremental import check compares every delta both imports store**
  (#338). The import checks hold an incremental import to what a full import
  of the same history holds, and since ADR-0045's amendment of 2026-10-26
  they let a large version be a delta in one and a chunk list in the other.
  When both stored a version as a delta, nothing compared the two records.
  Now the check requires the same record in both, byte for byte. Its base is
  fixed by history, the same path in the introducing commit's first parent
  (storage.md §5.1), and its data by the contract's parameters and the pinned
  zstd (§7). A delta is alone in a stored frame, so the check reads both
  records with no decompression, on every Node the suites support, and never
  skips. It fails on a delta in any other frame, and on a difference, naming
  the version and both bases, or its base and the first byte where the
  records differ. The generated-history corpus and each real repository's
  job summary say how many deltas it compared: 223 across the 1,000
  generated histories. No behavior of `cst` changes.

- **Experimental: importing git/git peaks at half the memory, and each real
  repository's job summary says what its imports cost** (#347). A full
  import of git/git on Linux peaked at 6.3 GB, nearly all of it while import
  read every commit, tag and tree: it held one name for every tree entry Git
  follows, across a whole round, before it dropped the duplicates, and most
  entries name objects already read. Import now drops each duplicate as it
  reads it, so the peak is 3.1 GB, set now by the trees' and commits' bytes
  held until they are encoded. Import asks Git for the same objects in the
  same order as before, and the store it writes is byte-identical. Set
  `CAUSET_TEST_IMPORT_REPORT` to a file and `cst import` writes there what
  it cost, as JSON:
  - seconds in all and for each of its seven phases;
  - the process's peak memory in all and as each phase ends, on Linux only,
    and `null` elsewhere, since every crate forbids unsafe code;
  - the peak size of the held metadata it spills to disk while it writes.

  The variable is a test hook, inert when unset or empty
  (`docs/testing.md`). The real-repository check uses it: each repository's
  job summary in `corpora.yml` now has a row per import, on Ubuntu and on
  Windows, and never fails on one of those numbers. After every other check,
  it commits one more file in the source, imports that commit into the full
  import's store, and runs `cst fsck` on the store. On git/git that import
  takes about 1.8 s, of which 1.6 s is opening the store, the cost #324
  asks about. #347's comments break down where a git/git import spends its
  time and memory.

- **Experimental: `cst import` refuses a symbolic ref whose name is not
  UTF-8** (#398). Import records each symbolic ref one step: the ref it
  points to, which may itself be symbolic. It asks Git for that target by
  the ref's name, but a name that is not UTF-8 cannot be given to Git, so
  import fell back to where the ref's chain ends. A ref pointing at another
  symbolic ref was then recorded pointing at the chain's last ref: a wrong
  ref snapshot that no N1 check sees. The ref it points to may be one Git's
  ref listing never shows, such as a root ref or another worktree's `HEAD`,
  so no check of the listed refs can say which it is. Import now refuses such
  a repository with `unsupported-repository-shape` and exit 1, before it
  writes anything, naming the first such ref as it prints names, with each
  invalid byte shown as `�`: `<source> has the symbolic ref refs/heads/caf�,
  whose name is not UTF-8: Git cannot be given that name to say which ref it
  points to, so its history cannot be imported exactly (ADR-0045, decision
  1).` Symbolic refs named in UTF-8 are recorded as before, one
  step, with their target's bytes exact, whatever those bytes are. In the
  generated-history corpus, each non-UTF-8 symbolic ref is now written into a
  copy of its history of its own, whose import must be refused by that name,
  so the pinned reftable digest changes; the files digest does not.

- **The docs name `cst cat-file --batch` among the commands that read a
  native store whole** (#396). Since #346, `--batch` and `--batch-check`
  read every container's index and alias file whole, with every check,
  before they answer: a batch names many objects, so it pays for the store's
  size once rather than for a read per lookup. `README.md`, the index tiers
  of `docs/native-store/storage.md` §4.1 and the alias-file tiers of
  `docs/native-store/objects.md` §9.1 listed only `cst fsck`,
  `cst import --verify` and an import. They now list the batch reader too,
  and their claim that a read pays for whole files only when it misses now
  covers reads of one object. No behavior changes.

- **The generated-history corpus holds reftable repositories and refs named
  outside ASCII** (#334). Three cases join N1's list, and every N1 check runs
  on them:
  - **Reftable repositories.** `git init --ref-format=reftable` makes them,
    and `git update-ref --stdin` writes their refs. They need Git 2.46 or
    later, since symbolic refs are written with `symref-update`. On an
    older Git each one is skipped with that reason, never passed. The
    suites' own floor stays Git 2.40.
  - **Refs named in UTF-8,** in either storage: branches with a multi-byte
    character and with a combining sequence, a lightweight tag and an
    annotated one.
  - **Refs named in bytes that are not UTF-8,** in reftable histories only:
    a branch, two tags, and a symbolic ref named in UTF-8 that points at the
    branch. Such a name reaches Git only on standard input, because Git for
    Windows would store it as a loose file under another name. A symbolic
    ref whose own name is not UTF-8, alone or in a chain, is written into a
    copy of the history, whose import must refuse it (#398).

  As each stage ends, every ref of a reftable history and every name
  outside ASCII is read back from `git for-each-ref` byte for byte. How a
  history stores and names its refs comes from streams of its own, so the
  rest of each history is unchanged. The pinned digest is now two digests,
  one for the files histories and one for the reftable histories, so a Git
  that skips the reftable ones still checks the rest. The chain case found
  #398: import recorded a non-UTF-8 symbolic ref in a chain at the chain's
  end, which no N1 check can see. Import now refuses such a ref.

- **Contributor workflow: the board says what to pick up next.**
  `docs/agents/triage-labels.md` adds a `blocked` label. It sits beside the
  state label: the issue can't move until a named blocker clears, and the
  state label says who acts once it does. The blocker is a GitHub dependency
  link when it is an issue here. `docs/agents/issue-tracker.md` adds the
  board's `Priority` field, `P0 — now` to `P3 — someday`. Every open issue has
  a priority whether or not it is blocked, and the board is kept in priority
  order. Status `Blocked` now means exactly the `blocked` label. An agent's
  next work is the first open `ready-for-agent` issue without `blocked`, in
  board order (`docs/agents/dev-flow.md`).

- **Experimental: `cst import` refuses a ref that names a missing object by
  name** (#330). When a ref of the source named an object it doesn't hold,
  import passed Git's own failure on and exited 128: `git rev-list --all
  --no-walk=unsorted failed / fatal: bad object refs/…`. Import now checks
  every ref, and every other worktree's `HEAD`, before it writes anything.
  It refuses the first that names a missing object with
  `unsupported-repository-shape` and exit 1, as it refuses a shallow clone,
  naming the ref and the object: `<source> has the ref refs/heads/broken,
  which names <id>, an object it does not hold, so its history cannot be
  imported exactly (ADR-0045, decision 1).` A symbolic ref, and a `HEAD` on
  a branch with no commits, name nothing and are still imported.

- **Experimental: `cst cat-file --batch` and `--batch-check` in a native
  repository** (#346). They read one object name per line of standard input
  and answer each from one opened store, in Git's formats.
  - The header is `<id> <type> <size>`, with the native ID.
  - With `--batch`, the object's Git bytes follow, the size `cst cat-file
    -s` gives, so the content equals `git cat-file --batch`'s byte for byte.
  - A name that names nothing, or content the store holds absent, is
    `<name> missing`. A short ID of several objects is `<name> ambiguous`.
  - Each answer is written as its line is read, and flushed unless
    `--buffer` is given. A reader that stops reading ends the batch quietly.
  - A name single-object `cst cat-file` refuses, such as a path in an index,
    stops the batch with that refusal.

  The native-kind test mode now compares every object through one batch on
  each side per group of objects, not three `cst` processes per object, so
  the mode adds about 48 s to the suite here, down from about 170 s. The
  git/git corpus now compares every object rather than a sample of 512.

- **Whole-store native commands are as fast as before #331** (#392). #331
  made each lookup read only the parts of the store it needs. But a command
  that reads the store whole first kept reading the files again for every
  lookup after: `cst import --verify`, `cst fsck` and an import into an
  existing native repository. On git/git the corpus job went from 70 to 240
  minutes, and `cst import --verify` passed its 3-hour limit on Windows. A
  native command now answers every lookup from what it has read whole. On a
  6,540-object store, `cst import --verify` takes 1.56 s and `cst fsck`
  1.35 s, down from 5.75 s and 2.28 s, against 1.55 s and 1.34 s before
  #331. Commands that read only a few objects still read only what #331
  bounded, and every answer is unchanged.

- **A native read no longer mistakes damage for a missing object** (#389).
  Since #331 a read checks only the parts of the store it touches. Damage
  only the whole-file checks find could therefore make a lookup miss, and
  the read answered as if the object had never been imported. With one
  damaged index name, `cst cat-file -t <id>` said `Not a valid object name`.
  Now, before a read reports a miss, it checks the files it searched whole,
  and refuses the read as corruption if one fails. Those are every container
  index for an object ID, and the alias file for a Git ID. A read checks
  each file at most once, and not at all if the command already read it
  whole. Resolving an abbreviation always checks the indexes first, since
  damage could hide a second match. Reads whose lookups all find what they
  look for cost the same as before. On a 6,540-object store, `cst rev-parse
  <abbreviation>` and a lookup of an ID the store doesn't hold went from
  10 ms to 46 ms on Windows, and on a large store they cost what every read
  cost before #331. `docs/native-store/` states the rule, and the two cases
  only `cst fsck` finds.

- **A read of a native repository no longer costs more as the repository
  grows** (#331). Before answering, every `cst` read of a native repository
  loaded and checked each alias file and every container index whole. That
  took about 7 ms at 3,000 objects and about 0.9 s on git/git. A read now
  checks only what costs the same at any size, plus the bytes each lookup
  touches: it searches one fan-out bucket of an index or alias file, by
  position, and reads the one record it finds. `cst cat-file -p` on a
  6,501-object store went from a median of 31.1 ms to 12.0 ms on Windows,
  against 7.2 ms on a one-commit store. The whole-file checks are now `cst
  fsck`'s and `cst import --verify`'s alone: the alias file's trailer, each
  index's SHA-256, the orders, and the native order's permutation. A read
  therefore answers from a store whose damage it never touches, where it used
  to refuse the whole store. `cst fsck` still reports that damage, and import
  still checks the store whole before adding to it. `docs/native-store/`
  states the two tiers. The store's bytes and every answer are unchanged.
  When a read lands on an alias row whose short reference no object begins
  with, it now refuses the row as corruption instead of reporting no row.

- **cst is tested on SHA-256 repositories, and its benchmarks keep SHA-1
  fixtures** (#278). Git 3.0 is also reported to make SHA-256 the default
  object format, and no suite ran on it. On a SHA-256 repository every read
  goes to Git, and manual CI qualification now runs every suite with
  `GIT_DEFAULT_HASH=sha256` on Ubuntu and Windows to show those reads answer
  correctly. One answer was wrong. `cst metadata benchmark` and `cst spec
  benchmark` made their fixture repositories in the default object format, so
  on a SHA-256 default their workloads no longer matched the baselines
  recorded on SHA-1. On Windows the metadata benchmark failed with
  `path-length-exceeded`, because the longer object IDs pushed its resolution
  ref paths past 259 characters. Both benchmarks now always build SHA-1
  fixtures, so they no longer measure SHA-256 repositories.

- **cst is tested on reftable repositories** (#277). Git 3.0 is planned to
  make reftable the default ref storage for new repositories, and no suite ran
  on it. cst already answered correctly there: the tests that failed had set
  up their scenarios by writing files under `.git/refs/`, which a reftable
  repository doesn't read. They now set them up through Git, and manual CI
  qualification runs every suite with `GIT_DEFAULT_REF_FORMAT=reftable` on
  Ubuntu and Windows (Git 2.45 or later). Deciding where a reftable repository
  keeps its metadata now costs one `git for-each-ref` per command, down from
  two in an initialised repository and four in a fresh one. A files
  repository still decides it without starting a process.

- **A note under an uppercase path no longer gets a second entry** (#381).
  Git reads a note path's hex in either case, so it lists a note stored under
  an uppercase or mixed-case path, or inside an uppercase fan-out directory.
  Commands that write a note matched the path in lowercase only, so they
  missed that note and added a second entry for the same commit while
  exiting 0. Git then showed the two notes concatenated, which was no longer
  one JSON document, and `cst provenance` reported no provenance for the
  commit. Now every spelling of the path is found: the note is written under
  a lowercase name, every other spelling is removed, and a fan-out directory
  left empty goes too. No text is lost. The new note is built from what Git
  showed, which holds every spelling, and is kept as a `legacy-note` record
  when it isn't one JSON document, as for any note causet can't parse. A
  fan-out directory keeps its own spelling. A directory or other non-note at
  another spelling of the path is left beside the note, as Git leaves it.
  Only the exact path the note is written at refuses one. This covers `cst
  commit`, `merge --compact`, `cherry-pick`, `rebase`, `provenance declare`
  and `metadata import`. A tree an earlier version already doubled is left as
  it is until a command next writes that commit's note. That write leaves one
  entry, with the two old notes kept together as one `legacy-note` record,
  not as records of their own.

- **Writing a note no longer loses another note on a tree with an unusual
  mode** (#370). Commands that write a note rebuild the notes tree, and they
  passed each entry's mode to `git mktree` as written. An overlong mode came
  back as `37777777777`, so a note dropped out of `git notes list` while the
  command exited 0, and a `040000` or overlong fan-out directory stopped the
  note from publishing, leaving a commit without its provenance. Modes are now
  read as Git reads them, so both cases work, on `cst commit`, `merge
  --compact`, `cherry-pick`, `rebase`, `provenance declare` and `metadata
  import`. A note an earlier version already dropped is not repaired: its
  record stays in the note blob and the notes history. At the path a note
  belongs at, anything Git doesn't read as a note is now refused rather than
  overwritten, including a zero-padded or overlong directory, a `120000`
  symlink and an entry an earlier version left as `37777777777`. A notes tree
  with a mode Git itself refuses, such as `+100644`, now fails with
  `git-response-malformed`. Either refusal leaves the notes where they were.

- **Long tree modes are read as Git reads them** (#332). Git takes a tree
  entry's mode as any number of octal digits, wrapping at 32 bits. Listing
  notes and resolving `<oid>:path` stopped at six digits, so a longer
  spelling, such as the zero-padded `0100644`, ran `git notes` on a session
  or fell back to Git on the native engine. Those reads now answer without
  either. The answers don't change, and a mode Git refuses is still refused
  and answered by Git.

- **Format version 1 meets the storage gate on every real repository**
  (#357, closing #345 and #350). With short references in trees,
  metadata in path order, content under 32 KiB stored whole and the
  32-byte alias row, a native store is now at most `git gc
  --aggressive`'s bytes on causet, git/git and the large-file corpus. The
  known-gap entry for git/git and the margin entry for causet are
  removed, so the storage gate runs with no list and N1's storage
  condition (ADR-0044 item 2) no longer blocks its exit. Measured locally
  on Windows at `adda916`: git/git at `v2.56.0` takes 110.3 MB against
  Git's 113.3 MB (0.974×, down from 2.00× on version 0), causet 0.875×
  and the large-file corpus 0.926×
  (`docs/native-store/storage.md` §6.1).

- **Metadata is stored in path order** (#356, part of #350). `cst import`
  writes a container's metadata in the order `docs/native-store/storage.md`
  §3.2 sets for format version 1. Trees, native and preserved, come first,
  grouped by the path where import's walk first reaches each, so a
  directory's versions sit together, oldest first. Commits and tags follow
  in walk order, then the ref snapshot. Import holds the metadata in
  `.cst/import.metadata` (`.cst-import/` for a new store) until it writes
  the container, and removes the file when it finishes or fails. On
  git/git that file peaks at 1.58 GB of temporary disk; import's memory
  does not grow. The store falls from 128.9 MB to 110.3 MB. Every N1
  command answers as before; only the container's bytes change.

- **Alias rows hold a short reference** (#355, part of #350). `cst import`
  writes each alias row as the full Git digest followed by the first 8
  bytes of the native digest, as `docs/native-store/objects.md` §9.1 sets
  for format version 1: 32 bytes a row for SHA-1 instead of 52. The native
  order lists rows by short reference, then Git digest. A lookup resolves
  a row through every container's index, and where several objects share
  its 8 bytes, keeps the present one whose Git encoding has the row's Git
  ID. `cst fsck` reports a row whose short reference no index entry begins
  with, or that no candidate verifies, and two rows resolving to one
  object, as corruption; `cst import --verify` still compares every rebuilt
  object with the row's whole Git ID. Every N1 command answers as before,
  and a fresh import of the same history writes a smaller alias file.

- **Trees are stored in short references** (#354, part of #350).
  `cst import` stores every native tree in form `03`, as
  `docs/native-store/objects.md` §4.4 sets for format version 1: each
  entry names its target by the first 8 bytes of its native digest
  instead of the 33-byte ID. A read resolves each reference through
  every container's index and keeps the one choice of candidates whose
  rebuilt tree hashes to its ID; no choice, more than one, or more than
  65,536 to try is reported as corruption, naming the tree, and a
  reference no index name begins with also names its entry. An import
  refuses a tree past that bound, or one naming an object the store does
  not hold. Preserved Git trees and submodule targets are stored as
  before, and every N1 command answers as it did. IDs do not change, but
  a fresh import of the same history now writes smaller containers.

- **Content under 32 KiB is stored whole** (#353, part of #350).
  `cst import` stores a file's content shorter than 32,768 bytes as its
  bytes, not as a chunk list, as `docs/native-store/storage.md` §1 now
  sets for format version 1; before, only content of at most 2 KiB or a
  single chunk was. Larger content is still chunked, large versions still
  take deltas, and readers are unchanged. IDs do not change, but a fresh
  import of the same history now writes different containers. The
  large-file corpus is unaffected (104,623,402 bytes, as before); the
  saving is on histories of many mid-sized files such as git/git.

- **Native stores are labelled format version 1** (#352, part of #350).
  `cst import` writes version 1 in the store's root marker, each container's
  header and each alias file's header, as `docs/native-store/` now
  publishes. A store an earlier build wrote says version 0: every command in
  a native repository, an import into it included, refuses it by name and
  says to import the Git repository again into a new directory. The format
  promises no compatibility yet (ADR-0042 decision 5). The encodings stay
  version 0's until the rest of #350 lands.

- **Contributor workflow: the shared agent skills supply defaults.** The
  skills from `jwh3times/skills` are refreshed, and `docs/agents/releases.md`
  drops the `Unreleased placeholder` and `Release commit message` settings
  to take their shared defaults: `ship` commits its docs and changelog edits
  as `docs: update docs and changelog`, and `Unreleased`, once emptied,
  holds `No unreleased changes.` rather than a bare heading.
  `docs/agents/ship.md` names the suites that run only in CI after its fast
  checks, and new human follow-up wiki pages are named
  `<Topic>-<YYYY-MM-DD>`.

- **The real repositories and the storage gate** (#309, ADR-0045 decision
  13). causet's own history, git/git at `v2.56.0`, and a large-file corpus
  of six Node.js release executables pinned by checksum plus generated
  asset-edit histories are each imported in two stages and run through
  every N1 check: both import checks, `cst fsck`, the reconstruction check,
  equality with Git (on git/git, the refs, each ref's tree and a sample of
  512 objects), and zero Git processes in native reads. Each is also held
  to the storage gate against `git gc --aggressive`, and the job's summary
  reports both byte counts. `.github/workflows/corpora.yml` runs them on
  Ubuntu and Windows weekly, on dispatch and as part of release gate 11.
  `test/real-repositories.test.js` runs them only when
  `CAUSET_REAL_REPOSITORIES` names them. Every native read the native-kind
  mode and the generated corpus compare now also runs without Git on its
  `PATH`. In CI the store is 7.4% under Git's bytes on the large-file
  corpus (104.6 MB against 113.0 MB) and 1.1% under on causet, and twice
  Git's size on git/git (226.2 MB against 113.0 MB), its trees and
  per-object metadata taking the difference (`docs/native-store/storage.md`
  §6.1). git/git's gap and causet's narrow margin are listed as known gaps
  against #345, with ceilings that still fail a storage regression; N1
  cannot exit while they are listed.

- **Contributor workflow: the shared agent skills are refreshed.**
  `/end-session` records work it discovers as an issue on the board, per the
  new `New work` setting in `docs/agents/issue-tracker.md`, and falls back to
  GitHub's MCP tools where `gh` is missing. `docs-updater` skips only the
  skills the Doc map marks `frozen`. `npm run lint:agents`' script also lints
  another checkout when given its root, and names the root it linted.

- **Contributor workflow: the agent skills install from a shared
  repository.** `end-session`, `handoff`, `lets-go` and `docs-updater` now
  come from `jwh3times/skills` instead of being maintained here, and `ship`
  joins them to take a finished branch to an open pull request, writing its
  `Unreleased` entry. What the skills need to know about this repository
  lives in settings files under `docs/agents/`; the human follow-up policy
  moves from `docs/human-followups.md` to `docs/agents/human-follow-up.md`.
  `/handoff` and `/lets-go` read how the Handoffs folder reaches each machine
  from that machine's `~/.config/handoffs/config`, and `scripts/handoff-map.mjs`
  is gone. The `static checks` job now also runs `npm run lint:agents`, which
  rejects agent and skill sources that would read wrongly from their mirrored
  copies.

- **Fix: `cst migrate` no longer refuses a former ref the new one already
  holds** (#340). A rerun of `cst migrate` refused with "Both
  'refs/notes/vcs-lab' and 'refs/notes/causet' moved since the migration"
  as soon as this build had written a note, though the former ref had not
  moved. A repository whose `refs/causet/*` refs came some other way than
  `cst migrate` (fetched by hand, with no migration marker) was refused the
  same way, and `cst metadata status` and `validate` warned
  `legacy-ref-advanced` for every former ref. A former ref that equals its
  new ref, or that the new ref descends from, has nothing left to bring
  across. `cst migrate` now reports it as `present`, and the warning,
  `doctor`'s `mixed` state and the refusal are kept for a former ref with
  commits the new one lacks.

- **The generated-history corpus** (#308, ADR-0045 decision 13). Git
  histories generated from a seed, each holding at least one case of N1's
  list: merges and octopus merges, renames, mode changes, symbolic and
  submodule links, empty trees and files, signed commits and tags, non-UTF-8
  encodings, extra headers, eleven kinds of malformed object Git reads, and
  versioned large binaries. Each is checked by every N1 check: `cst import
  --verify` and every N1 command against Git, fresh imports of the history
  and of a packed copy byte for byte, and an incremental import against a
  full one. `npm test` checks one history
  per case; `.github/workflows/corpora.yml` checks 1,000 on Ubuntu and
  Windows, weekly and as release gate 11. See "The generated-history corpus"
  in `docs/testing.md`. The corpus and the native-kind mode stop any `cst` or
  Git process after 5 minutes, which fails its test rather than holding the
  run.

- **Fix: a native repository reads a tree mode as Git does** (#307). Git reads
  a mode's octal digits into 32 bits that wrap, so it follows an entry whose
  mode is `10000000000000000000000000100644` as a file. `cst import` now
  imports that entry's blob, and `cst cat-file` and `cst ls-tree` print the
  tree as Git does instead of refusing it as unreadable. A mode with a sign,
  which Git cannot read, is no longer taken as a number. A native repository an
  earlier build imported from a history with such a tree lacks that blob, so
  `cst import --verify` now fails on it: import it again.

- **The native-kind suite mode** (#307, ADR-0044 item 1). `CAUSET_KIND=native
  npm test` imports every Git repository each test leaves and holds N1's
  commands on the native copy to Git's answers on the original: `cst import
  --verify`, then `cat-file` for every object, `ls-tree`, `rev-parse` and
  `for-each-ref`. A refusal fails the test unless the mode lists it with its
  reason. CI runs it on Ubuntu and Windows for every pull request that touches
  native code, a suite or its harness. See "The native-kind mode" in
  `docs/testing.md`.

- **Experimental: large files are stored as deltas in a native repository**
  (#306). `cst import` stores a new version of a file of 1 MiB or more as a
  zstd delta against the file's previous version, when the delta is smaller
  than its chunks (storage.md §5). The previous version is the content the
  same path held in the first parent of the commit that introduced the new
  one. An import into a native repository stores a version against the one
  the repository holds. No chain of deltas is more than 8 deep, so reading a
  version decompresses 8 deltas at most. Content IDs do not change, and every
  command that reads a native repository reads a delta: `cst cat-file`,
  `cst fsck` and `cst import --verify` among them. `cst fsck` reports a
  delta whose base is absent or missing, a chain deeper than 8, and a chunk
  list that names content stored as a delta, as corruption.

- **Experimental: deterministic and incremental `cst import`** (#305). A fresh
  import of the same history writes a byte-identical store, whether Git holds
  it packed or loose and in whatever repository. Import orders its records by
  one walk of the history (storage.md §3.2): each object after what it names,
  and a path's versions together, oldest first. `cst import <git-repo> <dest>`
  into an existing native repository reads and writes only what its store does
  not hold, as one new container, then replaces the alias file and, last, the
  ref snapshot. It then holds what a full import of the final history holds,
  with the same snapshot. It also keeps everything it held before, so what
  only a deleted or moved ref reached stays (ADR-0045 decision 3). One import
  at a time adds to a store, under `.cst/import.lock`. A history of the other
  hash algorithm is refused. Import, `cst import --verify`, `cst cat-file -p`
  and `cst rev-parse` now read a commit's `tree` and `parent` lines and a
  tag's `object` line in either case of hex, as Git does. Before this, import
  skipped a tree or tagged object named in uppercase hex.

- **Experimental: `cst ls-tree`, `cst rev-parse`, `cst for-each-ref` and
  `cst fsck` in a native repository** (#304). The first three answer byte for
  byte as Git does on the original, with native IDs in place of Git's, and
  run no Git:
  - `ls-tree` takes `-d`, `-r`, `-t`, `-z`, `-l`, `--name-only`,
    `--name-status`, `--object-only`, `--format` and path specs;
  - `rev-parse` takes refs by Git's rules for short names, short IDs chosen
    by the type the context expects, `git describe` names, `~<n>`, `^<n>`,
    `^{<type>}`, `:<path>`, ranges with `..`, `^@`, `^!` and `^-`, and
    `--verify`, `--symbolic-full-name`, `--abbrev-ref` and `--all`;
  - `for-each-ref` takes `--format` with the ref and object fields,
    `--sort=[-]refname`, `--count` and patterns.

  Anything else Git's commands take is refused by name. `cst cat-file` takes
  the same names as `rev-parse`, so `cst cat-file -p main:README.md` reads a
  file at a snapshot. `cst fsck` reads every container whole and checks every
  copy of every object, so a damaged copy is found even when another container
  holds a good one. Every ID the store knows must have an index entry. Content
  absent by promise or by policy is listed by its state, not reported as
  corruption, and an annotation of an unknown type is checked only for what
  every type shares. A ref may now name content absent by promise or by policy
  (objects.md §6).
- **Experimental: `cst import --verify` checks a native repository against
  Git's IDs** (#303). It rebuilds every imported object in Git's encoding, from
  the store and its alias map alone, and requires each to hash to the Git ID
  it was imported under, computing SHA-1 with Git's collision detection. It
  also requires an alias row for every object the store holds from Git, and
  for every object a tree, commit or tag is built on. It runs no Git and
  writes nothing. An object that fails is reported by its Git and native IDs,
  as `store-corrupt`. Import, the check, `cst cat-file -p`'s translation and
  `<commit>:<path>` all follow a commit's or tag's header as Git's parser
  does: its first line, then a commit's `parent` lines straight after it. A
  later `tree`, `parent` or `object` line prints as stored.
- **Experimental: `cst import` copies the whole history** (#302). Commits and
  tags are now imported as preserved Git objects, byte for byte, signatures,
  encodings and extra headers included, and every ref the source lists is
  recorded in the native repository's ref snapshot with its own kind, symbolic
  refs and `HEAD` included. The source is read with replacement disabled and
  apart from the caller's Git variables, such as `GIT_DIR`; a linked worktree
  is imported with its main worktree's refs, and what only another worktree
  reaches is imported too, though not recorded. A shallow clone, a partial clone
  or a repository with grafts is refused with `unsupported-repository-shape`
  before anything is written. `cst cat-file -p` prints a commit or tag with
  the IDs it is built on in native form, and `<commit>:<path>` looks a path up
  in its tree. A native repository made by an earlier build has no snapshot
  and must be imported again.
- **Experimental: `cst import` makes a native repository** (#301, N1 of
  ADR-0045). Behind `CAUSET_EXPERIMENTAL=native`, it copies every blob and tree
  a Git repository's refs reach into a new directory holding `.cst/`, in the
  format of the native store contract (`docs/native-store/`): content cut by
  cst's FastCDC, zstd frames in one container with its index, and an alias
  file mapping each Git ID to its native ID. In that directory
  `cst cat-file -p`, `-t` and `-s` answer as `git cat-file` does on the
  original, with native IDs, and run no Git; every other command is refused
  with the new code `unavailable-in-native-repository`. A store that breaks
  its contract is reported as `store-corrupt`. Nothing here is a contract
  yet. Without the opt-in, `cst import` is refused instead of passing to Git,
  which has no such command. The release builds now compile zstd's C library,
  whose license is in the third-party notices.
- **`cst pull --json` is refused by cst** (#275). `cst pull` has no JSON form,
  because Git's merge output uses standard output (ADR-0040), but the option
  went through to Git, which answered with its usage text. It is now refused
  with `usage-unknown-option` before Git runs, in JSON, naming
  `cst fetch --json` for a report of the records. `cst --help` says which of
  the four remote commands take `--json`.

## [0.25.1] - 2026-10-16

**Two fixes to 0.25.0.** The more serious one: a value option spelled in
camel case, such as `--generatedBy agent`, recorded provenance naming an
actor `true`. It is now refused, with the spelling to use.

- **A value option spelled in camel case is refused** (#262). The parser took
  a value only after the kebab-case spelling, so `--generatedBy agent`
  recorded a provenance claim by an actor named `true` and dropped `agent`,
  and `--authoredBy --authored-by a` failed with a JavaScript `TypeError`
  message. The camel-case spelling of any option that takes a value
  (`--generatedBy`, `--useForecast`, `--budgetMs`, …) is now refused with
  `usage-unknown-option`, naming the spelling to use; boolean flags such as
  `--allowEmpty` keep their camel-case spelling. A provenance record that
  already names the actor `true` is left as it is.
- **`cst --help` describes `--engine native` as it behaves** (#271). It said
  the native core passed every read through to Git until its binding existed;
  the core answers the reads it is qualified for, and only the rest fall back
  to Git, each fallback recorded in the Git metrics.

## [0.25.0] - 2026-10-16

**`cst` is the one command** (ADR-0040). `cst clone`, `cst pull` and
`cst push` carry the causal records with Git's own work, every command `cst`
does not define runs Git, and `cst git <arguments>` reaches Git directly, so a
session no longer switches between `git` and `cst`. Breaking in three places:
`cst fetch`, `pull`, `push` and `clone` now move records (`--no-records` gives
Git's behaviour); an unknown first word gets Git's answer rather than
`usage-unknown-command`; and an option a command does not take is refused
rather than ignored.

- **`cst fetch`, `cst pull`, `cst push` and `cst clone` carry the causal
  records** (#255, ADR-0040). Each runs Git's command with your arguments and
  moves `refs/notes/causet`, `refs/causet/retention` and
  `refs/causet/resolutions/*` with it, so a clone that uses only `cst` needs
  no refspecs. A fetch stages the remote's records under
  `refs/causet-remote/<remote>/` and imports them as an envelope in park mode:
  an unreadable record is excluded and a conflicting one is parked, never
  overwriting a local fact. A push sends the records first, atomically and
  never forced, then runs `git push`; it fetches and retries when the remote's
  records moved, and refuses while a parked conflict has no disposition.
  `--no-records` runs Git's command alone; `--json` reports what moved
  (`fetch`, `push`, `clone`). Checkpoints and parked conflicts never leave the
  clone, and `cst push --mirror` is refused.
- **`cst` passes every command it does not define through to Git** (#256,
  ADR-0040). `cst status`, `cst log`, `cst add`, `cst switch` and the rest run
  `git` with the same arguments, the same terminal and Git's exit status; on
  Unix `cst` becomes the `git` process. `cst git <arguments>` runs Git for any
  command, including the names `cst` defines, so `cst git commit --amend` is
  Git's amend. An unknown first word is now Git's to answer, so
  `cst no-such-command` prints Git's message instead of
  `usage-unknown-command`; that code remains for an unknown subcommand, such
  as `cst metadata no-such-subcommand`. The README's walkthrough uses `cst`
  alone.
- **A command refuses an option it does not take** (#257, ADR-0040 decision
  6). Every command used to drop an undefined option without a word, so
  `cst commit --amend -m x` made a new commit, and a short option such as `-d`
  in `cst branch -d x` was read as the branch name. Such an option is now
  refused before anything is written, with the new error code
  `usage-unknown-option`; for `init`, `commit`, `branch`, `merge`, `rebase` and
  `cherry-pick` the message names `cst git` and the command, for Git's own.
  Every documented option and its camel-case spelling is still accepted, and
  `--json` is accepted by every command. Breaking for a script that passed an option a command
  ignored: remove it.
- **`cst provenance declare <commit>` declares provenance for an existing
  commit** (#246). It is the repair `docs/identity/README.md` §7 describes for
  an attributed `cst commit` whose note was not published, and it accepts any
  commit, a plain Git one included. It takes `--authored-by`, `--generated-by`
  and `--reviewed-by` and reads `CAUSET_AGENT`, as `cst commit` does; it writes
  one `causet.provenance/v1` record with `origin: "declared"` and the commit's
  `Change-Id` (null without one), under the notes lock. A commit that already
  has provenance is refused with `already-exists`, so a retry cannot duplicate
  a claim. It prints JSON, as `cst commit` does. The v0.23.0-checkout repair
  procedure is gone, and `cst commit`'s refusal names the command. A branch or
  tag named `declare` is now read with `cst provenance refs/heads/declare`.
- **The documented low-level fetch of the causal refs names each one** (#258).
  The README, `docs/architecture.md` and `docs/testing.md` gave a
  `refs/causet/*` glob, which also copies the publisher's checkpoint refs and
  parked conflicts into the clone. They now fetch `refs/notes/causet`,
  `refs/causet/retention` and `refs/causet/resolutions/*` by name. A clone that
  used the glob may hold another clone's refs there; list them with
  `git for-each-ref refs/causet/checkpoints refs/causet/checkpoint-history refs/causet/quarantine`
  and compare against its own workspaces and imports before removing any.

## [0.24.0] - 2026-10-15

**`cst` is the Rust executable alone.** This release removes the JavaScript
CLI (#243): `src/`, `bin/cst.js` and the N-API binding are gone, and the
suites run the Rust build against the JavaScript oracle's frozen answers.
Breaking for npm installs on any platform but Windows x64 and Linux x64 with
glibc, which no longer fall back to the JavaScript CLI: `cst` there says
where it is published and exits 1. The install scripts, and npm on the two
published platforms, are unaffected.

- **The npm package descriptions say what to install** (an audit of the
  published metadata). The main package's description says causet is
  experimental, names the `cst` command and the two prebuilt platforms, and
  the package gains keywords so that npm search finds it. All three packages
  name their author. Each platform
  package's description names the main package to install instead of a Rust
  target triple. The README's first line, which is also the npm page's, no
  longer calls the Git engine dependency-free: the Rust CLI links gitoxide.
- **The JavaScript CLI is removed** (#243, the last step; ADR-0037 §6). `src/`,
  `bin/cst.js` and the N-API binding (`native/binding`, the `causet-core.node`
  prebuild, `CAUSET_REQUIRE_NATIVE`) are gone; `cst` is the Rust executable
  alone. `--engine native` and `CAUSET_ENGINE=native` are unchanged: they select
  the gitoxide backend linked into `cst`.
  - Breaking for npm installs on a platform without a published executable
    (anything but Windows x64 and Linux x64 with glibc): `cst` no longer falls
    back to the JavaScript CLI. It says what is missing and where `cst` is
    published, and exits 1; build it from a checkout instead. The main package
    now carries only its launcher, `bin/native/`.
  - A checkout's `package.json` names no command; `npm run build:native` builds
    the `cst` it runs. The help text lives in `native/cli/src/help.txt`, and the
    Rust build takes the version from `package.json`. In a checkout made before
    this change, delete the untracked `native/prebuilds/`, the binding's build
    output, or the repository-hygiene suite reports its binaries.
  - The provenance repair of `docs/identity/README.md` §7 runs from a v0.23.0
    checkout, the last with the JavaScript declaration API.
  - The engine's refusal of a read outside its seam names the read catalog
    rather than `src/engine.js`.
  - `scripts/measure-real-repository.mjs` (format v2) and
    `scripts/perf-checkpoint.mjs` (format v2) measure the Rust CLI only;
    `scripts/qualify-native.mjs` is removed. The checkpoint's scale fixture comes
    from `cst metadata benchmark` under the new `CAUSET_TEST_SCALE_FIXTURE` test
    hook. The architecture tables are generated from the Rust sources' header
    comments, and `docs/architecture-modules.json` is removed.
- **The Rust CLI no longer delegates to the JavaScript CLI** (#243, the first
  step in retiring the JavaScript CLI, ADR-0037 §6). `CAUSET_DELEGATE` and
  `CAUSET_JS_CLI` are ignored: `CAUSET_DELEGATE=always` no longer routes a
  command through `bin/cst.js`, and an unknown mode is no longer refused. Every
  command was already answered natively, so no output changes.
- **The suites run the Rust CLI, and the Rust model is the authority** (#243,
  the second step). `test-support/cst-command.js` defaults to
  `native/target/release/cst`, so `npm test` needs `npm run build:native`
  first and says so without it; `CAUSET_CLI` still selects another CLI. The
  JavaScript-versus-Rust comparisons are held to the JavaScript oracle's
  answers, recorded once and frozen under `test/fixtures/oracle/`: the model's
  validators, registries and serializers, the engine's catalog with its
  process counts, and every CLI invocation outside a repository. The
  comparisons inside repositories, including either CLI finishing the other's
  journal, end with the oracle. The validators and registries of
  `native/model` replace `src/schemas.js` as the authority the schema catalog,
  the compatibility contract and the error vocabulary are checked against,
  and the reasons for the two unadvertised bounds move into
  `docs/schemas/compatibility.md`. Suites that drove `src/` directly now drive
  the Rust CLI or its probes; the scale benchmark's analysis cases are Rust
  unit tests.

## [0.23.0] - 2026-10-14

**`cst` is the only command.** This release removes the `vlab` alias, as
v0.22.1 announced; anything that still runs `vlab` must run `cst`. It also
ends ADR-0037's oracle period, two minor releases after the v0.21.0 cutover.
The JavaScript CLI stays in the repository as the oracle the suites compare
with until an issue of its own retires it.

- **The `vlab` command alias is removed** (#231, ADR-0038 §4), as v0.22.1
  announced. Breaking for anything that still runs `vlab`: call `cst`. npm
  links only `cst`, and the install scripts no longer write a `vlab` link or a
  `vlab.cmd`. Running an install script over an earlier install removes the
  alias it left, and only one that runs `cst`. Existing `vlab/ws/<name>`
  workspace branches keep their names.
- The JavaScript CLI's entry point is `bin/cst.js` (was `bin/vlab.js`), and
  the suites' launcher is `test-support/cst-command.js`, exporting
  `cstCommand` and `cstPrefix`. The demos print `cst` in the commands they
  suggest.

## [0.22.1] - 2026-10-14

**The first published release of the 0.22 line.** v0.22.0 was tagged, but
its release run failed at the npm publish step, so it was never published to
npm or as a GitHub release. Everything listed under 0.22.0 below ships in this
release, unchanged.

- The release workflow names its npm tarballs by `./dist/` paths (#240).
  npm 12, which the workflow installs, read `dist/<file>.tgz` as GitHub
  shorthand and refused to publish it. Every run of the workflow now checks
  that npm reads each tarball path as a file, so a pull request or dispatch
  sees the failure, not only a tag.
- The release workflow was to publish the npm packages through trusted
  publishing, with provenance (#139), but npm refused its token
  (npm/cli#9969), so 0.22.1 was published by hand, without provenance, as
  0.21.0 was.

## [0.22.0] - 2026-10-13

**The `vcs-lab` migration window ends with this release,** as v0.21.0
announced: a repository that has not run `cst migrate` is refused, and
`VLAB_*` variables are no longer read. It also carries the notice that
v0.23.0 removes the `vlab` command alias, and finishes the rename in what the
product prints.

- **`cst workspace forecast --target-checkpoint` now carries the target
  workspace's checkpoint as an overlay** (#211, ADR-0028). The option was
  accepted and ignored: the forecast reported `committed-heads` and a null
  `targetOverlay`. It now reports the scope `target-checkpoint`, or
  `source-and-target-checkpoint` with `--source-checkpoint`, and
  `cst reconcile --use-forecast` approves both, putting the overlay back
  uncommitted afterwards. A workspace forecast that passes the option now
  needs a checkpoint with a draft in the target workspace and is refused
  without one, as `cst forecast --target-checkpoint` is. Both scopes were
  already in the published `causet.forecast/v2` schema.
- **A record's `createdAt` must be in the ECMAScript date-time format**
  (#173), in both CLIs. The JavaScript validator used to ask V8's
  `Date.parse`, which also reads strings such as `"1"`, `"March 7, 2006"` and
  `"2020-01-01 10:00"` from a fallback no other implementation can reproduce;
  the Rust validator never accepted them. A record with such a value, which
  only another producer could have written, is now malformed everywhere. The
  published schemas already declared `date-time`, so no family's version
  changes (`docs/schemas/compatibility.md` §2.3). Year `-000000`, which the
  format excludes, is refused by both.
- **Notice: v0.23.0 removes the `vlab` command alias** (ADR-0038 §4, #231).
  `cst` has been the command since v0.19.0, and `vlab` is the same program
  under its old name. Change any script or habit that still calls `vlab` to
  `cst` before upgrading past this release; the arguments and output are the
  same. The npm package and both install scripts will stop creating `vlab`,
  and an upgrade will remove the one an earlier install placed. Existing
  `vlab/ws/<name>` workspace branches keep their names.
- **The `vcs-lab` migration window has ended** (ADR-0039 §8, #170), as v0.21.0
  announced. This is a breaking change for a repository that has not run
  `cst migrate`, and for a `VLAB_*` variable still in use.
  - **An unmigrated repository is refused** by every command except
    `cst migrate`, `cst doctor` and `cst --version`, with the new error code
    `unmigrated-repository`, before the command reads or writes anything. Run
    `cst migrate`; it deletes nothing. `cst metadata status` no longer reports
    the state as a diagnostic, since it no longer answers there.
  - **`VLAB_*` environment variables are ignored.** Only `CAUSET_*` is read,
    and `cst doctor` no longer has a `legacyEnvironment` member.
  - **An envelope that names the former refs is refused on import** and by
    `cst capabilities --against`, as `malformed-input`. Migrate the repository
    it came from and export it again.
  - **An operation pending in an unmigrated repository** must be finished or
    aborted with causet 0.21 or earlier before `cst migrate` will run.
  - **Unchanged:** records keep their `vcs-lab.*` identifiers and are read as
    before; `cst migrate` itself; manifests that commits made before a
    migration keep under `.vcs-lab/specs/`; and existing `vlab/ws/<name>`
    workspace branches.
  - Both CLIs make the same refusals, byte for byte.
- Every release gate now runs on GitHub-hosted runners (owner decision,
  2026-10-09; ADR-0017 amended). Nothing that needs a maintainer's own machine
  gates a release.
  - **`.github/workflows/release-gates.yml`** runs the demos, this
    repository's metadata validation, and the deterministic benchmark check on
    a Windows and a Linux runner, against the `cst` being released.
  - **Release gate 10 is the deterministic benchmark check,** compared with
    `github-<runner>` baseline entries recorded on those runners. Latency on an
    identified machine such as `lab-windows-a` is evidence and no longer a
    gate, which supersedes #68 for releases.
- The performance workflow and `scripts/perf-checkpoint.mjs` no longer fetch
  origin's frozen `refs/notes/vcs-lab` and `refs/vcs-lab/*` (#232). The
  real-clone fixture is built from `refs/notes/causet` and
  `refs/causet/retention`, and is the same repository as before: `v0.18.0`,
  notes `4089785`, and retention now pinned to `0435137`
  (`--real-retention`).
- **The product's own output says causet, not "VCS Lab"** (#230). Error codes,
  exit statuses and JSON shapes are unchanged; only wording and names that are
  not persisted moved, in both CLIs alike.
  - **Messages and details** such as "A causet operation is already in
    progress in this worktree.", and the published descriptions of
    `operation-in-progress`, `no-operation-pending` and `out-of-band-change`.
    Callers branch on `code` (ADR-0021), so nothing that reads the code
    changes.
  - **Temporary directories** the product creates are `causet-forecast-*`,
    `causet-scale-benchmark-*` and `causet-spec-benchmark-*`.
  - **Demos and the benchmark check** use `causet-*demo-*` and
    `causet-benchmark-check-*`, and the fixture identities say causet.
    `npm run demo:clean` still removes fixtures left under the former
    `vcs-lab-` names.
## [0.21.0] - 2026-10-08

**`cst` is now a native executable.** This release is the cutover of
ADR-0037: the installed command is the Rust CLI, which answers every command
itself and needs no Node.js to run.

- **Install with a script, without npm or Node.js** (ADR-0038, amendment of
  2026-10-08). The executable is prebuilt for Windows x64 and Linux x64
  (glibc):
  - Linux: `curl -fsSL
    https://github.com/jwh3times/causet/releases/latest/download/install.sh | sh`
  - Windows: `irm
    https://github.com/jwh3times/causet/releases/latest/download/install.ps1 | iex`
- **Or with npm:** `npm install -g --allow-scripts=@holland-vip/causet
  @holland-vip/causet`, which installs the same executable from
  `@holland-vip/causet-<platform>`.
  - npm 12 and later run no install script unless told to. Without the flag
    `cst` still works, through a Node.js launcher; `cst doctor` reports
    `"launcher": "node"` then.
  - On any other platform the npm package runs the JavaScript CLI and says so.
- **Output is unchanged.** Every command's human and JSON output is what
  v0.20.0 printed, apart from the fields ADR-0037 §5 names: `implementation`,
  `node` and `launcher` in `cst doctor`, the runtime description in
  `cst metadata benchmark`, and the compressed-size estimates of
  `cst spec benchmark`. Records, journals and forecasts written by either
  implementation are read by the other.
- **The JavaScript CLI stays in the package as the oracle** until two minor
  releases from now (ADR-0037 §6). `CAUSET_DELEGATE=always` runs any command
  through it.
- **Notice: v0.22.0 ends the `vcs-lab` migration window** (ADR-0039 §8,
  #170). It removes the fallback reads of `refs/notes/vcs-lab`,
  `refs/vcs-lab/*`, `<git dir>/vcs-lab/` and `.vcs-lab/specs/`, and the
  `VLAB_*` environment variables. Run `cst migrate` in each repository, and
  rename the variables, before upgrading past this release. An unmigrated
  repository will then be refused by every command except `cst migrate`,
  `cst doctor` and `cst --version`.

What follows is the same work in the order it landed.

- `cst` can be installed without npm or Node.js (#218; ADR-0038, amendment
  of 2026-10-08, which makes this the primary way to install).
  - **`install.sh` and `install.ps1`** ship as assets of each release. Each
    downloads the release's archive for the host, refuses it unless its
    SHA-256 is the one `SHA256SUMS` lists, checks that the executable reports
    the release's version, and copies `cst` and a `vlab` alias into
    `~/.local/bin` or `%LOCALAPPDATA%\Programs\causet`. No elevation, and no
    change to `PATH`.
  - **`--version`, `--prefix`, `--target` and `--from`** pin a release,
    choose the directory, name a platform, and read the assets from a
    directory.
  - **Releases attest their archives and install scripts,** so
    `gh attestation verify` can show where a download was built.
  - **npm stays as the second way,** unchanged, and is the one that carries
    the JavaScript CLI for a platform with no prebuilt executable.
- The Rust CLI no longer chooses the JavaScript CLI for anything (#152). The
  two inputs it still handed over are answered natively: an option repeated
  under two spellings fails with the JavaScript parser's own `TypeError`
  wording, and an argument that is not valid Unicode is decoded with
  replacement characters, as Node decodes it. `CAUSET_DELEGATE=never` and
  `auto` now behave alike.
- The package set of ADR-0038 can be built and is installed in CI (#150).
  This checkout's own `package.json` keeps the JavaScript CLI as its command;
  the release is what `scripts/pack-release.mjs` packs.
  - **`scripts/pack-release.mjs`** packs one package per platform
    (`@holland-vip/causet-win32-x64`, `@holland-vip/causet-linux-x64-gnu`)
    holding a prebuilt `cst`, and the main package with exact pins on them,
    recorded SHA-256 digests, and `cst` pointed at `bin/native/cst.exe`.
  - **`bin/native/`** holds the Node launcher published as `cst.exe` and the
    `preinstall` copy that replaces it with the executable, so the installed
    `cst` starts no Node process. Both refuse an executable whose digest or
    version is not this release's.
  - **`.github/workflows/release.yml`** builds on a Windows and a Linux
    runner, packs, and runs the installed command on each with Node absent
    from `PATH`. A `v*` tag drafts the GitHub release and can publish to npm
    through trusted publishing.
  - **`cst doctor` reports `launcher`:** `"node"` when the installed command
    is the Node launcher, `null` otherwise, in both implementations.
    `CAUSET_LAUNCHER` and the test-only `CAUSET_RELEASE_SET` are new
    variables.
  - **npm 12 runs no install script unless told to,** so a plain
    `npm install -g @holland-vip/causet` there keeps the launcher. Add
    `--allow-scripts=@holland-vip/causet` for the Node-free command.
- The Rust CLI answers `cst metadata benchmark` and `cst spec benchmark`
  natively (#212), so every command is ported. What the Rust CLI still hands
  to the JavaScript CLI is an argument shape the JavaScript parser itself
  fails on.
  - **`metadata benchmark`:** `benchmarkRepositoryScale` of
    `src/scale-benchmark.js`: the generated fixture, the nine measured
    phases, their plain-Git floors and the analysis, with the Git process
    count of every sample equal to the JavaScript CLI's.
  - **`spec benchmark`:** `benchmarkSpecIndex` of `src/specs.js`.
  - **Two named differences (ADR-0037 §5, amended):** `environment` in the
    scale benchmark gains `implementation` (`"javascript"` or `"rust"`), and
    its `node` is `null` from the Rust CLI;
    `causet.repository-scale-benchmark/v1` allows both. The four
    `estimatedCompressed*` members of the spec benchmark come from each
    implementation's own zlib and differ by about one percent.
- The Rust CLI answers `cst migrate` natively, with `--dry-run` (#212, first
  command). It ports `migrateRepository` of `src/migration.js`: the plan and
  its refusals, the one-transaction ref creation and fast-forward, the notes
  configuration, the runtime directories, the staged manifest move and the
  marker. A dry run by either CLI predicts what the other applies.
- The Rust CLI answers `cst rebase` natively: `cst rebase <onto>` with
  `--from`, `--accept-candidates`, `--use-forecast` and the declared
  `--reword`, `--edit`, `--squash` and `--fixup` actions, and `--status`,
  `--continue` (with `--fork` and `-m`) and `--abort` (#148, second increment),
  so every rebase command is native. It ports `src/rebase-operations.js`:
  - **The journal:** `causet.rebase-operation/v3`, as the JavaScript CLI
    writes it. A rebase either CLI starts, the other reports on, continues or
    aborts, and a forecast either writes the other applies.
  - **The program:** picks, recreated merges committed under an identity
    minted before the commit exists and anchored under `refs/causet/rebase/`,
    and omitted commits collapsed out (ADR-0034).
  - **Interactive steps:** the pauses for a `reword` message and for `edit`
    content, amendments for content that diverged, and absorptions, including
    one that pauses on a conflict and resumes at the change that stopped
    (ADR-0035).
  - **Approval:** every staleness check of `rebaseForecastForPlan`, the
    per-step tree and outcome checks, and the approved resolutions and spec
    merges applied as a batch.
  - **Publication:** the applications, retained resolutions, amendments,
    absorptions and the `causet.rebase/v3` receipt, with the same fault points
    and the same Git activity.
  - **Caller overlays:** reduced to the committed head, re-materialized after
    the rewrite, and restored on abort (ADR-0028).
- The Rust CLI answers `cst rebase-forecast <onto> [<source>]` natively, with
  `--from`, `--accept-candidates`, `--target-checkpoint` and the declared
  `--reword`, `--edit`, `--squash` and `--fixup` actions (#148, first
  increment). It ports `forecastRebase` of `src/rebase-forecast.js` and the
  rest of the plan simulator:
  - **The program:** `rebaseProgram`, with recreated merges applied onto the
    parents the rewrite gave them and omitted commits collapsed out
    (ADR-0034).
  - **Interactive steps:** absorbed changes melded under one `Change-Id`, and
    an `edit` reported as a pause no forecast can predict (ADR-0035).
  - **Engines:** a linear program still goes to the merge-tree engine; a
    merge-preserving or interactive one falls back to the worktree simulator
    with the same recorded reason (ADR-0016).
  - **The caller:** the HEAD, branch, index, status and worktree-list
    evidence, digested as the JavaScript CLI digests it.
- The Rust CLI answers `cst workspace forecast <target> <source>` natively,
  with `--source-checkpoint` and `--accept-candidates` (#149, last command), so
  every `cst workspace` subcommand is native. It ports `forecastWorkspaces` of
  `src/forecasts.js` and the workspace lines of `formatForecast`. A
  source-checkpoint forecast either CLI writes, the other's
  `cst reconcile --use-forecast` consumes or refuses as stale.
- The Rust CLI answers `cst reconcile --continue` natively, with `--fork`
  (#147, third increment, second part), so every `cst reconcile` action is
  native. It ports `continueReconciliation` of `src/operations.js`:
  - **Recording:** what each conflict and each spec merge of the paused step
    was resolved to, as created, accepted, modified or rejected.
  - **Forking:** the pending pick's message rewritten so the step becomes a
    new change derived from the one it applies.
  - **Publishing:** a newly made resolution retained under its signature and
    result, with the Windows ref-lock path-length diagnosis.

  A reconciliation either CLI starts, the other continues.
- The suites no longer let Git's automatic maintenance run in their fixtures
  (#203). `git commit` starts a detached `git maintenance run --auto`, which
  in newer Git removes `objects/maintenance.lock` only after the commit has
  returned, so a fixture copied right after it was built could fail with
  `ENOENT` on Ubuntu. The isolated Git
  configuration in `test-support/git-environment.js` now sets
  `maintenance.auto=false`.
- The Rust CLI answers `cst reconcile <source>`, `cst reconcile --status` and
  `cst reconcile --abort` natively (#147, third increment, first part). They
  port `reconcile`, `reconciliationStatus` and `abortReconciliation` of
  `src/operations.js`:
  - **Starting:** the queue applied one pick per new change, with
    `--accept-candidates`, the pause on a conflict, and the applications and
    the `causet.reconciliation/v6` receipt published with the same Git
    activity.
  - **Forecasts:** `--use-forecast <id>` with every staleness check of
    `forecastForPlan`, the approved exact resolutions and spec merges applied
    as a batch, and the result checked against the predicted tree.
  - **Target overlays:** the worktree checked against the overlay, reduced to
    the committed head, and the draft put back uncommitted afterwards or
    restored on abort (ADR-0028).
  - **The journal:** `causet.reconciliation-operation/v4`, as the JavaScript
    CLI writes it. A reconciliation one CLI starts, the other reports on or
    aborts; one the Rust CLI starts, the JavaScript CLI continues; and a
    forecast one writes, under either engine, the other consumes.
- The Rust CLI answers `cst forecast <source>` natively, with
  `--target-checkpoint` and `--accept-candidates` (#147, second increment). It
  ports `forecastReconciliation` of `src/forecasts.js` and the part of the
  simulator a reconciliation uses:
  - **Both engines:** the merge-tree engine, with every fallback to the
    temporary-worktree simulator, and the worktree simulator itself
    (ADR-0016).
  - **Settling conflicts:** a deterministic spec merge or an exact retained
    resolution, through the read half of resolution memory
    (`captureConflictDescriptors` and `captureResolutionOutcomes`).
  - **Target overlays:** the checkpoint a workspace carries, and its predicted
    tree or conflict (ADR-0028).
  - **The forecast:** the document, saved under the runtime directory as the
    JavaScript CLI saves it, with the same Git activity.

  A causal rebase's program (recreated merges, absorbed changes, `edit`)
  stays with #148.
- The Rust CLI answers `cst resolve apply` and `cst resolve reject` natively
  (#147, first increment). They port `applyResolution` and `rejectResolution`
  of `src/resolutions.js`:
  - **Choosing:** the paused step's conflicts by path, `--all`, or the only
    one, and a candidate by `--resolution <id>` or as the only match, with
    the same refusals for no match, an ambiguous match, and nothing pending.
  - **Applying:** the retained result written and staged (with its
    executable mode), or the path removed for a retained deletion.
  - **Recording:** the decision written back to the reconciliation or
    rebase journal. A malformed journal fails with V8's own errors.
- The shared semantic-merge conformance suite now reaches the CLI that
  `CAUSET_CLI` selects (#149). Its Markdown adapter launched `bin/vlab.js`
  directly, so a `CAUSET_CLI` run reported all 84 fixture cases as
  module-level and never exercised the Rust adapter. It now uses the shared
  launcher, and the Rust CLI passes every case with `CAUSET_DELEGATE=never`.
- The Rust CLI answers `cst spec resolve [<path>] [--all]` natively (#149,
  fourth increment). It ports `applyPendingSpecMerges` of `src/specs.js`:
  - **Checking the decisions:** every semantic decision the journal and its
    forecast approval store must come from the current merge algorithm. A
    malformed journal fails with V8's own errors.
  - **Choosing the merges:** the paused step's plans, filtered by path, with
    the refusals for nothing pending, an ambiguous choice, and plans that need
    manual review.
  - **Applying:** the merged Markdown and manifest written and staged, or both
    removed for a deletion.
  - **Recording:** the `explicit-spec-merge` decisions written back to the
    reconciliation or rebase journal.

  Every spec command now answers natively except `spec benchmark`.
- The Rust CLI answers `cst spec index <file>`, `cst spec index --all` (each
  with `--force`) and `cst spec merge-plan <file> <base> <ours> <theirs>`
  natively (#149, third increment). It ports the indexing half of
  `src/specs.js`:
  - **Building a manifest:** `buildManifest`, with ids kept from the prior
    manifest, preferred ids, and migration-reserved ids.
  - **The stored form:** the sparse serialization.
  - **Verifying the prior source:** from the stored blob, the index, `HEAD`
    or the working file.
  - **Migration:** manifests from before the fence-aware parser (ADR-0026),
    with each block's id kept where its location is unchanged.
  - **Caches:** the source-hash cache for one file, and the Git-index blob
    cache for `--all` across tracked, modified and untracked Markdown.
  - **Changes:** the added, changed, moved and removed counts.

  `spec merge-plan` now returns the merged Markdown and manifest in its
  result as JavaScript does. `spec status` needed only their hashes, so the
  Rust planner built only those.
- The Rust CLI answers the workspace lifecycle natively (#149, second
  increment): `cst workspace create` (with `--from`, `--path`, `--owner`,
  `--focus` and `--cone`), `move`, `archive`, `restore` and `repair`. It
  ports the rest of `src/workspaces.js` except `forecast`:
  - **Create:** the slugged compatibility branch under the prefix in use, one
    batched check of the base and the branch, the default path beside the
    repository, and the sparse cone normalized and refused when it leaves the
    repository.
  - **Lifecycle checks:** the lifecycle and materialization preconditions, and
    the refusal to change the worktree the command runs in.
  - **Archive:** refused for a dirty worktree, ignored files, or an operation
    journal.
  - **Restore:** the cone reapplied.
  - **Repair:** checks that the path is this repository's worktree on the
    workspace's branch.
  - **History:** `previousPaths` resolved and deduplicated.

  Only `cst workspace forecast` still delegates, until forecasting is ported
  (#147).
- The Rust CLI answers `cst workspace list`, `cst workspace checkpoint` and
  `cst workspace prune --dry-run|--apply` natively (#149, first increment). It
  ports the registry side of `src/workspaces.js` and `src/workspace-lock.js`:
  - **Reading the registry:** schema refusals for the registry and each entry,
    and the inspection of each workspace's path, HEAD and dirty count.
  - **Checkpoints:** the temporary-index snapshot of the worktree, the
    draft change id, the trailers, and the checkpoint and history refs. This
    covers the synthetic workspace for the main worktree.
  - **Pruning:** the missing-path candidates, the refusal while any linked
    worktree holds an operation journal under either runtime name, and the
    archive written back to the registry.
  - **The registry lock:** the claim file, the contention gate, and the
    refusal that names the holder.

  A registry written by either CLI is read by the other.
- The Rust CLI answers `cst cherry-pick <commit-or-change-id>` natively, with
  `--fork` and `--repeat` (#146). It ports `cherryPick` of
  `src/operations.js`:
  - **Choosing the origin:** a `ch_*` argument resolves to the bearer that no
    identity-preserving application record names as applied, else the
    earliest bearer.
  - **Recognizing coverage:** the target's history covers the change through
    the origin commit, its `Change-Id`, an `Absorbs:` trailer read exactly
    as the JavaScript expression reads it, or a validated application record
    for a commit without a trailer. A covered change is a no-op unless
    `--repeat` is given.
  - **Applying:** `git cherry-pick -x`, or with `--fork` a new change id
    with `Derived-From` and `Origin-Commit` trailers. Either is refused
    with `conflict-blocked` on a conflict.
  - **Recording:** the `causet.application/v1` record, and the origin's
    declared provenance carried onto the result.

  With this, every command #146 lists answers natively.
- The Rust CLI answers `cst branch` and the landings `cst merge`,
  `compact-merge` and `hard-squash` natively (#146). It ports `land` of
  `src/landings.js`:
  - the landing inputs: the merge base, the absorbed commits and their change
    ids;
  - the `Landing-Mode`, `Source-Revision` and `Absorbs` trailers;
  - the `--no-ff` or `--squash` merge with rerere disabled, refused with
    `conflict-blocked` and no receipt on a conflict;
  - the `causet.landing/v1` receipt;
  - the absorbed commits' declared provenance, carried onto the landing as one
    `carried` record, and dropped rather than failing the landing.

  `--compact` still wins over `--hard-squash`, and `compact-merge
  --hard-squash` still squashes, as in JavaScript. Receipts, landing commits
  and carried records match the JavaScript CLI's once ids and times are
  renamed.
- Fixed: `cst metadata export` no longer flips a repository that has not run
  `cst migrate` to the current names (#191). The export's transient ref lives
  under `refs/causet/`, and Git leaves the ref's empty directories behind when
  it deletes it. The name detection counted an existing `refs/causet`
  directory as current-name evidence, so the repository then read as `mixed`
  and its `vcs-lab` notes seemed to vanish. The detection now counts a loose
  ref only when a ref file exists, never an empty directory or a `.lock` file.
  This holds for every transient ref, not only the export's. The JavaScript and
  Rust CLIs are fixed together.
- The Rust CLI answers `cst metadata dispose <record-id>
  --keep-local|--replace-local` natively (#145). It ports the disposition of
  `src/dispositions.js`:
  - **Reading the parked record:** the record and its refusals, for an unknown,
    ambiguous, unreadable or future-schema copy.
  - **Checking the local copy:** missing, duplicated, or attached elsewhere.
  - **Clearing the dispute:** `keep-local` deletes the parked ref.
    `replace-local` rewrites the local record through the shared note rewrite,
    clearing the parked ref in the same transaction.
  - **Recording the decision:** the decision is appended to the disposition
    registry, then the record is read back to report whether it is in service.

  With this, every metadata write #145 lists answers natively.
- The Rust CLI answers `cst metadata import <directory> --dry-run|--apply`
  natively, with `--park-conflicts` (#145). It ports the import of
  `src/metadata-transfer.js` and the parking of `src/quarantine.js`:
  - **Inspection:** the payload is fetched into an empty repository, then the
    record inventory and refs are checked against the manifest.
  - **Preview:** the lineage, object-format and conflict classification
    against the destination snapshot, including already-disposed digests.
  - **Apply:**
    - staged refs;
    - parked conflicting records;
    - a note merge that refuses an identity conflict;
    - the retention update, with the notes, parked and resolution refs in one
      checked transaction under the notes lock.
- The Rust CLI answers `cst metadata export <directory>` natively (#145).
  It ports the export of `src/metadata-transfer.js`:
  - the full metadata snapshot, shared with `metadata status`;
  - the export key;
  - the deterministic retention carrier;
  - the notes commit, built through a temporary index;
  - the transient export ref, always removed;
  - the Git bundle;
  - the hashed envelope manifest;
  - the `git` metrics block.

  A repository and a copy of it exported by each CLI give byte-identical
  manifests and bundles. Porting it found #191, fixed above.
- The Rust CLI answers `cst metadata retain --dry-run|--apply` natively
  (#145). It ports the retention backfill:
  - the portable-only metadata snapshot;
  - every accepted record's object dependencies;
  - the `Retention-Notes` marker that makes a backfill idempotent;
  - the stale-input recheck;
  - one `update-ref` transaction that verifies the notes tip and advances
    the retention carrier, under the notes lock for `--apply`;
  - the `retention:backfill-before-publish` gate and
    `retention:before-publish` fault point.

  It exits 1 on quarantined records or an error diagnostic, as before.
- The Rust CLI answers `cst commit` natively (#145), with `--authored-by`,
  `--generated-by`, `--reviewed-by` and `CAUSET_AGENT`. It ports the
  note-append path every later metadata write shares:
  - the notes lock, with the same claim file, stale-holder rules and
    `notes-locked` refusal;
  - container classification and bounds;
  - the note and retention carriers, published in one checked `update-ref`
    transaction;
  - the `notes:after-read` gate and the `retention:*-publish` fault points.

  Every crate still forbids `unsafe`, so the lock reads the host name and
  checks a holder process through the system rather than through FFI. The
  model's `localeCompare` now follows ICU's root collation for Latin text,
  including accents, case, ligatures and `ß`, so declared actors are ordered
  exactly as the JavaScript CLI orders them.
- The Rust CLI answers `cst init` natively (#145, the first metadata write).
  It creates the runtime directory under the names the repository uses and
  sets `notes.displayRef` and `notes.rewriteRef`, with the same output and
  errors as the JavaScript CLI. A Node `EEXIST` is reported as Node reports it.
- Fixed: semantic spec merge planning now reads a spec manifest committed
  before `cst migrate` from `.vcs-lab/specs/` (#183). The fallback chose by
  `??`, but a missing object is still a record, so the former directory was
  never read. A merge whose base, ours or theirs predates the migration was
  reported `blocked` with `semantic-metadata-unavailable` instead of being
  planned. This affected `cst spec status`, `cst spec merge-plan` and the
  reconciliation and rebase paths that plan spec merges. The JavaScript and
  Rust CLIs are fixed together.
- The Rust CLI answers `cst proof-bundle` and `cst verify-proof` natively
  (#144), byte for byte. Bundle hashes are identical, and each implementation
  verifies the other's bundles.
  - The producer computes the coverage evidence and the Git bindings: the
    source inventory, reachability paths, receipt inclusion proofs and anchors.
  - The verifier covers:
    - the document shape checks;
    - integrity;
    - the classification lattice;
    - the bindings, recomputing object ids from carried bytes as leniently as
      Node decodes base64;
    - the repository comparison, including lineage relations, plus
      `--offline` and `--anchors-from`.
  - Malformed input fails with the same report or the same JavaScript
    `TypeError`.

  With this, every read-only command #144 lists answers natively.
- The Rust CLI answers `cst merge-plan` and `cst rebase-plan` natively (#144),
  byte for byte, human and JSON. The causal planner classifies each source
  change by commit ancestry, reachable receipts, stable and absorbed
  `Change-Id`s, amendments, and Git's patch-id heuristic. It also chooses the
  effective base and lists the quarantined facts. The rebase planner adds
  `--from` ranges and the excluded commits, the merge topology (recreated
  joins, octopus merges, and parents outside the range), the declared
  `--reword`, `--edit`, `--squash` and `--fixup` program with every
  refusal, and the plan fingerprint. `rebase-forecast` and the operations
  still delegate. With `CAUSET_GIT_SESSION_DIAGNOSTICS=1`, the Rust object
  session now also writes the shutdown events the JavaScript session worker
  writes (`close-start`, `close-stdin-end`, `close-git-kill`, `git-close`,
  `close-finish`), so either implementation shows the same close sequence.
- The Rust CLI answers `cst spec show` and `cst spec status` natively (#144),
  byte for byte, human and JSON. It ports the Markdown block parser, including
  fenced code, requirements, and `slug` with NFKD normalization, together with
  manifest materialization for every manifest version. It also ports the
  semantic three-way merge planner a pending operation's conflicted Markdown
  runs through: content decisions, ordering and moves, parser-migration and
  artifact checks, and the merged manifest's hash. The CLI pins
  `unicode-normalization` (already in the tree through gix) for `slug`.
  `spec index`, `merge-plan`, `resolve` and `benchmark` still delegate.
- The Rust CLI answers `cst resolve list` and `cst resolve status` (and
  `cst resolve`, which is `status`) natively (#144), byte for byte, human and
  JSON. `list` reads the retained resolution catalog with the same accepted-
  record, ref, signature and retained-result checks. `status` reads the
  worktree's reconciliation or rebase journal. `resolve apply` and
  `resolve reject` still delegate.
- The Rust CLI answers `cst audit identity` natively (#144), byte for byte,
  human and JSON. That covers trailer conflicts, `Change-Id` collisions across
  derivation groups, ambiguous origins, the fork and preservation invariants,
  and near-duplicate actor names. Trailers are matched per line and entries
  ordered as the JavaScript CLI orders them. A malformed record fails with the
  JavaScript CLI's `TypeError` message, including the comparison order V8's
  sort makes. The record model's `js` gains `try_v8_sort_by` for comparators
  that throw.
- The Rust CLI answers `cst metadata status` and `cst metadata validate`
  (with `--strict`) natively (#144), byte for byte, human and JSON. The ported
  inventory covers notes, resolutions, specification manifests, the workspace
  registry, checkpoints, parked records, dispositions, worktree-private
  operations and forecasts, and the migration state. It runs under one object
  session, with every diagnostic arising where the JavaScript CLI raises it.
  The other `metadata` subcommands still delegate: the Rust CLI now decides
  per subcommand.
- The Rust CLI answers `cst graph`, `cst receipts` and `cst provenance`
  natively (#144), byte for byte, human and JSON. Every note is read with the
  JavaScript CLI's one parser, and every record is rendered as its template
  literals render it. That includes a malformed record on which the
  JavaScript CLI raises a `TypeError`: the Rust CLI reports the same message.
  The record model's `js` gains `length` and an exact `toFixed`, which
  rounds a half-way value away from zero, as V8 does.
- The Rust CLI answers `cst capabilities` and `cst capabilities --against`
  natively (#144, ADR-0033). The output is byte for byte the JavaScript
  CLI's, human and JSON, for a document, an envelope, and every refusal. That
  includes the few malformed peer documents and envelopes on which the
  JavaScript CLI raises a plain `TypeError`: the Rust CLI reports the same
  message, and the same code or `null`. The Rust record model gains `js`, the
  JavaScript value semantics the ported commands share: property access,
  `ToString`, V8's sort, and the `localeCompare` order for the names they
  sort.
- `cst doctor` reports `implementation`: `javascript` from the JavaScript CLI,
  and `rust` from the Rust CLI, which reports `node` as `null` because it runs
  without Node.js. These two members are the only ones the implementations
  may differ in (ADR-0037 §5). This is an addition; no existing member changed.
- The Rust CLI answers `cst doctor` natively, including `--differential` and
  `--benchmark`. It is the first repository command it no longer delegates
  (#144, ADR-0037). Its report equals the JavaScript CLI's apart from
  `implementation` and `node`. It passes every suite that drives `doctor`,
  run against the Rust CLI in all six modes. The Rust engine now honors the
  suites' `CAUSET_TEST_NATIVE_BINDING=missing` hook and the flags' environment
  selections, as the JavaScript CLI does.
- Add the Rust record model, `native/model` (`causet-model`, issue #142,
  ADR-0037). It is what the ported commands will share, and ships in no
  command yet:
  - JSON exactly as `JSON.parse` and `JSON.stringify` handle it, including
    UTF-16 member ordering, lone surrogates and ECMAScript number formatting;
  - canonical JSON (passing `docs/canonical-json/vectors.json`) and the legacy
    digest serializer;
  - logical identifiers and SHA-256;
  - the record-family and resource-bound registries, classification,
    compatibility and readability, the note-record validators, referenced
    objects and resolution signatures;
  - the error vocabulary and envelope, which the Rust CLI now renders through
    it.

  `test/rust-model.test.js` and the live scenario in
  `test/schema-catalog.test.js` require identical results from `src/` and the
  Rust model. A new mutation fuzz target, `fuzz-model`, runs in CI.
- Add the Rust Git engine, `native/engine` (`causet-engine`, issue #143,
  ADR-0037). It is the layer every ported command will sit on, and ships in no
  command yet:
  - the 44 read operations of the engine seam (ADR-0019) behind one backend
    trait, with the Git backend and the gitoxide backend for the five
    operations it is qualified for (ADR-0027), and the same fallback reasons;
  - the object session (ADR-0009) and the merge-tree session (ADR-0016) as
    child processes, without the JavaScript engine's worker threads, keeping
    their cache, response budgets, platform defaults, `CAUSET_GIT_SESSION`
    override and failure fallbacks;
  - mutations as explicit `git` invocations with the same arguments and
    environment, and the bypass rule that refuses a read outside the seam in
    native mode;
  - the metrics, trace lines and session diagnostics;
  - the engine differential behind `cst doctor --differential`. Its digests
    are the ones the JavaScript engine computes, so either implementation's
    report can be checked against the other's. `cst doctor` itself is ported
    with the read-only commands (#144).

  `test/rust-engine.test.js` requires the same value or error, and the same
  counts of processes, session queries, cache hits, fallbacks, native reads
  and direct reads, for every call. It runs on five repositories, including a
  SHA-256 repository and a clone of this one. A new mutation fuzz target,
  `fuzz-engine`, runs every parser of Git output in CI.
- Fix: a shared note record whose `applications`, `recreatedMerges`,
  `parents`, `absorbedCommits`, `absorbedChanges` or `carriedFrom` member had
  the wrong type crashed `cst metadata status` and `metadata validate`, and
  every other reader of the notes. It is now a `malformed-record` and is
  quarantined like any other structural fault (#172). A string in one of those
  members is no longer searched as if it were a list. The Rust model makes the
  same change.
- Found by the port: `createdAt` validity follows V8's non-ISO `Date.parse`
  fallback, which no other implementation can reproduce (#173).

## [0.20.0] - 2026-09-30

- The repository is now `jwh3times/causet` and the project board is "causet"
  (#168, ADR-0039 §7 step 5). Links throughout the README, `docs/`, the skills
  and `package.json` (`repository`, `homepage`, `bugs`, which npm provenance
  checks) point at the new name; GitHub redirects the old one. Update a
  clone's remote with
  `git remote set-url origin https://github.com/jwh3times/causet.git`.

- **Keep metadata under the causet names, and add `cst migrate`** (issue #159,
  ADR-0039 §1, §3, §4).
  - **New repositories** use `refs/notes/causet`, `refs/causet/*`, the
    `causet/` runtime directories and `.causet/specs/` from their first write,
    and new workspaces use `causet/ws/<name>` branches.
  - **Repositories with metadata from an earlier build keep working
    unchanged** under `refs/notes/vcs-lab`, `refs/vcs-lab/*`, `vcs-lab/` and
    `.vcs-lab/specs/`. `cst metadata status` reports them with the new
    info-level diagnostic `unmigrated-repository`, and `cst doctor` gains
    `migration` (`unmigrated`, `migrated` or `mixed`).
  - **`cst migrate [--dry-run] [--json]`** creates each new ref at its former
    ref's object in one transaction, repoints `notes.displayRef` and
    `notes.rewriteRef`, moves the runtime directories of every worktree, and
    stages `git mv .vcs-lab/specs .causet/specs` for you to commit.
    - It never deletes anything, and never commits.
    - It refuses while a reconciliation, rebase, export or import is in
      progress.
    - It records what it migrated in `<common dir>/causet/migration.json`
      (`causet.migration/v1`).
    - A former ref that advances afterwards is reported as the
      `legacy-ref-advanced` warning. Running `cst migrate` again fast-forwards
      the new ref, and refuses if both moved.
  - **Old records stay readable.** Records keep naming the refs they were
    written with, and every join translates them. Envelope import applies a
    manifest's `refs/notes/vcs-lab` or `refs/vcs-lab/resolutions/*` entries
    under the destination's own names. The README gives both fetch refspecs.
  - **Windows path limit:** the resolution-ref Windows path budget gains one
    character, so a 114-character repository root now fits.
  - **One extra process:** an empty `cst resolve list` now pays one repository
    context probe (`rev-parse`) to learn which refs to scan.

- **Write `causet.*` identifiers, and read `vcs-lab.*` ones forever** (issue
  #159, ADR-0039 §2). Every record, receipt, envelope, proof bundle, journal and
  JSON output this build writes names its family `causet.<family>/vN`: for
  example `causet.landing/v1`, and `causet.error/v1` for the `--json` failure
  envelope (the Rust CLI's too). The protocol profiles are now
  `causet.canonical-json/v1` and `causet.logical-id/v1`, the same algorithms
  under new labels, and `producer.name` is `causet`.
  - **Records already written keep `vcs-lab.*`**, inside their own hashed
    bytes, and are never rewritten. `vcs-lab.` is a permanent read-only alias:
    a legacy spelling classifies as its `causet.*` family (`legacyName: true`)
    with the same readability, scope and quarantine.
  - **Automation that matches a `schema` string should accept both
    spellings.** The catalog in `docs/schemas/` publishes `causet.*` `$id`s
    and accepts both in each `schema` member.
  - The capability document gains an additive `aliases` member, and
    negotiation treats a peer's `vcs-lab.*` families and profile labels as the
    same ones, so a v0.19.1 peer still negotiates a full exchange.
  - A build older than this one does not know `causet.*`. It quarantines new
    shared records (ADR-0020), which is safe and ends when it is upgraded.
  - `test/legacy-fixture.test.js` restores a repository written by v0.19.1 and
    requires identical reads apart from identifier spellings.

- Rename the user-facing environment variables from `VLAB_*` to `CAUSET_*`
  (issue #159, ADR-0039 §5): `CAUSET_ENGINE`, `CAUSET_FORECAST_ENGINE`,
  `CAUSET_GIT_SESSION`, `CAUSET_TRACE`, `CAUSET_AGENT`,
  `CAUSET_GIT_SESSION_DIAGNOSTICS[_FILE]`, `CAUSET_CLI[_REPORT]`,
  `CAUSET_BENCHMARK_HOST`, `CAUSET_REQUIRE_NATIVE`, and the Rust CLI's
  `CAUSET_DELEGATE` and `CAUSET_JS_CLI`. **Every `VLAB_*` name keeps working**
  during the migration window: it is read when its `CAUSET_*` name is not set,
  and loses when both are. `cst doctor` gains `legacyEnvironment`, the legacy
  variables still being read; nothing is printed on stderr. The benchmark
  baseline keeps recording host overrides under their former names, so
  existing baselines stay comparable.

- Rename the Rust crates to `causet-core`, `causet-binding` and `causet-cli`,
  and the optional prebuild to `native/prebuilds/<platform>-<arch>/causet-core.node`
  (issue #159, ADR-0039 §7 step 2). Rebuild with `npm run build:native`; a
  `vlab-core.node` left from an earlier build is no longer loaded.
- Rename the stderr diagnostic prefixes `[vlab trace]`, `[vlab session]` and
  `[vlab session-worker]` to `[cst trace]`, `[cst session]` and
  `[cst session-worker]` (issue #159, ADR-0039 §1). Anything that parses
  `--trace-git` output must match the new prefix. `scripts/perf-checkpoint.mjs`
  accepts both, so earlier builds stay measurable; the change alters the
  harness's `scriptSha256`, so compare checkpoints within one run.
- Rename the suite-internal fault and test hooks from `VLAB_TEST_*` to
  `CAUSET_TEST_*`, with no fallback (issue #159, ADR-0039 §1). Only the suites
  set them.
- Name the product causet, and the command `cst`, throughout the README,
  `docs/` and the agent skills (issue #159, ADR-0039 §7 step 2). The npm
  `description` replaces the experiment's tagline. Identifiers are unchanged
  until the migration: the `vcs-lab.*` record ids, `refs/notes/vcs-lab`,
  `refs/vcs-lab/*`, runtime paths, `VLAB_*`, and links to the repository and
  its project board.

- Add the Rust CLI skeleton (issue #141, ADR-0037 decision 4). The `native/`
  workspace now builds `cst`, a hybrid executable that is not yet packaged.
  - **It answers natively** help, `--version`, the global flag and
    environment failures, a flag missing its value, an unknown command, and
    every command's argument-only usage failure, human and `--json` alike.
    It takes the help text and the version from `src/cli.js` and
    `src/version.js` at build time, so neither can drift.
  - **It delegates everything else, whole,** to `node bin/vlab.js` with the
    same arguments, environment, working directory and streams, and returns
    its exit code. It finds `bin/vlab.js` above its own location, or at
    `VLAB_JS_CLI`. Delegation adds one process on Windows and none on POSIX,
    where the JavaScript CLI replaces it.
  - **`VLAB_DELEGATE`** is the forced-delegation switch: `always` sends every
    invocation to the JavaScript CLI, and `never` refuses to delegate, so a
    test can prove what is native.
  - `test/native-cli.test.js` compares every native answer with the
    JavaScript CLI byte for byte. It runs when a release build or a
    `VLAB_CLI` executable exists, which CI's native build provides.
    `.github/workflows/perf.yml` now measures `cst`.

## [0.19.1] - 2026-09-28

- Publish as `@holland-vip/causet` (ADR-0038, second amendment). npm refused
  the unscoped name `causet` as too similar to `case` and `faucet`, so v0.19.0
  was never published. Install with `npm install -g @holland-vip/causet`; the
  command is still `cst`, with the `vlab` alias. `package.json` gains
  `repository`, `homepage` and `bugs`, which npm provenance requires, and
  `publishConfig.access: public`.

## [0.19.0] - 2026-09-28

- Amend ADR-0038 (issue #139): the npm organization name `causet` is
  unavailable, so the platform packages are `@holland-vip/causet-<platform>`,
  movable to `@causet/` later without affecting users, who install `causet`.
  Because npm's terms forbid publishing to reserve a name, no placeholder
  packages are published: `causet` is first published as the real v0.19.0
  release, and each platform package when #150 builds it.

- Rename the command to `cst` and the package to `causet` (issue #158,
  ADR-0038). Help, usage, error prefixes (`cst: …`) and recovery hints name
  `cst`, `--version` prints `causet <version>`, and `npm pack` produces
  `causet-<version>.tgz`. **`vlab` remains an alias** for the same entry
  point, with identical output, until at least two minor releases after the
  Rust cutover; its removal will be announced a release ahead. Persisted and
  exchanged identifiers are unchanged for now: the `vcs-lab.*` record
  families, `refs/notes/vcs-lab`, `refs/vcs-lab/*`, `vlab/ws/*` branches,
  `.git/vcs-lab`, `VLAB_*`, the `[vlab trace]` diagnostic prefix, and the
  envelope `producer.name` of `causal-vcs-lab`. Their migration is #159.

- Accept migrating the persisted `vcs-lab` identifiers to `causet` (issue
  #159, ADR-0039). Existing records keep their `vcs-lab.*` ids forever,
  because rewriting them would change hashed bytes, so classification reads
  `vcs-lab.` as a permanent alias of `causet.` while writers emit only
  `causet.*`. A `cst migrate` command creates `refs/notes/causet` and
  `refs/causet/*` at the same objects, moves runtime directories, repoints the
  notes configuration and stages the spec-manifest move, and never deletes
  anything. Old refs, paths and `VLAB_*` variables stay readable for a window
  of at least two minor releases. This repository's origin migrates from a
  fresh clone by creating refs only. The owner renames the repository after
  the code migration.

- Accept how the Rust CLI is distributed through npm (issue #138, ADR-0038).
  The owner chose the name: the npm package is `causet`, for causal set, and
  the command is `cst`, with `vlab` kept as a transition alias; renaming the
  persisted `vcs-lab` identifiers and the repository is a separate migration
  (#159). The main package lists one package per platform
  (`@causet/cli-<platform>`) as exact-version `optionalDependencies`. Its
  `preinstall` step copies the verified platform executable onto the `bin`
  target before npm links it, so `cst` runs with no Node process on Windows
  and POSIX. A Node launcher remains the fallback when install scripts do not
  run. Nothing is downloaded or compiled at install time. The first release
  covers Windows x64 and Linux x64; arm64, musl and macOS follow in waves.
  Publishing uses npm trusted publishing with provenance, and code signing is
  deferred.

- Route every CLI launch in the test suites, the demos, the benchmark and the
  real-repository harness through `test-support/vlab-command.js`, so
  `VLAB_CLI=<executable> npm test` runs the same suites against another
  implementation of the CLI, such as the Rust port (issue #140, ADR-0037). A
  `.js` path runs under Node and anything else is executed directly. When
  `VLAB_CLI` is set, each test that never invoked the CLI is reported as
  module-level, and `VLAB_CLI_REPORT=<file>` collects them for counting. With
  `VLAB_CLI` unset, nothing changes.

- Add `.github/workflows/perf.yml`, which runs the performance checkpoint
  harness on GitHub-hosted Windows and Ubuntu runners on manual dispatch,
  weekly on `main`, and for pull requests touching `native/`, the harness, or
  the workflow (issue #151). It reports what a shared runner can measure
  fairly (byte equality, exit status, Git process counts, and comparisons
  within one run) as a job summary and a 90-day artifact. It adds the Rust CLI
  automatically once a `vlab` binary is built. Timings never fail it; absolute
  figures remain the local reference host's.

- Add `scripts/perf-checkpoint.mjs`, the whole-command benchmark for the Rust
  CLI program's performance checkpoints (issue #151, ADR-0037). It times
  complete `vlab` processes per implementation against a plain-Git floor on
  three fixtures it builds itself: a pinned real clone, the scale fixture with
  a populated resolution catalog, and a deterministic template repository
  copied fresh for every write sample. It covers startup, 20 read commands
  measured under both engines, and 10 writes. It checks byte equality across
  samples, engines and implementations, and counts Git processes from trace
  lines. Results are reported, never gating. The procedure lives on the wiki's
  Performance testing page.

- Accept reimplementing the CLI in Rust as a semantics-preserving port (issue
  #137, ADR-0037). The goal is a standalone `vlab` that runs without Node.js
  (program #136). The port is Gate A work rather than phase 5 of ADR-0015,
  which is marked amended. For this program only, it waives Gate A's
  named-budget precondition and its two-release sunset. The only stop rule is
  parity. Benchmarks never stop the program: they run at checkpoints and are
  reported on the Performance testing wiki page, and a regression becomes an
  optimization issue. Git stays a runtime requirement. During the transition,
  a hybrid binary delegates each unported command to the JavaScript CLI, which
  stays the byte-for-byte oracle until two minor releases after cutover.
  `docs/product.md` §15 gains the CLI-port track, and GP-12 notes it.

## [0.18.0] - 2026-09-27

- List parked disputes under `refs/vcs-lab/quarantine/` by prefix instead of
  a `*/*` glob, which the native engine refuses. Results are unchanged, since
  both callers already keep only two-level refs. With the native engine,
  `vlab metadata status` now answers both quarantine listings natively. On a
  clone of this repository it went from 5 Git processes to 3, and its median
  from 277 ms to 214 ms (issue #42).

- Stop native-engine `vlab` processes from occasionally aborting on exit on
  Windows with `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` after
  printing correct output (issue #130). The binding returned object contents
  as external buffers with Rust finalizers, which could run during environment
  teardown. It now copies contents into Node-owned buffers. A process reading
  the contents of 388 objects crashed in 47 of 300 runs before the change and
  in none of 300 after.

- Replace `scripts/sync-agent-assets.mjs` with `scripts/sync-agents.mjs`, the
  agent-mirror generator shared byte-for-byte across repositories, and its
  `node:test` suite `scripts/sync-agents.test.mjs` (which `npm test` now picks
  up). `npm run sync:agents` keeps its name; `npm run sync:agents:check`
  replaces `npm run sync:agents -- --check` in CI and the docs. Every generated
  `SKILL.md` banner now names `node scripts/sync-agents.mjs`. Behavior changes
  are recorded in [the mirror conventions](docs/agents/mirrors.md): generated
  Codex TOML closes `'''` on the body's last line, a body holding `'''` falls
  back to an escaped string instead of failing, read-only tool lists add
  `sandbox_mode = "read-only"`, an agent `name` must match its filename,
  regeneration prunes empty generated directories, a symlink in a generated
  tree is removed as an orphan rather than rejected, and a `--hook` mode
  serves as a Claude Code PostToolUse hook.

- Make `vlab doctor --differential` compare `inspectGitObjects` natively
  (issue #125). Its probe passed ref-rooted expressions such as
  `HEAD^{commit}`, which the native binding refuses by design, so the
  operation fell back to Git and was reported `equal` against itself; the
  probe now uses OID-rooted expressions, and all five native operations are
  compared. Like the other HEAD-derived probes, it is now `skipped` in a
  repository with no commit on HEAD.

- Report a native-engine fallback caused by an input the binding refuses by
  design as `unsupported-input` instead of `native-error` (issue #125,
  [ADR-0019 amendment](docs/adr/0019-route-every-git-read-through-one-engine-seam.md#amendment-2026-09-26)).
  This covers a ref-rooted object name, an unsupported ref pattern, peel or
  notes ref, a SHA-256, reftable or otherwise extended repository, a UNC or
  aliased path, and command-scope Git configuration. `native-error` now means
  a budget was exhausted, a tree was malformed, or the binding failed. The
  binding also reports a SHA-256 repository as `unsupported repository
  profile` instead of surfacing gix's configuration-load failure.

- Keep a missing causal-note attachment as an integrity error while making the
  likely notes-only-fetch case actionable (issue #120). Human and JSON
  diagnostics now direct the reader to fetch `refs/notes/vcs-lab` together
  with `refs/vcs-lab/*`, validate again, and restore the object from a trusted
  source if it remains absent. The README and architecture guide now state
  that an ordinary branch clone does not include either causal namespace.

## [0.17.0] - 2026-09-22

- Add declared interactive rewrite actions to causal rebase (issue #30,
  [ADR-0035](docs/adr/0035-make-interactive-rewrites-declare-what-they-do-to-identity.md)).
  `--reword <commit>`, `--edit <commit>`, `--squash <subject>=<target>`, and
  `--fixup <subject>=<target>` are plan actions covered by the plan
  fingerprint, not instructions handed to Git's sequencer. The four are not
  variations of one operation, and each declares its own rule about logical
  identity.

  **The consequential one is `edit`, and it narrows ADR-0004.** `edit` changes
  what an identity contains while keeping it, which makes it the one local
  operation that can make a proof in another clone wrong: a peer holding a
  receipt for that identity would go on reporting it covered for content that no
  longer exists. It now publishes a `vcs-lab.amendment/v1` naming the identity
  and the trees on either side of the edit, and `src/merge-plan.js` reads it:
  for an identity with a reachable amendment, a bare `Change-Id` match is
  classified `candidate-equivalent` with proof `amended-change-id` rather than
  `covered`.

  That is the first time this repository has removed anything from the
  exact-evidence list, and it is deliberately narrow. The commit-based proofs
  are untouched — a receipt naming a specific commit still proves that commit,
  and ancestry still proves what ancestry proves — because neither reasons from
  the name. The downgrade lands in the class that already asks a person rather
  than inventing a new one, and it only ever weakens a conclusion. An edit whose
  tree did not change publishes nothing, because nothing diverged.
  `docs/identity/README.md` now states the weaker claim it has to: an identity
  names the same work everywhere **unless an amendment says otherwise**.

  `reword` composes the `Change-Id` trailer itself and refuses a message
  declaring a different one, so rewording is neither a way to get a new identity
  by accident nor a way to fail to get one and not be told; `--fork` remains how
  you ask for one. `squash` and `fixup` reuse the landing absorption model: the
  survivor keeps its own identity and carries **exactly one** trailer, and the
  absorbed identities go in a `vcs-lab.interactive-absorption/v1` record.
  Git's sequencer concatenates squashed messages, which would put several
  trailers on one commit and make the surviving identity depend on parse order.
  The two differ only in whether the absorbed prose is kept.

  `reword` and `edit` pause after the change is applied, so the work is already
  in the worktree when the caller is asked for a message or for content. An
  `edit` is the only action whose result a forecast cannot predict, so a
  forecast containing one reports `pauses-for-content` with no predicted tree
  and says, when refused as an approval, that this is why.

  New `src/rebase-interactive.js` owns the declaration and every shape the
  contract refuses — an action on a commit the rebase does not replay, two
  actions on one commit, a target that comes after its subject, a chain that
  would make the surviving identity depend on resolution order, and a recreated
  merge named as a subject, which claims nothing and so has no identity to
  rewrite. It mints no identity and reads no repository.

  Record versions: `vcs-lab.rebase-plan/v3`, `vcs-lab.rebase-forecast/v3`,
  `vcs-lab.rebase-operation/v3`, `vcs-lab.rebase/v3`, plus the two new note
  record families. The receipt is a strict superset and v1 and v2 stay readable;
  the journal and the forecast are refused at superseded versions, as before.
  Two identity namespaces join the closed set: `amend` and `absorb`.

- Give a conflicted absorption the same two chances a conflicted pick gets
  (issue #122). `--squash` and `--fixup` apply the absorbed change with the same
  three-way machinery as any pick, so its conflicts carry the same
  `ordered-three-way-blobs/v1` signatures and are reusable under the same exact
  rules — but the absorption step took neither chance. It aborted the partial
  apply and told the caller to abort the whole rebase.

  Now an exact prior resolution settles it unattended, and anything else
  **pauses** rather than blocking: `vlab rebase --continue` folds in the change
  that stopped and then the ones after it. The absorption cursor is journaled,
  so a pause in the middle of several absorbed changes resumes at the one that
  stopped instead of re-applying what was already folded in. A resolution
  decided or reused while absorbing publishes as an ordinary
  `vcs-lab.resolution/v1`, because an absorption producing the conflict changes
  nothing about its signature (ADR-0007, ADR-0035).

  The forecast takes the one chance it can: it reuses an exact resolution and
  predicts a complete tree, and otherwise blocks naming the absorbed change and
  its paths rather than reporting a generic failure.

  **A recovery defect came with it, fixed before this release.**
  `cherry-pick --no-commit` leaves no `CHERRY_PICK_HEAD` and no sequencer
  directory when it conflicts — only unmerged index entries — so `vlab rebase --abort` saw neither a pending pick
  nor a pending merge, fell through to its clean check, and refused with
  `dirty-worktree` on the operation's own conflict. Abort now recognizes the
  journaled `awaiting-absorption` state, exactly as it already recognizes a
  re-materialized overlay. It was reachable only by a conflicted absorption,
  which is why nothing caught it: the state that produced it was the state
  that had no path out.

  `vcs-lab.rebase-operation/v3` gains the `awaiting-absorption` state. No record
  version changes.

- Preserve merges through a causal rebase instead of refusing them (issue #29,
  [ADR-0034](docs/adr/0034-recreate-merges-as-joins-that-claim-nothing.md)).
  A range containing a two-parent merge whose parents are both in the range or
  ancestors of the new base is now planned, forecast, and executed: the join is
  recreated from its rewritten parents and the topology survives the rewrite.
  Before this, `buildRebasePlan` refused any such range outright.

  The load-bearing part is what a recreated merge does **not** do. It claims
  nothing about the changes beneath it. It never enters `changes`,
  `replayQueue`, `omitted`, `candidates`, or `counts`, because a merge applies
  no change and there is nothing to classify; it is never absorbed by the
  receipt; and its `recreated-merge` relation is not an application relation and
  is counted as none. Coverage keeps coming from the per-change applications
  alone. A rewrite that let a recreated merge vouch for the work beneath it
  would manufacture coverage nobody re-proved, which is the one unsound step the
  ADR exists to forbid — so the coverage lattice and every proof rule are
  unchanged, and `vlab verify-proof` needed no change at all.

  Each recreated merge takes a **new** `ch_` identity recording the merge it
  came from, uniformly. A rebase replaces the parents by construction, so it is
  a different join even when its resolution is byte-identical, and preserving
  the original identity would assert a sameness the operation cannot support.
  It carries forward exactly one thing: the resolutions the join needed, each
  published as an ordinary `vcs-lab.resolution/v1` record, because a merge
  rather than a pick producing the conflict changes nothing about its signature.

  Two shapes are still refused, by name and before any mutation. An octopus
  merge is `unsupported-repository-shape`: the order it resolved in is not
  recoverable from its result, so its recreation cannot be forecast. A merge
  with a parent that is neither in the range nor an ancestor of the new base is
  `unsupported-range`: the join would reference a line this rebase is not
  rewriting and cannot map. Both are deliberate scope, and each refusal names
  the commit it is about rather than reporting that the repository has merges.

  ADR-0034 left one sub-decision to implementation: what the flattening form is
  called once a preserving form exists. There is nothing to rename. The form
  this replaces *refused* merges rather than flattening them, so `mode` is a
  fact about the range — `linear` when it contains no merge, `merge-preserving`
  when it does — and a range without one is planned, forecast, and executed
  exactly as it always was, down to the replay queue and the merge-tree engine
  that answers it. A merge-preserving program falls back to the worktree oracle,
  which has no notion of a second parent to approximate.

  A linear rewrite pays nothing for any of this. The parent mapping is built
  only when a program has a merge to resolve against it: filling it on every
  path cost one `rev-parse` per step, which is one process per step on the
  ordinary Git transport and showed up as a 63-to-75 process regression in the
  `forecast:worktree-ordinary` benchmark before it was caught.

  New `src/rebase-topology.js` owns the range topology, the shape scope, the
  rewrite program, and the parent mapping. The forecast and the application run
  the same program through the same parent resolver, so the two cannot disagree
  by construction rather than by matching code. The plan fingerprint covers the
  preserved topology, because a merge never reaches `changes` and two ranges
  with identical replay queues can still join them differently — an approval for
  one shape cannot authorize another. `commitTopology` joins the engine seam as
  its 44th read.

  Record versions: `vcs-lab.rebase-plan/v2`, `vcs-lab.rebase-forecast/v2`,
  `vcs-lab.rebase-operation/v2`, and `vcs-lab.rebase/v2`. The receipt is a
  strict superset and v1 is still read — a v1 receipt was necessarily a rewrite
  with no merge in range, because no earlier build could execute one. The
  journal and the forecast are refused at v1 rather than migrated: a v1 queue
  cannot express a recreated merge, and a v1 forecast pins a plan fingerprint no
  v2 plan can match, so refusing by version says *regenerate* where accepting
  would say *stale* for a reason the reader could not act on. Both are
  worktree-private.

- Settle the three board items whose gate was a written decision:
  merge-preserving causal rebase (issue #29,
  [ADR-0034](docs/adr/0034-recreate-merges-as-joins-that-claim-nothing.md)),
  interactive identity decisions (issue #30,
  [ADR-0035](docs/adr/0035-make-interactive-rewrites-declare-what-they-do-to-identity.md)),
  and the lower-confidence resolution tier (issue #35, FR-RES-07,
  [ADR-0036](docs/adr/0036-keep-suggested-resolutions-outside-the-resolution-family.md)).
  All three are **Accepted** and change no behavior yet; each names the record
  versions its implementation will need, so the cost is visible before anyone
  commits to it. `docs/CONTEXT.md` gains the four terms the decisions settled:
  recreated merge, amendment, interactive absorption, and suggested resolution.

  ADR-0034 answers the question #29 was opened for — what a receipt for a
  recreated merge may claim. A merge contributes nothing of its own except the
  resolutions that made the join, so a recreated merge claims nothing about the
  changes beneath it, takes a new identity recording the merge it came from, and
  carries only its resolutions through the existing exact rules. Coverage keeps
  coming from per-change applications alone, which is what stops a rewrite
  manufacturing evidence.

  ADR-0035 names the hazard that shapes interactive rebase: Change-Id coverage
  assumes an identity means the same work everywhere, and `edit` breaks that
  silently across clones. Each of the four operations gets its own rule —
  `reword` composes the trailer itself rather than trusting an editor, `edit`
  retains identity but publishes an amendment that downgrades bare Change-Id
  coverage, and `squash`/`fixup` reuse the landing absorption model with exactly
  one surviving trailer instead of Git's concatenated messages.

  ADR-0036 makes ADR-0007's "cannot masquerade as exact or deterministic"
  structural instead of advisory. A suggested resolution is a separate
  worktree-private family the exact-reuse path cannot read, rather than a
  confidence field every future reader would have to honour; acceptance is a
  person editing the file, after which the existing capture path records an
  ordinary exact resolution.

  Three sub-decisions are deliberately left open rather than settled by
  acceptance: what the flattening rebase form is called once a preserving form
  exists, whether `edit` ships in the first interactive version, and whether the
  suggestion tier is built at all. The first two are implementation-time scope;
  the third keeps FR-RES-07 Planned, because ADR-0036 establishes that the tier
  *can* be made safe without arguing that it is worth having.

- Stop the benchmark check failing on every unidentified host (issue #100).
  Without `--host`, reference selection fell back to `legacyHosts.<platform>`,
  which is frozen at whatever the code did when it was captured and is never
  refreshed. The Windows entry records 41 publication processes against a current
  ~139, so an unidentified run reported a regression that had not happened.

  Deterministic process, record, and materialization counts are properties of the
  code; latency is a property of the machine. That distinction is why latency is
  skipped without an identified host, and it means any default-mode entry
  recorded on this platform can supply the counts. Selection now prefers the most
  recent identified entry for the platform — identified entries move with the
  code, because every re-record commits its reason — and falls back to the frozen
  OS entry only when none shares the platform. Latency stays skipped either way,
  and the check keeps its teeth: a genuine growth past the maintained count still
  fails.

- Stop a fixture-hygiene assertion racing a concurrent suite (issue #114). The
  scale-benchmark test snapshotted the shared `os.tmpdir()`, which
  `test/schema-catalog.test.js` writes to as well when `node --test` runs files
  concurrently; it failed once in the v0.16.0 release dispatch on one platform
  and mode. The test now gives its benchmark child processes a private temporary
  directory and asserts that it is left empty, which no interleaving can affect
  and which also catches any other scratch directory a run leaves behind. No
  product behavior changed.

## [0.16.0] - 2026-09-20

- Allow a checkpoint to be an input to a causal rebase (issue #28; ADR-0028
  decision 5). `--target-checkpoint` on `vlab rebase-forecast` pins one checkpoint
  of the caller's workspace as an overlay, and `vlab rebase --use-forecast` carries
  it through the rewrite instead of refusing the dirty worktree.

  The contract is the one #26 shipped, inherited unchanged: the overlay is
  uncommitted context, it changes no coverage decision — the plan, its
  fingerprint, and the committed predicted tree are identical with and without it
  — no receipt mentions it, a drifted worktree refuses with `stale-overlay` before
  anything moves, and abort restores the original tip first and the captured
  worktree second. The same `vcs-lab.checkpoint/v1` commit, the same
  `stale-overlay` code, the same second predicted tree.

  Two things a rebase decides that reconciliation did not. The overlay merges onto
  the *rewritten tip*, with the tree the branch held before the rebase as the
  merge base, and that prediction is pinned once per run rather than once per
  pick. And the reduction to the committed head has to happen before the reset
  onto the new base, because that reset would discard the overlay's tracked edits
  and strand its untracked files.

  The merge is again what keeps the rebase: writing the checkpoint's tree back
  would restore the pre-rebase content of every path the new base changed. The
  suite pins that with a scenario in which all four trees differ — source,
  rewritten result, overlay, and re-materialized — so the identical-tree shortcut
  cannot hide the mistake, and confirms that the prediction check refuses and
  publishes nothing when re-materialization is done as a tree write.

  `vcs-lab.rebase-forecast/v1` and `vcs-lab.rebase-operation/v1` gain the overlay
  members as optional supersets, so a record written without an overlay is
  unchanged. The `scope` member of a rebase forecast, previously fixed at
  `committed-heads`, now also takes `target-checkpoint`.

  The human result of `vlab rebase` and `vlab reconcile` now states what became of
  a carried overlay. The member was already in the reconciliation result and only
  the rendering was missing.

- Make abort reachable from a re-materialization mismatch, on both applications.
  ADR-0028 names abort as the recovery for that state and the refusal says so in
  as many words, but abort was refusing it with `dirty-worktree`: by the time the
  re-materialized tree is compared with the prediction, the merged draft is
  already in the worktree and there is no pending cherry-pick, so abort's clean
  check ran and stopped the very recovery it was told to run. Reproduced on both
  `vlab reconcile --abort` and `vlab rebase --abort`; the reconciliation half
  arrived with #26 in v0.15.0 and had not been exercised.

  The journals now record `overlayRematerialized` at the moment the draft goes
  back, and abort skips the clean check only when that flag is set. The check
  exists to protect the user's own edits, and in that one state the dirt is the
  merged draft the operation itself wrote — which abort replaces with the
  captured version anyway. A pending operation with a hand-edited worktree still
  refuses, which the regression test asserts alongside both recoveries.

- Correct what a 2026-09-20 documentation audit found. `docs/architecture.md`
  §21 still said automatic capability negotiation was not implemented, which
  contradicted FR-PROTO-06 and ADR-0033 — negotiation shipped offline in v0.15.0
  and only the gateway is missing. FR-REC-12 still read "Implemented for source
  checkpoints", which understated #26 and #28. `docs/CONTEXT.md` was reachable
  only from the agent configuration, so the docs index now carries the glossary.
  `docs/testing.md` gains a section for the seven repository-machinery suites it
  never named, the known no-`--host` benchmark failure on Windows
  ([#100](https://github.com/jwh3times/vcs-lab/issues/100)), and why the forecast
  engine default is split by platform
  ([#8](https://github.com/jwh3times/vcs-lab/issues/8)).

  FR-SPEC-13 was the one incomplete requirement whose trace pointed only at
  closed issues, which made §15's promise of a trace to a live issue false for
  it; [#111](https://github.com/jwh3times/vcs-lab/issues/111) now carries it,
  gated on selecting a format.

## [0.15.0] - 2026-09-19

- Refresh the `lab-windows-a` benchmark baseline for the conflict-policy ref
  scan. ADR-0030 requires every metadata read to know which records are parked,
  and `parkedRecordIds` answers that with one `for-each-ref` over
  `refs/vcs-lab/quarantine/*/*` reading ref names only. That is one added Git
  process on the metadata read path: `metadataStatus` moves 8 -> 9 processes and
  `forecast:worktree-ordinary`, which reads metadata once, 62 -> 63. Latency
  stayed inside the tolerated ratio on every phase, `resolutionCatalog` fell
  3 -> 2 processes, and `publication` fell 140 -> 139. Folding this scan into an
  existing ref enumeration is tracked on
  [issue #100](https://github.com/jwh3times/vcs-lab/issues/100).

- Implement target-checkpoint forecasts (issue #26; ADR-0028).
  `--target-checkpoint` on `vlab forecast` and `vlab workspace forecast` pins one
  checkpoint of the target workspace as an overlay: uncommitted work carried
  through an application and put back afterwards.

  An overlay is context, never a committed draft. It changes no coverage
  decision — the plan, its fingerprint, and the committed predicted tree are
  exactly what they are without one — its draft identity is display and audit
  only, and no receipt mentions it. What the forecast adds is a second predicted
  tree: the worktree after the overlay is re-materialized, computed as a
  three-way merge of the target tree before application, the committed result,
  and the overlay tree.

  That merge is the definition of re-materialization, not an optimization. A
  checkpoint captures the whole worktree at its base, so writing that tree back
  over an applied result would restore the pre-application version of every path
  the application touched and silently undo the work; the merge keeps the applied
  changes and re-applies only the draft.

  Nothing is captured on a user's behalf: uncommitted work with no checkpoint is
  refused. Once approved, the live tree must still equal the overlay tree, or the
  run refuses with the new `stale-overlay` code before touching anything — a
  drifted worktree means the capture is behind, and the newer work is left alone.
  A moved base head or a missing checkpoint object is `stale-forecast`.

  Applying reduces the worktree to the committed head with the overlay safe in its
  checkpoint, replays the changes, verifies the committed result tree, then
  re-materializes the overlay and verifies it against the prediction; only then are
  receipts published. A mismatch leaves `forecast-mismatch` with abort as the
  recovery and publishes nothing. Abort restores the committed tip first and
  unconditionally, then the captured worktree including untracked files; an overlay
  whose object is gone is reported unrecoverable and the worktree left clean rather
  than half-written.

- Generalize causal rebase to explicit linear ranges (issue #27; ADR-0032).
  `--from <base>` names the exclusive lower bound of the source set on
  `rebase-plan`, `rebase-forecast`, and `rebase`. Without it the base is the
  physical merge base, so a v1 plan is unchanged — the suite builds the same plan
  both ways and compares it, fingerprint included, because the generalization is
  only safe if it leaves v1 alone.

  A range moves only where the change list starts. `physicalBase` keeps its
  meaning and the effective-base and candidate logic still read it, so a commit
  below the range base is *absent* from `changes` rather than filtered out of it
  afterwards: there is no member left for it to linger in and nothing that could
  classify, absorb, or cover it. What the caller leaves behind is declared
  instead — the plan and the summary receipt carry `excludedByRange` with commit,
  `Change-Id`, and subject for each one. Nothing is dropped silently, and nothing
  is proven about it either.

  Three shapes are refused with the new `unsupported-range` code: a base that is
  not an ancestor of the tip, a base that is the tip, and a tip that is not a
  branch tip. The last would need the commits after it re-parented, which is
  interactive editing (#30) rather than something a linear range does quietly.

  The forecast pins `range.base` beside the heads and trees it already pinned, and
  the plan fingerprint covers the base, so an approval for one range refuses to
  authorize another and says which two ranges disagreed. `range.explicit` is
  deliberately outside the fingerprint: naming the same base is the same range.
  Per-commit origin/result mapping, unexpected-empty blocking, and abort are
  unchanged.

- Bind a proof bundle to Git's own objects, so a verifier without the repository
  can check it (issue #36, FR-PLAN-08; ADR-0031). `vcs-lab.proof-bundle/v2` is a
  strict superset of v1: the v1 members and the repository-backed comparison are
  unchanged, and v2 adds the raw commit objects of `physicalBase..sourceHead`, a
  commit path from the target head for every positive coverage claim, an
  inclusion proof from the notes tip to each receipt the classification relies
  on, and the anchors those proofs terminate at.

  The mechanism is that the verifier recomputes every carried object's id from
  its bytes. A sender chooses what to put in a bundle but cannot choose the id of
  a commit whose message it altered, so the four adversarial shapes #46 found —
  omitting a change, injecting a commit from an unrelated repository,
  substituting a foreign commit id, and borrowing a Change-Id — now fail offline
  after the forger restates the bundle hash, where before they passed. Forging a
  receipt blob and rewriting a carried object fail the same way.

  Conclusions are reported at a tier, and the tiers are different statements
  rather than degrees of confidence: *self-consistent* says the classification
  follows from what the bundle states, *bound* says that evidence is tied to Git
  objects between the heads the bundle states, and *anchored* says those heads are
  the real ones. `vlab verify-proof --anchors-from <remote>` supplies the last
  one with `git ls-remote` against a remote the **verifier** names; a remote
  named inside the bundle is only a hint, because its producer controls that
  name, and root commits are not ref tips so that channel reports them as
  unsupplied rather than confirmed.

  Absence stays out of reach without objects: `new` is a claim about the whole
  target history and `candidate-equivalent` is a claim about trees, so both are
  reported as claimed rather than proven, `ok` never asserts a conclusion the
  carried material cannot support, and the result lists each unavailable
  conclusion with its reason. A v1 bundle still verifies, at the self-consistent
  tier only. A producer whose proofs would exceed `proofBundleBytes` refuses to
  emit and names the member that did not fit, because a truncated proof cannot be
  told apart from an omission.

  `vcs-lab.proof-bundle` is now a registered family in `RECORD_FAMILIES` — scope
  `envelope`, written v2, also reads v1, refused on anything else — which
  completes ADR-0033's dependent branch: `bound-source-inventory/v1` is
  advertised as a feature and `proofBundleBytes` is advertised as a bound.

  One assertion changed meaning rather than breaking: the integration suite used
  to record that an offline verifier could not discover omitted history, which
  was the honest limit of v1. It now discovers it, while still reporting that the
  repository was not consulted and that absence remains unproven.

- Advertise capabilities and negotiate them offline (issue #37, FR-PROTO-06;
  ADR-0033). `vlab capabilities` prints a `vcs-lab.capabilities/v1` document
  projected from `RECORD_FAMILIES`, `RESOURCE_BOUNDS`, and the profile and
  algorithm constants, so what a build says it can do cannot drift from what it
  does; `test/schema-compatibility.test.js` fails the suite when a registry
  change is not advertised. The document is build-scoped outside a repository and
  repository-scoped inside one, and producing it writes nothing — in particular
  it does not call `initLab`.

  `vlab capabilities --against <document|envelope-directory>` negotiates, as a
  pure function of the two documents: it reads no network, no repository, and no
  clock, so where the peer's document came from cannot change the result. That is
  what keeps offline envelope inspection a first-class path rather than a
  fallback; a gateway would add only the *current* document of a party not in the
  room, and remains unscheduled.

  The report separates an exchange that is smaller from one that is impossible. A
  family version gap filters the records the peer cannot read — a stored record's
  version is fixed by whoever wrote it and is never re-encoded — names them with
  the disposition the peer's own document states, and exits non-zero while the
  exchange stays possible. A profile, algorithm, object-format, or lineage
  disagreement, or a peer that reads no capability version this build writes,
  refuses with the new `no-common-version` code, or `repository-mismatch` for the
  repository cases, before anything moves. Feature tokens are opaque, so one a
  reader does not know is ignored rather than refused, and bounds are the
  receiver's. Negotiating against an envelope reports its families as *not
  stated* rather than as unreadable, because a v1 manifest carries a producer, a
  repository, and feature tokens and nothing else.

  New family `vcs-lab.capabilities/v1` in a new `advertisement` scope, refused on
  an unknown version; new `capabilityDocumentBytes` bound, checked before the
  document is parsed; new `no-common-version` error code. The envelope's four
  `capabilities` tokens finally have a published meaning: they and the document
  now read one registry, so an envelope cannot claim a behavior its producer does
  not advertise. The reserved-member hashing rule the envelope manifest already
  used is shared as `hashedPayload` in `src/canonical-json.js`, with byte-identical
  results, so a future detached signature covers exactly what either hash covered.

  Not in this increment, and not deferred by accident: registering
  `vcs-lab.proof-bundle` as an exchanged family and advertising
  `bound-source-inventory/v1` arrive with the proof bundle's v2 (#36), as #37
  says.

- Implement the ADR-0030 conflict policy (issue #102). Identity is the only
  conflict key, and every reader now applies the same one: `readCausalRecordCatalog`
  builds its conflict set from both an identifier duplicated inside the notes tree
  and an identifier a parked incoming copy disputes, so the planner, the resolution
  catalog, and `vlab metadata status` cannot disagree about which facts exist. A
  conflicted fact contributes nothing on either side, and the plan, the stored
  forecast, and the published receipt carry a `quarantinedFacts` list naming the
  reachable identifiers that were excluded, so a reviewer can see that coverage
  rested on reduced evidence. It is deliberately outside every plan fingerprint: a
  quarantine that changes a classification already changes `changes`, and hashing
  it would invalidate stored forecasts for no behavioral reason. Nothing blocks.

  `vlab metadata import --apply --park-conflicts` applies the non-conflicting
  records and refs atomically and writes each conflicting incoming record, with
  its envelope hash and source lineage, as the blob of one ref under
  `refs/vcs-lab/quarantine/<lineage>/<record id>`. The default import keeps its
  refuse-whole-envelope behavior; park mode is the only mode an automatic
  transport may use. Parked records are inspectable with `git cat-file -p`, listed
  by `vlab metadata status` beside the local digests they dispute, and excluded
  from every reader and from export. The namespace is local, so nothing fetches or
  pushes it.

  `vlab metadata dispose <record id> --keep-local|--replace-local [--reason]`
  resolves one dispute: keep-local removes the parked copy, replace-local rewrites
  the local record to the parked content under the notes lock, and both record a
  `vcs-lab.disposition/v1` entry naming the digest kept and the digests rejected.
  A later exchange carrying a rejected digest is reported as already disposed
  rather than parked again. The registry is shared-local on purpose: two clones
  may dispose the same conflict differently, and that disagreement is real.

  New families `vcs-lab.quarantined-record/v1`, `vcs-lab.dispositions/v1`, and
  `vcs-lab.disposition/v1` are registered in `RECORD_FAMILIES` and published in
  the schema catalog and the compatibility table in the same commit, all
  shared-local and all refused on an unknown version; `noteContainerBytes` now
  also bounds a parked-record blob. `vcs-lab.metadata-disposition/v1` is the new
  command output. The `disposition` logical-ID namespace is added, which
  `docs/identity/` already permits inside v1; that table also regains `prov`,
  which had been missing from it. Every addition to an existing document is an
  optional member, so no version moves.

- Accept ADR-0028 through ADR-0033 (owner decisions, 2026-09-17). Target
  overlays (#26), declared lineage bridges with local-only acceptance built
  with envelope v2 (#43), the conflict policy with park-and-dispose (#44), proof
  bundle v2 with reachability proofs by default, notes-tip inclusion anchors,
  and `git ls-remote` anchors against a verifier-chosen remote (#36), explicit
  rebase ranges after the question-5 walkthrough matched every prediction
  (#27), and offline-first capability negotiation (#37). ADR-0030 is amended:
  the one-receipt-per-attachment conflict rule is dropped, because a no-op
  re-run of `vlab reconcile` legitimately attaches a second reconciliation
  receipt to the same commit. `docs/CONTEXT.md` starts the domain glossary
  with the terms these decisions settle. No behavior changes yet.

- Refuse a newer proof-bundle version as `unknown-schema-version` (issue
  #98). `vlab verify-proof` reported `vcs-lab.proof-bundle/v2` and later as
  `wrong-record-family`, whose published response is to stop and surface the
  document to a human; the right family at an unreadable version now gets the
  version refusal, naming the version this build reads, so the remedy is the
  build that wrote it. Another family, or a document naming no schema, keeps
  `wrong-record-family`.

- Hand sessions off between machines through Proton Drive. `/handoff` now
  alerts on work not merged to `main`, publishes its document to the synced
  `Documents/Handoffs` folder, records it as the repository's active handoff
  in `handoff_map.json` through `scripts/handoff-map.mjs`, and closes with
  `end-session`; the new `/lets-go` skill resumes from that handoff and clears
  its map entry. On a machine without the Proton Drive desktop client, both
  skills treat `HANDOFFS_DIR` as a local mirror and pull and push the
  map and document through the `proton-drive` CLI. `handoff` leaves
  `skills-lock.json` because it no longer tracks the upstream skill.

- Warn about near-duplicate provenance actor names (issue #34 side finding).
  `vlab audit identity` reports `near-duplicate-actor-names` when two declared
  actors look like one actor spelled differently, such as `codex` and
  `OpenAI Codex` in this repository's own history, while a version difference
  such as `claude-opus-5` and `claude-opus-5-1` stays silent. The warning
  leaves the exit code at zero and rewrites no record; `summary` gains the
  optional `nearDuplicateActors` count within `vcs-lab.identity-audit/v1`.
  `docs/identity/README.md` §8 records the actor naming convention.

- Propose capability negotiation for a narrow remote gateway (issue #37,
  ADR-0033, Proposed): negotiation is a pure function of two
  `vcs-lab.capabilities/v1` documents projected from the runtime registries,
  so every gateway conclusion is reproducible offline through a proposed
  `vlab capabilities --against`; stored records are filtered per record
  rather than re-encoded, a missing common version fails as
  `no-common-version`, and the gateway plans, stores, and authenticates
  nothing. No behavior changes until the owner decides.

- Lead the empty-replay block message of `vlab rebase` with vlab's own
  instruction (`vlab rebase --abort`) and place Git's advice after it, so
  the first line an evaluator reads is not `git cherry-pick --skip`, the
  out-of-band path the next command refuses (found by the #27 walkthrough).

- Propose explicit linear ranges for causal rebase (issue #27, ADR-0032,
  Proposed): `--from <base>` restricts the current branch's source set, the
  commits between the physical base and `<base>` are listed in the plan and
  recorded in the receipt as excluded by range without any coverage claim,
  the forecast pins the base, execution stays on the checked-out branch, and
  mid-branch tips, merges, and dirty overlays remain refused. A reproducible
  three-scenario walkthrough for the question-5 usability judgement is
  retained on the issue. No behavior changes until the owner decides.

## [0.14.0] - 2026-09-15

- Verify proof bundles against a fork of their repository (issue #89).
  `vlab verify-proof` now applies the lineage relation `vlab metadata import`
  uses: a repository that shares a root with the bundle's is compared, and
  the result reports `lineageRelation` (`same` or `fork`), while only an
  unrelated or incompatible lineage is reported as `different-repository`,
  now with the relation named. The human report gains a `lineage` line.

- Derive repository lineage with replacement objects disabled (issue #88). A
  local `git replace` graft of a foreign root onto this repository's root no
  longer changes the lineage identity, so an unrelated envelope stays refused
  and a foreign proof bundle stays `different-repository`. Other reads still
  honor replacements; widening that is a scope decision recorded on the issue.

- Exclude identifier-conflicted causal records from every reader (issue #87).
  A record id that appears more than once in the notes tree is quarantined by
  `vlab metadata status` as `record-id-conflict`; the merge planner, proof
  bundles, cherry-pick coverage checks, and the resolution catalog now apply
  the same rule instead of proving coverage from a conflicted receipt. The
  planner reads the whole notes tree once through the object session, so the
  rule holds for a copy attached to an unreachable commit; the resolution
  catalog checks the records its retained refs name.

- Propose the portable-verification contract for issue #36 (ADR-0031,
  Proposed): a proof-bundle v2 that carries the raw commit objects of the
  source range, reachability and note-inclusion proofs for every positive
  coverage claim, and the anchors a remote verifier must obtain independently,
  with conclusions reported in named tiers and absence claims reported as
  claimed rather than proven. Disposable-repository evidence records that four
  of the five adversarial fixtures the issue names (omission, injection,
  commit substitution, Change-Id substitution) pass today's offline verifier
  while only duplication is caught. No runtime, schema, or persisted state
  changes.

- Propose the conflict policy for competing causal facts (issue #44,
  ADR-0030, Proposed): identity is the only conflict key, a conflicted fact
  contributes nothing on either side, conflicts park rather than block or
  overwrite, and a person resolves one with a declared local disposition.
  Disposable two-clone evidence records that competing resolutions and
  duplicate landings already coexist without a merge rule, and that the
  planner still counts an id-conflicted receipt the validator quarantines.

- Propose ADR-0029 for issue #43: a history-filtered repository may establish
  lineage with its pre-image only through a declared lineage bridge that names
  both lineage identities and carries the complete commit map, honored only
  where it has been explicitly accepted; the shared-root rule stays fail-closed
  and nothing inferred from content (trees, Change-Id trailers, object overlap,
  replacement refs) ever establishes lineage. Disposable-repository evidence
  shows a rewrite strands every fact inside its own repository, that a local
  `git replace` graft already satisfies the shared-root rule silently, and
  that import accepts a fork while proof verification reports it as a
  different repository. No behavior changes; the ADR awaits the owner's
  decision.

- Propose target-checkpoint forecast semantics (issue #26, ADR-0028, Proposed):
  a target overlay is one immutable checkpoint pinned by commit identity,
  selected only explicitly, carried through reconciliation and rebase as
  uncommitted context with its own predicted re-materialized tree, refused
  before mutation when the live target tree no longer matches it, restored by
  abort, and never committed or named by a receipt. No behavior changes until
  the owner accepts the contract; #28 stays blocked on that acceptance.

- Add repeatable real-repository Git/native read comparisons for issue #42,
  retaining whole-command timings, equality checks, and fallback evidence.
  Refresh the Gate B table to distinguish actual Windows pilot use from the
  outstanding user-value and POSIX evidence.

- Add the optional Rust/gitoxide resolution-catalog read increment (issue #83).
  Keep Git as the default, preserve complete-operation fallback, and expose
  actual native execution counts. Native qualification uses the unchanged Git
  floor and includes binding initialization and JavaScript validation.

- Accept the bounded first native read-engine increment for the resolution
  catalog (issue #18, ADR-0027), with the 110%-of-Git target, dependency review,
  equality checks, and stop conditions. Wider native phases remain gated.

- Define current release latency qualification as Windows-only on the identified
  `lab-windows-a` machine (issue #68). Preserve Windows/POSIX functional release
  qualification and the separate multi-host workload and budget evidence gates.

- Read bounded Git notes trees through the active object session (issue #73),
  removing the separate listing process while preserving Git's SHA-1/SHA-256
  fanout and ordering rules. Duplicate attachments, oversized traversals, and
  unavailable objects delegate the complete listing to Git.

- Correct fenced-code entity boundaries with parser v2, sparse manifest v4,
  semantic plan/merge v2, and spec benchmark v3 (issue #51, ADR-0026). Preserve
  verified real entity IDs during migration, block affected historical merge
  inputs, and refuse old semantic approvals before mutation while retaining
  abort recovery. Historical reads keep their original parser semantics.

- Complete the requirement-level merge evaluation (issue #32): retain the
  current section contract and document the byte-ownership, context, identity,
  and migration requirements for a future proposal. No new parser is selected.

- Add shared semantic-merge conformance fixtures and real-CLI checks for content
  decisions, order, exact bytes, identity, and metadata refusal (issue #31).
  Explicitly characterize the unresolved fenced-code defect from #51 without
  treating it as successful conformance or changing parser behavior.

- Clarify reconciliation and rebase receipt timing boundaries, including
  publication exclusions and continuation scope, without changing stored
  records or schema versions (issue #17).

- Document the structured-document adapter acceptance contract and the current
  Markdown behavior, including parser and rendering limitations (issue #33).

- Generate the architecture module and persisted-schema tables from the source
  inventory and schema registry, with drift checks on every CI run (issue #45).

- Install the engineering skills and repository configuration with `AGENTS.md`
  as canonical guidance. Extend `sync:agents` to generate Codex agent definitions
  from Claude sources and mark generated skill instructions, with drift and
  failure-safety coverage. Documentation link checks skip fenced examples.

- Retain the required object closure of published causal facts under one shared
  Git ref (issue #49, ADR-0025). Notes, retention, and new resolution refs publish
  atomically; source deletion and Git GC preserve valid receipts and independent
  conflict-stage blobs. Envelope export/import carries the complete closure
  without changing manifest v1. Add `metadata retain --dry-run|--apply` for
  inspectable, idempotent backfill of still-valid historical facts. Retention
  does not expire automatically or grant coverage to unreachable receipts.
- Initialize metadata envelope inspection repositories with the manifest's
  object format, allowing SHA-256 envelope imports.

- Diagnose Windows resolution retention path failures with the additive
  `path-length-exceeded` error code, the measured ref lock-path length, and
  recovery guidance (issue #67). Cover the 259/260-character boundary, linked
  worktrees, Git long-path support, existing locks, and reconciliation abort.

- Record the first identified-host benchmark baseline, `lab-windows-a`
  (issues #22, #52). Until now `hosts` was empty, so every latency comparison
  was skipped on every machine and release-gate item 10 could not pass
  anywhere; this host is now qualified, with 30 comparisons passing and none
  skipped. Recorded on a quiet machine at platform defaults, with hardware and
  environment provenance. Historical `legacyHosts` measurements are untouched
  and no tolerance changed.

  Four deterministic counts differ from the preserved `win32` entry, each
  explained: `publication` 41 to 42, the reconcile abort guard's one
  `git symbolic-ref` per reconciliation; `resolutionCatalog` 6 to 3 and
  `metadataStatus` 12 to 8, the object sessions above; and both worktree
  forecast modes one process lower, 63 to 62 and 24 to 23, because the
  fixture's conflicted steps no longer run the per-path resolution-catalog
  scan. No phase grew.

- Take the whole metadata inventory under one object session (issue #42). The
  inventory reads objects from four independent validators -- portable notes,
  tracked specifications, shared-local registries, and worktree-private state --
  and each batched read cost a Git process. `metadata status` and
  `metadata validate` now cost eight Git processes rather than twelve where
  object sessions are enabled, with byte-identical output. A repository with no
  metadata to read still starts no persistent process, because the session
  starts its worker on first use rather than on entry.

- Serve the retained resolution catalog from one object session instead of a
  process per batched read (issue #42). The scan made four separate batched
  object reads -- the ref peel, the note blobs, the referenced-object
  validation, and the retained-result inspection -- and each cost a process,
  which made `resolutionCatalog` the phase furthest from its plain-Git
  equivalent at three times the floor. It now costs three Git processes rather
  than six where object sessions are enabled, with identical records. The
  session opens after the ref scan, so a repository with no resolution refs
  still pays nothing, and it is re-entrant, so a reconciliation that already
  holds one reuses it.

- Measure a raw-Git floor for every repository-scale benchmark phase (issue
  #42): the plain-Git commands a reader would run for the same result, timed in
  the same process and the same way as the phase, so neither side includes Node
  start-up. Each floor publishes the commands it ran, because which commands
  count as equivalent is a judgement; `workspaceRegistry` reports none, since
  Git has no workspace registry. Floors run after every phase on the same
  fixture, so no phase measurement moves and committed baselines stay
  comparable. The check and the record path report the ratio against a stated
  110% target; it is reported, never enforced, and the comparator is unchanged.
  The floors are `rawProbe` reads, joining the doctor's process-cost probes as
  the second deliberate exemption from the read-side engine seam: measuring what
  one Git process costs is the question the seam cannot answer about itself.
  `vcs-lab.repository-scale-benchmark/v1` gains an optional nullable `floor`
  member, which is an additive change within the version.

- Require explicit machine identities for benchmark latency comparisons (issue
  #52), with hardware and environment provenance. Preserve old OS measurements
  as historical deterministic references; unknown hosts report skipped latency
  without borrowing another machine's limits. Recording requires a host label
  and preserves other entries. No measurements or tolerances were refreshed.

- Suppress repeated cherry-picks of ordinary Git commits (issue #50) using
  exact target ancestry and validated, reachable identity-preserving application
  records. Covered picks preserve HEAD, refs, index, worktree, and operation
  state. Forks, invalid or unreachable records, and patch similarity do not
  grant coverage; explicit `--repeat` and `--repeat --fork` remain available.

- Reduce private-repository Actions consumption (issue #58): code PRs run one
  Linux and one Windows suite, main runs Linux only, and known documentation
  changes run static checks. Retain the full platform/Node-floor matrix for
  explicit qualification, with conservative path selection and job timeouts.
  Replace benchmark tests' shared-runner latency assumptions with measured
  report consistency and deterministic budget-boundary coverage.
  Following the publication review and owner approval, make the repository
  public so standard hosted Actions execution is free; retain the reduced
  routine CI policy.

- Acquire the notes lock before creating an attributed commit (issue #24),
  holding it through provenance publication. Lock refusal preserves HEAD, staged
  and unstaged content, including `--all` and `VLAB_AGENT` declarations; commits
  without declared actors do not contend. A later note-write failure identifies
  the retained commit and points to repair guidance without rewriting history.

- Preserve unfinished reconciliation and rebase journals during workspace lifecycle
  changes (issue #48). Archive refuses even clean worktrees with either journal;
  applying prune with missing candidates refuses if any linked worktree has one,
  including unregistered worktrees. Both use `operation-in-progress` and preserve
  malformed or unsupported state. Move and repair retain journals and recovery;
  documented recovery uses status and continuation/abort before removal.

- Serialize every workspace registry writer across linked worktrees on
  `vcs-lab/workspaces.lock` (issue #47), covering the full read, Git mutation,
  and registry publication. Concurrent creates and lifecycle changes preserve
  each other's entries. Contenders wait five seconds before the additive
  `workspace-registry-locked` error; readers remain available. Abandoned locks
  require explicit recovery with all writers stopped, and a failed
  materialization preserves the registry and any partial Git work for inspection.

- Reject correctly rehashed proof bundles that omit, duplicate, inject, reorder,
  or misidentify source changes (issue #46). Repository verification independently
  checks source history, commit identities and subjects, summary counts, lineage
  fields, and physical/effective bases as well as coverage evidence. Offline
  verification rejects inconsistent counts and duplicate commits and explicitly
  states that source completeness, identities, and bases remain unchecked.
  Human and JSON reports identify failed checks; bundle v1 bytes are unchanged.

- Replace `docs/roadmap.md` with the
  [vcs-lab project board](https://github.com/users/jwh3times/projects/7), one
  issue per future increment, each carrying a `Status`, the `Gate` that must
  clear before it can start, and an `Area` (issue #25). The roadmap, the
  changelog, and the ADR amendments each narrated the same events, so every
  release had to be rewritten in three or four places and was not: the
  2026-09-02 audit found v0.11 and v0.12 work still marked "implemented,
  unreleased" or "planned". Dated progress now lives on the issue for the item
  it belongs to, and the changelog is the one dated narrative.
  - Nineteen issues (#26 through #44) carry what was Horizons 3, 4, and 5,
    each with the exit criteria, ordering constraint, and open question the
    roadmap stated for it. The eight already-open issues joined the board.
  - The roadmap's durable content moved into `docs/product.md` rather than
    onto the board: §15 gains the native-core phase sequence with its per-phase
    exit criteria and reversibility, the evidence rows that permit a next step,
    and the incomplete-requirement trace, now pointing at issues instead of
    horizons; §7 states the invariants every increment inherits; §17's open
    questions each cite the issue that will settle them. Section 15 is renamed
    "Investment themes and gates".
  - `docs/handoff.md` is deleted with it. Its three remaining items were
    already issues #14/#18, #22, and #19; the two procedures it alone carried —
    the synced-OneDrive probe recipe and what to expect from the `win32`
    baseline re-record — are now comments on #14 and #22.
  - `docs/adr/README.md` explains how to read the ADRs that locate their scope
    by horizon: their historical rationale is not rewritten, so Horizon 1.5
    reads as program phase 0a, Horizon 2 item 1 as phase 0b, and Horizon 5 as
    the phase sequence in §15.
  - `AGENTS.md` gains a "Work Tracking" section stating that GitHub is the only
    tracker, that dated progress belongs on an item's issue, and that no
    Markdown backlog, roadmap, continuation brief, or TODO file may sit beside
    it; it also names what stays in the tree, which is everything that has no
    "done". The `end-session` skill points at the board and at §15 rather than
    the roadmap, adds a check that no second tracker has reappeared in the
    tree, and tells the agent to write issue bodies to a file and pass
    `--body-file` instead of a heredoc, which mangles long Markdown.

- Propose
  [ADR-0024](docs/adr/0024-close-the-native-read-engine-program-at-phase-0b.md),
  the decision ADR-0015 left for the end of phase 0b: the native read-engine
  program stops there with a complete outcome. The committed Git-best-mode
  baseline misses the 1,000 ms interactive budget in no phase on either host,
  so ADR-0014 Gate A item 3 has no budget to name. The ADR records the
  overhead an engine would have removed (process launch, roughly 35 to 45 ms
  per Git process on Windows, about 2.5 times raw Git on the one command
  measured against it) and names the conditions that reopen it, the first
  being a measurement inside a synced OneDrive folder, which no run has made.
  The seam, the native suite mode, the schemas, and the baselines stay.
  - The roadmap, product requirements, architecture reference, README, and
    testing guide are reconciled with the changelog at the same time: work
    released in v0.11.0 and v0.12.0 was still marked "implemented,
    unreleased" or "planned", the schema and module tables lacked the
    identity-audit, proof-bundle, proof-verification, provenance, and error
    families and their modules, six commands and nine flags were undocumented
    in the README, four environment variables were documented nowhere, the
    Change-ID scope question was still open after the identity protocol
    answered it, and issue #17 was mentioned in no document.

- Serialize every writer of the causal notes ref on one lock file,
  `<common-git-dir>/vcs-lab/notes.lock`. `appendNote` read a commit's note
  container, appended, and wrote the whole blob back with `git notes add -f`,
  and `git notes add` itself builds its tree from the ref as it stood when
  the command started and updates the ref unconditionally, so two publishers
  running at once in two worktrees of one repository could each lose the
  other's record. The lock is created exclusively the way Git creates its own
  `.lock` files and costs no Git process. A lock whose holder is on this host
  and no longer running, or a minute-old lock whose holder is on another
  host, is abandoned; a lock a running process holds is waited for five
  seconds and then refused with the new code `notes-locked`, additive within
  `vcs-lab.error/v1`. The metadata import holds the same lock around its
  notes transaction. `test/failure-boundary.test.js` proves the window is
  closed with a new test-only switch, `VLAB_TEST_GATE`, which parks one
  process at a named point (`notes:after-read`) until the test releases it;
  with the lock removed the same test shows the lost record.

- Resolve a `ch_*` argument to one commit deterministically. When several
  commits carry a `Change-Id`, as after a pick or a `cherry-pick --repeat`,
  `vlab cherry-pick <change-id>` named whichever bearer `git log --all`
  listed first, so the `originCommit` its record carried, and the provenance
  carried from it, could differ between runs. The argument now names the
  change's origin, the bearer no identity-preserving application record names
  as its applied commit, and otherwise the earliest bearer by committer date,
  equal dates by commit id; the rule is stated in the identity protocol (§5)
  and pinned by tests. The read operation `findCommitByChangeId` is replaced
  by `findCommitsByChangeId`, which returns every bearer in that order; the
  catalog still has 39 operations.

- Share the suites' isolated Git environment through
  `test-support/git-environment.js` instead of a block pasted into nine
  files. It lives outside `test/` because `node --test` runs every
  JavaScript file under a directory named `test` as a test file, in Node 20
  by the directory's name and in Node 22 and later by its glob.

- Fix `vlab verify-proof` failing with a runtime `TypeError` instead of a
  refusal on a bundle whose members have the wrong shape (an
  `evidence.receipts` object rather than an array, a float in the evidence,
  a document that is an array), and reading the file with no size bound. The
  bundle's shape, including the members the published schema requires, is
  checked before any member is dereferenced and refused as
  `malformed-input`, and its size is checked against a new published bound,
  `proofBundleBytes` (16 MiB), before the file is read.
  `test/hostile-input.test.js` covers each case.

- Fix `vlab doctor` writing configuration. It initialized the lab as a side
  effect, which set `notes.displayRef` and `notes.rewriteRef` in
  `.git/config` and created `.git/vcs-lab/`. A diagnostic now reads the
  repository context and changes nothing.

- Classify three refusals under their own codes (ADR-0021):
  - a landing (`merge`, `compact-merge`, `hard-squash`) whose merge
    conflicts reports `conflict-blocked`; it threw a bare `Error`, so the
    `--json` envelope carried `code: null`;
  - the four "already exists" refusals of `workspace create`, `move`, and
    `restore` report `already-exists` instead of `not-found`;
  - a specification manifest that no longer matches its Markdown reports the
    new code `stale-manifest` instead of `stale-forecast`.

  Adding `stale-manifest` is additive within `vcs-lab.error/v1`; a caller
  that branched on the old codes for the other two refusals now sees the
  right ones.

- Read the pending cherry-pick through the engine seam. `cherryPickHead` read
  `CHERRY_PICK_HEAD` from the Git directory directly, so a native engine
  would never have been asked the question, and the reftable backend does not
  keep that ref as a file at all. It is now the cataloged read operation
  `pseudoRefTarget` (the thirty-ninth), answered by a fresh `rev-parse`
  because the sequencer creates and removes the ref within one invocation,
  and guarded against a branch that carries the pseudo-ref's name, which
  `rev-parse` would otherwise resolve when nothing is pending.
  `reconcile` and `rebase` `--continue`, `--abort`, and `--status`
  each spend one more Git process; a clean forecast's count is unchanged,
  because its cleanup no longer asks at all and simply attempts the abort
  when a run ended blocked or threw.

- Scan the resolution catalog once per conflict capture rather than once per
  conflicted path, and inspect retained results instead of reading their
  contents, since only their existence, type, and identity are checked.

- Fix the two-argument form of `recordsReachableFrom`, whose parameter
  shadowed the imported `reachableCommits` so the documented form threw.

- Show `--json` in the help text only where a handler honours it: removed
  from `workspace list`, `spec show`, and `spec benchmark`, which print
  JSON whatever the flags, and added to `workspace create`.

- Close the test-suite gaps the v0.13.1 evaluation listed.
  - Every suite file spawns Git and the CLI with `GIT_CONFIG_NOSYSTEM=1` and
    `GIT_CONFIG_GLOBAL` pointing at an empty file, so a host's global
    `commit.gpgsign`, `core.hooksPath`, or `core.autocrlf` cannot break a
    fixture; the isolation was checked against a hostile global config that
    does break an unisolated commit.
  - The CLI version test derives its expectation from `src/version.js`, and
    a hygiene test asserts that file agrees with `package.json`.
  - The forced-session suite mode is self-checking: one test asserts the
    object session was used under `VLAB_GIT_SESSION=1` and not used under
    `VLAB_GIT_SESSION=0`.
  - Behavior tests reach `vlab merge` mode selection, `cherry-pick
    --repeat`, `resolve reject`, `workspace create --owner` and `--focus`,
    `spec index --force`, a `vlab doctor` run that must leave `.git/config`
    byte-identical, the two-argument form of `recordsReachableFrom`, and
    the three refusal codes above.
  - `scripts/check-doc-links.mjs` resolves `#anchor` targets against the
    target file's headings using GitHub's slug rules.
  - `test/schema-catalog.test.js` registers its fixture cleanup at module
    scope, as `test/conformance.test.js` already explained it must.

## [0.13.2] - 2026-09-02

- Record one more Git process in the benchmark's `publication` phase for the
  `linux` baseline entry (56 to 57). The reconcile abort guard above reads
  `HEAD`'s symbolic ref once when an operation starts, so the journal can
  name its branch; the object session cannot answer that read, so it is one
  process per reconciliation on either transport. The regression check
  caught it during the release gate, as ADR-0017 intends, and the count is
  re-recorded deliberately rather than avoided: a branch record is what the
  guard rests on. Only the one deterministic value changed, so the `linux`
  latency figures still describe the host that recorded them. The `win32`
  entry will report the same +1 until it is re-recorded on that host.

- Fix path checks failing when a Windows process starts inside an 8.3 alias
  of its directory. The first CI run on a GitHub Windows runner, whose
  temporary directory is `C:\Users\RUNNER~1\...`, failed 26 tests in every
  mode: `process.cwd()` kept the alias while Git reported the long form, so
  `vlab spec index` refused a specification inside the repository as
  `path-outside-repository` and workspace paths compared unequal. The
  maintainer's host has no 8.3 component in its temporary path, which is why
  the hand-run gate never saw it.
  - The CLI canonicalizes its working directory once at entry with
    `fs.realpathSync.native`, so the rest of the process shares Git's view of
    the directory. On POSIX the working directory is already physical and
    nothing changes.
  - The temporary repositories, worktrees, and corpora vlab creates itself —
    forecast worktrees, spec and scale benchmarks, envelope inspection, the
    workspace index scratch — come from one `temporaryDirectory` helper that
    returns the canonical path, since the entry-point fix cannot reach a
    directory created after entry. Eight tests stayed red on the runner until
    it did.
  - The test fixtures canonicalize their temporary directories the same way,
    so expectations built from the fixture path agree with what the CLI
    reports.

- Add a GitHub Actions workflow (`.github/workflows/ci.yml`) and a sixth
  suite mode, `VLAB_GIT_SESSION=0`. The release gate had run by hand on one
  host, and "ordinary mode" on that host is not ordinary mode on the other
  platform: the Git object session is the default on Windows and off
  elsewhere, so a Windows gate never exercised the one-process fallback that
  every POSIX user runs by default, which is how v0.13.0 shipped with two
  tests red there.
  - The workflow runs the static checks and one job per suite mode per
    platform (Ubuntu and Windows on Node 24, plus the Node 20 floor in both
    session modes), fails a suite job unless exactly one test self-skipped —
    so a runner whose Git cannot run the merge-tree engine is reported rather
    than silently green — and fails the Linux jobs if a session worker or
    `cat-file` process survives the suite (release-gate item 7).
  - The benchmark is deliberately not in it: its baseline is per-host and the
    latency rule compares against the maintainer's machines.
  - `docs/testing.md`, `AGENTS.md`, the README, and the end-session skill list
    the new mode; release-gate item 3 now names both session settings and both
    platforms, and says a green run on the release commit satisfies it.

- Fix `vlab reconcile --abort` and `--continue` acting on whichever branch is
  checked out. Abort restores the target's original tip with a hard reset of
  whatever HEAD points at, and the reconciliation journal never recorded which
  branch that was. Pause on a conflict on `main`, `git checkout -f other`, run
  the abort, and `other` was reset to `main`'s old tip with its own commits
  left only in the reflog. The rebase path has guarded against this from the
  start; the reconciliation path did not.
  - `vcs-lab.reconciliation-operation/v4` gains an optional `targetBranchRef`
    (the symbolic ref of HEAD at start, null when detached), an additive
    change inside the version under `docs/schemas/compatibility.md` §1.
    Continue and abort refuse a worktree on any other branch with
    `out-of-band-change`, and `reconcile --status` gains a `recovery` block
    naming the expected and actual branch, as the rebase status already did.
  - A journal written before the member existed cannot answer the question, so
    it is trusted only while Git's own sequencer still holds the pick the
    journal is paused on. A forced checkout removes `CHERRY_PICK_HEAD`, so that
    is exactly the shape that is refused, with the tip to restore by hand
    named in the details. An in-flight operation across the upgrade is
    therefore still abortable from its own branch.
  - Abort now also verifies that the restored head is `targetBefore` before
    clearing the journal, as the rebase abort does.

- Fix the error code for a missing revision depending on the Git transport.
  The object session path classified `vlab merge-plan no-such-ref` as
  `revision-not-resolved`; the one-process fallback let `git rev-parse` fail
  and reported `git-command-failed`. The session is the default on Windows
  only, so the same command published different codes on the two platforms,
  against the ADR-0021 contract, and `test/error-envelope.test.js` and the
  `unresolved-revision` conformance fixture failed in every session-off mode
  on POSIX from v0.13.0 on. The release gate ran where the session is on and
  could not see it.
  - `resolveRevision`, `resolveObjectIds`, `treeId`, `commitMessage`, and
    `readGitBlob` now classify the process path the way the session path does,
    carrying Git's stderr in `details`. A new test runs the failure on both
    transports and requires the same code and message.

- Accept
  [ADR-0023](docs/adr/0023-locate-the-model-substrate-mismatch-in-facts-not-content.md)
  (issue #16). The causal fact substrate is the only part a native store is
  justified in replacing; Git's content substrate stays. ADR-0001 is refined
  rather than superseded and gains an amendment saying so.
  - The finding the decision rests on: going concept by concept through the PRD
    identity model against the implementation, every distortion a native store
    would remove is on the **fact** side — a causal edge with no representation,
    facts whose identity is their attachment point, validity inherited from an
    unrelated object's reachability — and **none** on the content side. Git's
    content model additionally carries the correctness oracle every semantics
    claim rests on.
  - Performance is explicitly not the argument. It measures process creation,
    which an in-process engine addresses and a native format does not.
  - The acceptance amendment records one correction. This ADR named sub-commit
    provenance as the trigger for revisiting the content half, and proposed
    dogfooding commit-level provenance to find out. **That cannot produce the
    evidence here**: this repository has 71 commits, 67 single-parent, zero
    squash landings and zero `Change-Id` trailers, so provenance is only ever
    declared and never carried — and the carry is the part Git cannot do. The
    prerequisite is a branch-and-land workflow, not a configuration change.

## [0.13.1] - 2026-09-02

- Make every text file LF in the working tree as well as in the index.
  `.gitattributes` set `text=auto`, which normalises what Git stores but leaves
  the checkout to the platform, and then pinned `eol=lf` for three extensions.
  Everything else was missed: `scripts/*.mjs` were CRLF on Windows while
  `src/*.js` were LF, `LICENSE` and `.gitattributes` itself were CRLF, and
  `.gitignore` had drifted to mixed endings.
  - The rule is now `* text=auto eol=lf`, and the per-extension lines are gone.
    They were the defect: an enumeration silently stops covering the file type
    nobody added to it, which is how `.mjs` — every script in this repository —
    ended up on the other convention from every source file.
  - No committed content changes. All 139 tracked files were already LF in the
    index, so this alters what a checkout produces, not what Git stores;
    `git add --renormalize .` stages nothing but `.gitattributes`.
  - Not cosmetic: a patch script written for one convention corrupts a file
    written in the other, which cost real time while editing the benchmark
    script during this release.

- Add `npm run demo:clean`, which removes the demonstration fixtures the
  `demo:*` scripts leave in the OS temporary directory. Each demo ends by
  printing `Inspect it with: cd <path>` and nothing ever removed them, so they
  accumulated one per demo per run — three release-gate runs leave eighteen.
  - Listing is the default and `--apply` removes, matching `vlab workspace
    prune` and `vlab metadata import`: a command that deletes directories
    should say what it would delete first. `--all` widens the sweep to any
    `vcs-lab-` fixture, which picks up what an interrupted test or benchmark
    run left behind.
  - The prefixes are **derived from the demo scripts** rather than listed,
    because a hardcoded list stops covering a demo the day someone adds one and
    fails invisibly — fixtures simply keep accumulating.
    `test/repository-hygiene.test.js` asserts the derivation still finds every
    demo, and is mutation-verified against both drift shapes: a prefix outside
    the `vcs-lab-` namespace, and one built from a variable the scan cannot
    read.

## [0.13.0] - 2026-09-01

- Add a checkout-hygiene check to the suite and the release gate:
  `test/repository-hygiene.test.js` fails when any file contains a NUL byte, or
  when Git would not treat a file as text.
  - A NUL byte was shipped inside a JavaScript string literal. It is valid
    JavaScript and harmless at run time, so `node --check`, the whole suite in
    all five modes, the demos, the benchmark, and the release gate all passed.
    What it destroys is **review**: Git classifies the file as binary, so it has
    no diff, no blame, and no `git grep` from the moment it lands.
  - The scan covers untracked files as well as tracked ones, so a new file is
    checked before its first commit rather than one commit afterwards. That is
    not hypothetical — the first version of this test embedded a literal NUL in
    the regex meant to render one, and did not catch itself because it was not
    yet tracked. It builds the byte with `String.fromCharCode(0)` now.
  - A second check asks Git directly, via `git grep -I`, which catches
    something the byte scan cannot: a `binary` attribute in `.gitattributes`
    hides a file from review with no NUL in it at all.

- Measure the publication loop in the benchmark (issue #15; ADR-0017 profile
  `reduced-local-v3`). Every existing phase measured a read, and the forecast
  phases simulate without publishing, so nothing covered the one stretch whose
  work scales with the number of changes — each application publishes its own
  record, its resolutions, and the provenance carried onto it.
  - **The gap was found the expensive way.** A per-application `git notes list`
    was added there with authorship provenance and passed the entire suite, all
    five suite modes, and this very check; a six-change reconciliation went from
    15 Git processes to 21. It was caught by reading a `VLAB_TRACE=1` trace by
    hand, which is not a control.
  - The new `publication` block records the processes a whole `vlab reconcile`
    invocation starts over a fixed six-change queue, and the records it
    publishes. Both are held to the process rule, since the fixture is
    deterministic; `records` is a semantic guard rather than a performance one.
  - Counted from the trace, not the receipt, because **the receipt cannot see
    its own publication cost**: `timings.git` covers the application phase only,
    since the receipt is built before publication runs. Worth knowing on its own
    — a caller reading those metrics is not being told the whole story.
  - Provenance is declared on the fixture so the carry path actually runs. With
    none in the repository that path returns before its loop, which is exactly
    how the original regression hid.
  - Verified by mutation: restoring the per-application read takes the phase
    from 41 processes to 47 and the check reports a regression, while `records`
    stays at 19 — a cost change, not a behavioural one.
  - **The first phase whose process count differs between hosts**: 41 on
    Windows, 56 on Linux, with identical records. The publication phase runs
    each host's *default* transport, and under FR-PERF-08 Windows defaults to
    the batched object session while POSIX does not. Forcing the session on
    Linux gives exactly 41 — measured, not assumed. Measuring the default is
    deliberate: the figure worth defending is what the command costs a user on
    that host.
  - Per ADR-0017 the profile change forces a re-record on every host; both
    `win32` and `linux` are recorded.

- Give failures a versioned, machine-readable envelope
  ([ADR-0021](docs/adr/0021-give-failures-a-versioned-machine-readable-envelope.md),
  issue #12), completing the failure half of FR-GIT-06. `--json` previously had
  no effect on the failure path: JSON on success, prose on failure, and an exit
  code that is 1 for nearly everything.
  - **Behaviour change for `--json` callers.** A failing command now prints
    `vcs-lab.error/v1` on **stdout** — `{schema, code, message, details,
    exitCode}` — and leaves stderr empty. Without `--json` the stderr prose is
    byte-for-byte what it was. **No exit code changes**, in either mode: the
    classification lives in `code`, never in the exit status, so a caller that
    only checks success or failure is unaffected. A caller that parsed stderr
    prose under `--json` must read stdout instead.
  - 41 codes across 232 raise sites, published as a closed vocabulary in
    `docs/schemas/errors.md`, with `docs/schemas/error.v1.schema.json` for the
    envelope. Adding a code is additive inside `v1`; removing one, or changing
    what it means, is a version bump — the rule ADR-0020 fixed for record
    families.
  - The ADR-0020 refusals are the point: an unreadable schema version, a
    wrong-family record, and an exceeded bound each imply a different response,
    and a caller could previously only tell them apart by matching English.
    They now report `unknown-schema-version`, `wrong-record-family`, and
    `resource-bound-exceeded`.
  - Two suite checks are **static**, scanning the source rather than running
    it: a raise site with no code, or with a code outside the vocabulary, fails
    the suite, as does a published code that nothing raises. Exercising the CLI
    could never establish that about the sites no test reaches.
  - The namespace is flat, and the enumeration is what settled it: codes
    cluster by cause, and one cause spans several record families.
  - Found while implementing: a reference that does not exist was classified as
    a malformed Git response, whose published advice is to report a Git bug.
    The raise site is shared between "an expression did not resolve" and "Git
    returned an unparsable line"; only the second deserves that code.

## [0.12.0] - 2026-09-01

- Record authorship provenance as a causal fact and carry it across the
  rewrites that destroy ordinary Git attribution (FR-ID-08, FR-TRUST-04;
  [ADR-0023](docs/adr/0023-locate-the-model-substrate-mismatch-in-facts-not-content.md)).
  `vlab commit` gains repeatable `--authored-by`, `--generated-by`, and
  `--reviewed-by` flags, and reads `VLAB_AGENT` so an agent harness declares
  once instead of per commit. `vlab provenance [<rev>] [--all]` reads the
  records back. The new family is `vcs-lab.provenance/v1`, published in
  `docs/schemas/` with a `provenanceActors` bound of 64.
  - **The point is what survives a squash.** After a hard squash `git blame`
    attributes every absorbed line to the landing commit and the landing
    author is whoever ran the landing, so the original attribution is gone.
    The landing receipt already names the absorbed commits, so their declared
    provenance is carried onto the landing as the union of their actors,
    marked `carried` and naming its sources. Cherry-pick, reconciliation, and
    causal rebase carry it the same way.
  - The carry is **exact rather than heuristic**: every application and landing
    path already records which origin commits produced which result, so the
    claim follows a recorded correspondence instead of a recomputed diff. The
    machinery that makes coverage provable is what makes attribution portable.
  - **Declared, never inferred.** Nothing examines content to decide who
    produced it, and no existing trailer is read as a role — mapping
    `Co-Authored-By` onto the vocabulary would be the most tempting available
    inference and is still a guess, since a co-author is not necessarily a
    machine. A commit with no declaration reports nothing rather than falling
    back to the Git author, because "who committed this" and "who produced
    this" are different claims. The record is an unauthenticated claim by
    whoever ran the command; signing it is FR-TRUST-02 and does not exist.
  - Carrying is bounded by the invocation, not by the queue (ADR-0013): one
    read of the notes ref serves a whole publication loop rather than one per
    application. A six-change reconciliation costs four notes processes per
    application, not five, and a repository that has never declared provenance
    pays one bounded read for the operation. `test/provenance.test.js` measures
    the growth rather than an absolute count and fails if the read goes back
    inside the loop.
  - Silence stays silence: nothing declared writes no record, because an empty
    one would turn "nobody said" into a claim. The role vocabulary is closed
    (`authored`, `generated`, `reviewed`) so a consumer never has to guess what
    a role meant, and the role carries the human/machine distinction rather
    than a `kind` field inferred from an actor's name.

- Pin the object session's response-buffer bound with a regression test, adding
  a test-only `VLAB_TEST_SESSION_BUFFER_BYTES` override to `src/git.js`.
  Overflowing the real 64 MiB content buffer needs a blob of roughly 48 MiB,
  far too large to build on every suite run, and the behaviour worth pinning is
  the fallback rather than the threshold. The override is inert unless it parses
  as a positive integer, which the suite asserts, since it shrinks a safety
  bound.
  - What is now guaranteed: an oversized response is replaced by a
    `response-too-large` envelope, the session is disabled, the read falls
    through to an ordinary Git process, and **the answer is byte-identical
    across the session, the fallback, and no session at all**. A fallback that
    returned different data would be worse than one that failed, because the
    plan would be wrong rather than absent.
  - The fallback disables the session for the rest of the invocation, so there
    is exactly one fallback per command rather than one per request. That was
    already true; it is now asserted rather than assumed.

- Re-record the `linux` benchmark baseline under the `reduced-local-v2`
  profile, restoring both hosts to `benchmarks/baseline.json`. The entry was
  dropped when the profile changed, per ADR-0017. Recorded in an Ubuntu 24.04
  container on Git 2.55.0 and Node v22.23.2, matching the toolchain of the
  previous Linux entry.
  - **Every process and query count matches the Windows entry exactly**, and
    the materialization figures are identical, so the platform-independent
    part of the contract holds across hosts while the wall-clock figures
    differ by 5-15x. That gap is the clearest confirmation yet that these
    commands are dominated by process-launch and filesystem cost rather than
    by anything algorithmic: identical work, identical process counts, an
    order of magnitude apart.
  - Every Linux phase is far under the profile's 1000 ms interactive budget,
    the slowest being the ordinary worktree forecast at 183 ms, so ADR-0014
    Gate A item 3 is unmet on Linux by a wider margin than on Windows.

- Complete the failure and hostile-input boundaries of roadmap Horizon 2
  item 3 with three new suites and a deterministic fault-injection hook.
  - `test/hostile-input.test.js` drives malformed notes, tampered metadata
    envelopes, unreadable tracked manifests, traversing identifiers, and
    newline-bearing object expressions through the real CLI, holding each to
    one property: a non-zero exit, a `vlab:` domain diagnostic rather than a
    leaked JavaScript runtime error, and **no ref moved**. The runtime-error
    check earns its place because the error boundary prints every failure as
    `vlab: <message>`, so an exit code alone cannot distinguish a considered
    refusal from a crash.
  - `src/faults.js` adds `VLAB_TEST_FAULT`, which turns named points on the
    mutating paths of reconciliation and causal rebase into a hard
    `process.exit`, across three stretches: publication, the journal advance,
    and abort cleanup. It is inert
    unless the variable names a point exactly, and it exits rather than throws
    on purpose: throwing would run the cleanup a real interruption never gets
    to run, and the whole question is what the repository looks like when
    cleanup did not happen.
  - `test/failure-boundary.test.js` interrupts publication at each point and
    pins what survives. The journal is always recoverable, **no record is ever
    duplicated**, and `--continue` refuses rather than replaying publication
    over records that already exist.
  - It also pins the case worth knowing about: interrupting after the receipts
    are published and then aborting restores the starting commit but leaves
    those receipts on the notes ref, attached to commits the abort made
    unreachable. They carry no weight — the plan reports the change as new and
    a proof bundle admits zero receipts as evidence — because the reachability
    rule admits only receipts reachable from the target. Inert records are
    left behind rather than collected, which is now documented rather than
    discovered.
  - Causal rebase gets the same treatment, with more at stake: the branch ref
    has already moved by the time publication starts. An abort restores it, and
    the records published before the interruption are left inert on the notes
    ref exactly as a reconciliation's are.
  - **The journal never claims more progress than Git made.** The pick is
    committed before the journal records it, so an interruption between them
    leaves a journal that under-reports. That asymmetry is the safe direction
    and is now pinned as such: a journal that over-reported would resume past a
    commit that does not exist, while one that under-reports only causes an
    abort to roll back work nobody recorded. The write is atomic, so no torn
    journal or temporary-file debris survives either.
  - **Abort is idempotent.** It restores the history before it clears the
    journal, so an abort interrupted between the two is completed by running it
    again, rather than leaving an operation that can neither be continued nor
    abandoned.
  - Out-of-band Git during a paused operation is covered for `cherry-pick
    --continue`, `--skip`, and `--abort`, on both reconciliation and rebase.
    The dangerous shape is not the abort but an out-of-band *advance*: Git
    commits the resolution itself, so the work looks finished. vlab refuses to
    certify a commit it never saw resolved, publishes nothing, and stays
    recoverable through its own abort.
  - `test/object-format.test.js` runs the workflows in a SHA-256 repository,
    where every object id is 64 characters instead of 40, so any comparison
    that assumed a fixed width fails. It skips itself if the host Git cannot
    create one.

- Fix proof-bundle verification reporting a bundle from an unrelated repository
  as a stale one. The bundle stated a repository lineage and
  `verifyAgainstRepository` never read it, so an unrelated bundle — intact, and
  internally consistent, so no other check could catch it — came back as
  `target-moved`: advice to fetch and retry, for a bundle that will never be
  about this repository. Lineage is now compared first, and a mismatch reports
  `different-repository` along with the claimed and actual lineage and object
  format. This is a diagnostic fix rather than a soundness one — verification
  never confirmed anything it should not have — but a verifier that acts on the
  wrong reason reaches the wrong conclusion about why it could not confirm the
  evidence.

- Freeze the logical identity protocol `vcs-lab.logical-id/v1` (FR-ID-07,
  roadmap Horizon 2 item 2) in `docs/identity/`, with `ID_NAMESPACES`,
  `ID_ENTROPY_BITS`, and `parseLogicalId` in `src/ids.js` as the executable
  authority. The specification covers the identifier form
  (`<namespace>_<9-character base36 clock><12 hex digits>`), the closed
  namespace set, the 48 bits of entropy, and the cross-repository import rule.
  - **Entropy is specified together with what it does not buy.** The clock
    partitions the random space rather than ordering identifiers, and must
    never be read as a timestamp for a decision. Accidental collision needs
    roughly 2^24 identifiers minted inside one millisecond; deliberate
    collision is trivial at any entropy, because a `Change-Id` is a line of
    text anyone with repository access can write. Identifiers coordinate work;
    they do not authenticate it, and `vlab audit identity` is the defence.
  - **Cross-repository import behaviour is now stated rather than implied.**
    Identifiers are globally scoped and are never rewritten on import. A
    record whose identifier already exists locally with an equal digest is a
    no-op, and one with a differing digest is a conflict that refuses the
    whole import rather than merging or picking a winner — the one situation
    no automatic rule can resolve without destroying a claim.
  - `parseLogicalId` reports the `git:<oid>` fallback of FR-ID-05 as a commit
    fallback identity rather than as malformed, keeping the minted and derived
    identity forms distinguishable.

- Add `vlab audit identity`, a repository-wide logical identity audit
  (FR-ID-06, roadmap Horizon 2 item 2), emitting
  `vcs-lab.identity-audit/v1` and exiting non-zero when it finds anything. It
  scans every commit reachable from any ref and every causal record, rather
  than one plan's reachable set: a collision a given plan cannot see is still
  a collision.
  - **Distinguishing a collision from preserved identity is the substance.**
    Commits legitimately share a `Change-Id` when a cherry-pick or rebase
    preserved it (FR-ID-02), so the audit unions commits over
    *identity-preserving* application edges only — a `contextual-fork`
    deliberately changes the identity and therefore does not link its
    endpoints. Commits sharing an ID across unlinked groups are reported, and
    the finding names the groups so the stray one is visible.
  - Also reported: a commit message carrying several different `Change-Id`
    trailers, where planning silently reads only the first; an applied commit
    claimed by application records naming different origins; a fork that kept
    its origin identity (FR-ID-03); and a non-fork application that changed
    it (FR-ID-02).

- Add portable coverage proof bundles and an independent verifier
  (FR-PLAN-08, roadmap Horizon 2 item 2). `vlab proof-bundle <source>` emits
  `vcs-lab.proof-bundle/v1`: the merge plan together with the evidence its
  classification rests on — the target's commits and change IDs, the reachable
  accepted receipts with what each absorbs, and the advisory patch-equivalent
  set — hashed under the canonical JSON profile frozen in v0.11.0. A covered
  change is now traceable to the receipt that covered it, which the plan's
  bare `proof` string could never express.
  - `vlab verify-proof <file>` re-derives every change with its own copy of
    the proof lattice and compares the result with what the bundle claims,
    then checks that evidence against the repository unless `--offline` is
    passed. It exits non-zero when the bundle does not verify.
  - The three checks establish different things and are reported separately.
    Integrity catches editing. Classification catches a doctored `status` or
    `proof` **even when the bundle hash has been restated**, because the
    verdict must follow from the stated evidence. Only the repository
    comparison catches fabricated evidence — a bundle can state receipts that
    never existed — so offline verification says exactly that rather than
    implying more than it proved.
  - The verifier deliberately does not import the planner's classification
    branch. A verifier sharing the planner's code would prove only that the
    code is self-consistent.

- Rename the `signed-shaped-landing-receipt` coverage proof to
  `receipt-commit` (roadmap Horizon 2 item 2; FR-PLAN-05). The old label
  printed the word *signed* in every plan for a record that nothing
  cryptographically signs, which is exactly the confusion the architecture's
  trust-limitation section warns against. The new name says what the evidence
  is — a reachable landing or reconciliation receipt lists the exact commit —
  and pairs with the existing `receipt-change-id`, where a receipt absorbed
  the logical ID instead.
  - This is an additive change inside each version, not a bump. Nothing in
    the tool branches on a proof value; it is carried and displayed. Plans and
    receipts written by earlier builds keep `signed-shaped-landing-receipt`,
    readers pass it through unchanged, and no record changes meaning. The
    compatibility contract gains a section recording retired values and the
    rule that retiring a value a reader *does* branch on would need a version
    bump.

- Measure workspace materialization in the benchmark, completing roadmap
  Horizon 1.5 item 3 and with it ADR-0015 program phase 0a (issue #10;
  ADR-0017 amended). The scale fixture committed the empty tree at every
  history commit, so a materialized workspace held no files and workspace
  creation could not be timed at all. The `reduced-local-v2` profile gives it
  a real working tree of ten areas of sixty 1 KiB files, adds
  `workspaceCreate` and `workspaceCreateCone` phases, and records
  `materialization` files and bytes for a full and a coned workspace. Those
  counts are compared under the process rule rather than the latency rule:
  the fixture is deterministic, so growth in what a workspace writes is a real
  change, not host noise. `vlab metadata benchmark` gains `--areas` and
  `--files-per-area`.
  - Per ADR-0017 a profile change forces every host to re-record. The `win32`
    entry is re-recorded under `vcs-lab.benchmark-baseline/v2`; the `linux`
    entry is dropped and the check reports it as skipped until it is
    re-recorded there.
  - `npm run benchmark:record` previously refused to run against a baseline
    written under an older schema, leaving a schema bump with no supported
    migration path. It now starts a fresh baseline and names the host entries
    it drops, as it already did for a profile change; a check still refuses on
    a schema mismatch.

- Add opt-in sparse-checkout cones to workspaces (issue #10, roadmap Horizon
  1.5 item 3): `vlab workspace create <name> --cone <dir,dir>` materializes
  only the named directory prefixes. Measured on the Windows host with 3000
  files across 20 directories, this took `vlab workspace create` from 1804 ms
  to 467 ms and from 3000 files to 150 — the full checkout was the first phase
  in this program measured over the benchmark profile's 1000 ms interactive
  budget, and the cone brings it back under.
  - The cone narrows the working tree and nothing else. Workspace ID,
    compatibility branch, pinned base, checkpoints, and lifecycle are
    unchanged, Git still holds the whole tree, and a checkpoint of a coned
    workspace still captures the full tree. Restore reapplies the cone so an
    archive/restore cycle does not silently write every file back, and
    `git sparse-checkout disable` reverses it in place.
  - Recorded as a new optional `cone` member on `vcs-lab.workspace/v1`.
    Adding an optional member inside a version is permitted by the
    compatibility contract; the free-text `focus` label is unchanged, since
    redefining it to carry paths would have forced a schema version bump.
- Spend two fewer Git processes on `vlab workspace create`. Resolving the base
  revision and checking the compatibility branch for a collision were a
  `rev-parse` process and a `show-ref` process; they are now one batched
  object inspection, which also rides the object session when one is open. The
  separate `git sparse-checkout init` is dropped because `set --cone`
  establishes cone mode itself. Seven Git processes become five, and a coned
  `workspace create` fell from 457 ms to 379 ms on the Windows host.

## [0.11.0] - 2026-08-31

- Close the merge-tree engine's nested `.gitattributes` equivalence gap
  (issue #9; ADR-0016). The engine falls back to the worktree oracle when a
  queued change other than the last touches `.gitattributes`, because the
  remaining steps would otherwise merge under attributes it cannot see: it
  fixes `GIT_ATTR_SOURCE` to the original target tree, while the worktree
  simulator checks out the accumulated tree and reads what earlier steps
  introduced. Only the root file was detected, so a queue whose earlier step
  added `docs/.gitattributes` predicted a different tree in the two engines;
  FR-REC-06 caught it at application time, but the forecast was wrong.
  Detection now covers any `.gitattributes`, at the root or nested, and the
  `attributes-changed` fallback names the triggering `path`.
  - The paths come from `changedPaths`, a new member of each plan change in
    `vcs-lab.merge-plan/v1` and `vcs-lab.rebase-plan/v1`, read by the same
    single `git log` process that already builds the queue: `--name-only`
    plus a leading `%x00` in the format, which gives the `-z` name list the
    record boundary it otherwise lacks. No extra Git process, so every
    committed benchmark process count is unchanged. Adding an optional member
    inside a version is permitted by the compatibility contract.

- Pin human/JSON output parity with conformance fixtures (issue #11 item 5;
  ADR-0015 phase 0b), completing the phase 0b contract freeze. The new
  `docs/conformance/` names, per command, the JSON members its human rendering
  must present and the members it deliberately does not, and
  `test/conformance.test.js` runs every fixture against the real CLI in a
  disposable repository, failing in both directions: a required member that
  stops appearing in the text, and a member declared JSON-only that starts
  appearing.
  - **The commands that never had a human rendering are now named.** A command
    renders text only when its handler builds it with a formatter, so
    `commit`, the three landing commands, `cherry-pick`, both `--abort`s,
    every `workspace` subcommand except `workspace forecast`, `spec show`,
    `spec benchmark`, and `doctor` print JSON whatever the flags — `--json` is a no-op for them. The schema
    catalog previously implied the landing commands printed text without
    `--json`; that is corrected, and the whole set is enumerated in the
    conformance contract rather than left to be discovered.
  - **Four renderers no longer assert state they did not read.** The rebase
    forecast printed `scope        committed heads only` unconditionally while
    `scope` is a real member, and claimed the caller worktree was unchanged
    without consulting `callerInvariants.preserved`; the scale benchmark
    printed `service now  no` instead of
    `analysis.residentService.recommendedNow`; and the metadata status and
    transfer renderers printed a fixed trust sentence instead of reading
    `trust`. Each now reads the record, so the text cannot contradict the JSON
    beside it.
  - The rebase forecast gained the `same state` line its reconciliation
    counterpart already had, and `vlab doctor` now reports `version`: `vlab
    version` is text-only, so the build identity a peer needs to apply the
    per-family compatibility rules of ADR-0020 had no machine-readable home.
- Freeze the per-family compatibility, migration, unknown-version, and
  resource-bound contract (issue #11 item 4; ADR-0020; ADR-0015 phase 0b) in
  `docs/schemas/compatibility.md`, with `RECORD_FAMILIES` and
  `RESOURCE_BOUNDS` in `src/schemas.js` as the runtime authority and
  `test/schema-compatibility.test.js` failing the suite when the two
  disagree. One registry now states each family's written versions,
  additionally readable versions, store, and unknown-version rule, and the
  rule follows the persistence scope: an unknown shared-portable note record
  is quarantined and reported, while an unreadable worktree-private,
  shared-local, tracked, or envelope record refuses the command. Nothing that
  is quarantined or refused is ever rewritten, truncated, or deleted.
  - **Two safety fixes.** Publishing a receipt onto a commit whose note came
    from a newer vcs-lab no longer destroys that note: `git notes add -f`
    replaces the whole blob, so `vlab` now refuses to append to a container it
    cannot read and leaves it byte for byte intact. A reconciliation or rebase
    journal, and the workspace registry, were previously read and resumed
    whatever schema they declared; an unreadable version is now refused with a
    message naming the file, the versions this build reads, and how to
    recover.
  - **Resource bounds.** Every persisted family now has a published bound that
    is checked before the record is parsed: `noteContainerBytes` (8 MiB) and
    `noteContainerRecords` (4096) quarantine an oversize note with an
    `oversize-record` diagnostic instead of failing the command,
    `localStateBytes` (64 MiB) is enforced once in `readJson` for both
    journals, every stored forecast, and the workspace registry,
    `specManifestBytes` (8 MiB) covers tracked manifests, and the metadata
    envelope's previously ad-hoc limits are published as
    `envelopeManifestBytes`, `envelopeBundleBytes`, and `envelopeRecords`.
    Malformed local state is now a domain error naming the file rather than a
    bare `SyntaxError`. Growth limits that need a retention design instead of
    a constant are documented as deliberately absent.
  - `vcs-lab.forecast/v1` is now expressed as a readable version of its family
    in the registry rather than as an exception in a test allowlist, and the
    rebase-forecast reader no longer reports an unreadable version and a
    non-approving forecast with the same message.
- Freeze the canonical JSON profile `vcs-lab.canonical-json/v1` (issue #11
  item 3; ADR-0015 phase 0b): RFC 8785 restricted to
  UTF-16-code-unit-sorted members and safe integers — non-integer numbers,
  negative zero, unsafe integers, and non-JSON values are refused rather
  than approximated. The profile specification, the encoder registry, and
  the shared cross-implementation test vectors (which reserve the
  `integrity` and `signatures` members and the repository-identity lineage
  fields) live in `docs/canonical-json/`; `src/canonical-json.js` implements
  the profile and `test/canonical-json.test.js` verifies every vector. The
  repository-lineage ID and the metadata-envelope `manifestHash` now compute
  through the profile with byte-identical results, so existing lineage IDs,
  digests, and envelopes remain valid; the manifest hash additionally
  excludes the reserved `signatures` member, and an envelope manifest the
  profile cannot represent (for example one carrying non-integer numbers) is
  now refused instead of being hashed approximately. Record digests,
  record-equality comparison, and export keys keep their frozen legacy
  serialization because envelopes persist those digests.
- Publish the versioned CLI output/schema catalog in `docs/schemas/`
  (issue #11 item 2; ADR-0015 phase 0b), completing FR-GIT-06: one standalone
  JSON Schema (draft 2020-12) document per persisted and automation-facing
  record family — the note container, the seven note-record receipt families,
  the four worktree-private journals and forecasts, the shared-local
  workspace registry, the tracked spec manifests (v1–v3), the metadata
  envelope, and the thirteen schema-bearing CLI output families — plus a
  catalog README that maps every `--json` command to its output contract.
  The executable validators in `src/schemas.js` remain the runtime
  authority; the new `test/schema-catalog.test.js` fails the suite when the
  catalog and the runtime disagree: every schema identifier used in `src/`
  needs a document, records produced by the real CLI must satisfy their
  documents, and a note record the runtime validator rejects for a missing
  field must be rejected by its document too.
- Route every repository read through one engine seam, `src/engine.js`
  (ADR-0019, issue #11; ADR-0015 phase 0b and ADR-0014 Gate A item 1). The
  seam catalogs 38 read operations; `src/git.js` implements each with the
  plumbing it ran before, so process counts are unchanged, and domain
  modules no longer call `runGit` for reads. A read engine is selected with
  `VLAB_ENGINE` or `--engine <git|native>`: `git` (the default and the
  oracle) or `native`, the phase 1 core, which passes every operation
  through to Git with the reason `binding-missing` until its binding exists.
  Every Git metrics block (forecast and receipt timings, benchmarks, the
  doctor) now reports `engine`, the per-operation `fallbacks` with counts,
  and `directReads`, the number of reads that bypassed the seam; a bypass is
  refused outright in native mode. `vlab doctor` reports the selected read
  and forecast engines and, with `--differential`, runs every cataloged
  operation through both engines and compares the results
  (`vcs-lab.engine-differential/v1`). The suite gains a third mode,
  `VLAB_ENGINE=native npm test`, which proves that every read it exercises
  goes through the seam.

## [0.10.0] - 2026-08-30

- Make `merge-tree` the default forecast engine on Windows and keep
  `worktree` the default on other platforms, mirroring the object session's
  platform default; `VLAB_FORECAST_ENGINE` and `--forecast-engine` override
  either, and the suite is now qualified with each engine forced on every
  host. The decision follows the POSIX evidence below: on Linux the engine
  saves about a third of a quarter-second forecast while distribution Git is
  often below 2.49, on Windows it saves 2.5× over the session path and Git
  for Windows is current (ADR-0016 amendment, issue #7).
- Commit the `linux` entry of `benchmarks/baseline.json` (Ubuntu 24.04,
  Git 2.55.0, Node 22.23.2: 63, 24, and 9 forecast processes in the
  worktree-ordinary, worktree-session, and merge-tree-session modes, as on
  `win32`), so `npm run test:benchmark` is active on Linux hosts, and record
  the POSIX evidence for ADR-0016 in its 2026-08-30 amendment: byte-identical
  trees in every suite mode on Ubuntu 24.04 (Git 2.55.0), Alpine 3.22
  (Git 2.49.1, the floor), and Debian 13 (Git 2.47.3, exercising the
  fallback), and 64, 25, and 10 Git processes for the 12-change demo forecast
  in ordinary, session, and merge-tree modes on Linux, as on Windows
  (issue #7).
- Raise the merge-tree forecast engine's Git floor from 2.45 to 2.49 and
  detect an older Git before the first merge instead of after the session
  timeout. The first POSIX run (Debian 13, Git 2.47.3) showed that
  `git merge-tree --stdin` flushes each record only from Git 2.49 (commit
  `344a107b`, "merge-tree --stdin: flush stdout to avoid deadlock"); on
  2.45–2.48 every merge-tree forecast waited out the 60 s session timeout
  before falling back. The session process now runs with `GIT_TRACE2_EVENT=2`
  and the worker reads its trace2 `version` event from stderr before writing
  any request, so an older Git yields an immediate `git-too-old` fallback
  that names the version, with no extra process on any path; Git's own
  stderr messages stay separate from the trace2 lines. The differential
  tests, the demo, and the benchmark's merge-tree mode skip below 2.49, and a
  new scenario verifies the immediate fallback with a spoofed version
  (`VLAB_TEST_MERGE_TREE_GIT_VERSION`) and, on hosts below the floor, with
  the real one (ADR-0016 amendment, issue #7).
- Disable Git `rerere` inside every vlab `cherry-pick` (forecast simulation,
  `reconcile`, `rebase`, `vlab cherry-pick`, and their `--continue` paths)
  and every landing merge with `-c rerere.enabled=false`, so a resolution
  recorded in `.git/rr-cache` can no longer be replayed into a forecast, an
  application, or a landing unapproved, nor recorded from vlab's picks. A
  conflict that Git used to auto-stage is now reported as the conflict it is,
  with its signature and candidates, under both forecast engines and both Git
  session modes (ADR-0018, issue #6).
- Make `vlab metadata validate` and `vlab resolve list` agree on retention
  state (issue #4): validation now peels each `refs/vcs-lab/resolutions/*`
  target exactly as the catalog does, so a ref that names an annotated tag of
  its retention commit is accepted (and `metadata export`/`import` carry the
  raw tag target through), and the catalog no longer reads a note stored as a
  bare JSON array of records, which validation already quarantined as a
  malformed container. Migration: `vlab` never wrote either shape; a bare-array
  note must be rewritten as `{"schema":"vcs-lab.note/v1","records":[...]}` or
  its conflict re-resolved once (`vlab resolve` republishes over such a ref).
  The peel costs complete metadata status one additional bounded Git process
  outside the object session (12 rather than 11 in the ADR-0013 fixture).
- Record the Windows post-batching rerun of
  `vcs-lab.repository-scale-benchmark/v1` in ADR-0013: workspace status fell
  from 1,598 ms to 410 ms (36 to 12 processes) and the resolution catalog from
  5,504 ms to 254 ms (103 to 6 processes) with identical results in both
  Git-session modes and no phase over budget, completing the Windows half of
  ADR-0014 Gate A item 2 and ending Horizon 1 optimization.
- Add an opt-in merge-tree forecast engine (`VLAB_FORECAST_ENGINE=merge-tree`,
  `--forecast-engine`) that simulates clean reconciliation, workspace, and
  rebase forecast steps through one persistent `git merge-tree --stdin`
  process with no temporary worktree, pins the same per-step and predicted
  trees as the worktree simulator, falls back to the worktree simulator with a
  recorded reason for any conflicted, empty, merge-commit, root-commit, or
  attribute-changing step or session failure, and reports `engine`,
  `fallbacks`, and `timings.mergeTree` in both forecast schemas without a
  version change. The engine needs Git 2.49 (see the next entry) and records
  a `git-too-old` fallback on older Git, where the
  merge-tree suite scenarios skip. Extend `demo:git-session` to compare
  ordinary, session, and merge-tree modes (64, 25, and 10 Git processes for
  the 12-change forecast on
  the Windows development host), add a third suite mode, and accept ADR-0016.
- Add `npm run test:benchmark`, an automated regression check that measures a
  reduced scale fixture and a 12-change forecast in ordinary, session, and
  merge-tree modes and compares process counts (exact) and medians (within
  twice the baseline plus a 5 ms floor) against the committed per-host
  `benchmarks/baseline.json`, skipping hosts without an entry;
  `npm run benchmark:record` refreshes an entry. Release gate item 9 is now
  active on hosts with a baseline; accept ADR-0017.
- Raise the supported Git baseline from 2.38 to 2.40 (`git merge-tree
  --merge-base`; ADR-0015). Update README, AGENTS.md, testing, and
  architecture requirements accordingly.
- Accept ADR-0014: split the native implementation gate into a
  semantics-preserving engine gate (Gate A, equality-tested seam with a
  two-release sunset) and a semantics-changing store gate (Gate B, the
  original eight conditions plus dogfooded agent-workload evidence), and
  define "more efficient than Git" as elapsed time and bytes stored and
  transferred against Git and any named alternative.
- Accept ADR-0015: a phased native-core program with Rust as the core
  language, entering behind existing CLI contracts only after a Git-native
  first increment, with funded toolchain, packaging, and backend costs.
- Add roadmap Horizon 1.5, the phased Horizon 5, NFR-PERF-06/07, a
  benchmark-regression release-gate item, and dogfooding metrics in PRD §13.
- Add the `end-session` agent skill (memory, GitHub issues, durable records
  and evidence, local-checkout cleanup) as the canonical `.agents/skills/`
  copy with a generated `.claude/skills/` mirror, `npm run sync:agents` with a
  `--check` mode, and a thin `CLAUDE.md` that imports `AGENTS.md`.

## [0.9.0] - 2026-08-27

- Consolidate maintained product, architecture, testing, and decision records
  under `docs/`; move active implementation briefs to issue tracking and stop
  committing session handoffs or timestamped test-result reports.

- Batch the two scan hot paths selected by ADR-0013: inspect each materialized
  workspace with one worktree-scoped `git status --porcelain=v2 --branch -z`
  query that answers usability, exact head, and dirty count together, and
  discover retained resolution refs with one `for-each-ref` scan, peel their
  targets with one batched object check, and read their records with one
  batched note read instead of per-ref revision resolution and
  `git notes show`.
- Keep workspace and resolution JSON semantically unchanged, including
  missing-versus-invalid paths, archived lifecycle, ref/commit/signature
  agreement, retained result-blob checks, deleted results, and newest-first
  ordering. Retention refs that are dangling or do not name a commit are now
  quarantined from the catalog instead of failing the whole listing, and a
  failed ref scan is an error rather than an empty catalog. A registered
  workspace path that is not a directory is reported as `invalid` instead of
  aborting the listing, an unborn workspace `HEAD` reports a `null` head, and
  a recognized worktree whose status cannot be read still fails loudly.
- Make the repository-scale analysis require at least ten measured entities
  before treating a processes-per-entity ratio as amplification, so tiny
  custom fixtures ask for more volume instead of misreporting a bounded batch
  cost as per-entity process launches.
- Rerun `vcs-lab.repository-scale-benchmark/v1` without changing the fixture:
  the representative profile now uses one Git process per workspace (12 rather
  than 36) and six processes for the 50-resolution catalog (rather than 103),
  and the decision output selects larger fixtures and more hosts instead of an
  index or service.

- Add bounded `vlab metadata benchmark` fixtures for history, linked worktrees,
  workspace registry/status, causal notes, retained resolutions, and complete
  metadata inventory, with semantic equality across samples and trendable
  `vcs-lab.repository-scale-benchmark/v1` JSON.
- Separate fixture setup from cold/warm scan measurements, report logical and
  actual Git-process costs, omit repository content and identities, and remove
  the disposable repository after every run.
- Accept ADR-0013's evidence gate: batch the measured workspace-status and
  resolution-catalog process amplification first, rerun the same schema, and
  add neither persistent indexes nor a resident service without post-batching
  representative evidence.

- Add conservative workspace move, archive, restore, stale-path repair, and
  preview/apply prune commands while retaining workspace, branch, and checkpoint
  identity.
- Give checkpoints stable `draft_` identity plus retained history refs, and add
  `workspace forecast --source-checkpoint` for immutable source-draft
  forecasting without reading live dirty bytes.
- Accept ADR-0012's reversible-materialization and checkpoint-input model.

- Fix the intermittent Windows forced-session hang by starting the persistent
  object worker lazily, after synchronous Git preflight commands complete,
  instead of racing worker startup with `git status`.
- Reject pending object requests on any unexpected worker-Git exit, add opt-in
  session lifecycle diagnostics, and cover the no-worker preflight path in the
  integration suite.
- Wait for the worker Git child's stdio-drained `close` event during shutdown
  and retain a bounded Windows process-tree termination fallback.

- Accept ADR-0011's bounded model of causal rebase as a forecasted sequence of
  target-context applications with linear-v1 scope and fail-closed recovery.
- Add read-only `vlab rebase-plan <onto> [<source>]` using the existing exact
  coverage lattice to classify changes as omit, review, or replay without
  switching the caller.
- Add deterministic rebase-plan fingerprints, explicit heuristic-review state,
  ordered replay queues, and unsupported merge-topology diagnostics.
- Add non-mutating `vlab rebase-forecast <onto> [<source>]` with an isolated
  replay worktree, exact target-before/result trees, predicted-tree pinning,
  caller-state digests, and worktree-private `vcs-lab.rebase-forecast/v1`
  artifacts.
- Keep patch-equivalent candidates fail-closed until `--accept-candidates`
  records an explicit omission decision; expose conflicts and unsupported
  merge topology without changing the caller.
- Add supervised `vlab rebase <onto>` application for the current named branch,
  with saved-forecast staleness checks, exact per-step tree enforcement, stable
  Change IDs, explicit contextual forks, and blocked unexpected empty commits.
- Add worktree-private `vcs-lab.rebase-operation/v1` journals plus process-safe
  status/continue/abort recovery; exact abort restores the original source tip
  and no application or summary facts publish before complete success.
- Add validated shared `vcs-lab.rebase-application/v1` and
  `vcs-lab.rebase/v1` records, causal coverage/graph/receipt integration, and
  deterministic envelopes that retain referenced history made unreachable by
  the branch rewrite.
- Add disposable-repository tests for hard-squash continuation selection,
  repeatable caller non-mutation, advisory patch equivalence, and the linear-v1
  merge boundary, plus deterministic rebase forecasts, candidate pinning, and
  conflict cleanup in ordinary and persistent Git-session modes. Add supervised
  application tests for clean forecast reproduction, stale rejection,
  exact-resolution reuse, conflict fork, unexpected empty blocking, partial
  abort, linked-worktree isolation, and fresh-clone metadata portability.
- Harden persistent Git-session shutdown by closing the batch-command input,
  waiting for the underlying Git process to exit, and retaining bounded
  terminate/fallback paths so Windows invocations do not leave worker or Git
  processes behind.

## [0.8.0] - 2026-08-21

- Add deterministic `metadata status` and `metadata validate` inventory across
  shared-portable notes/resolutions, tracked spec manifests, shared-local
  workspaces/checkpoints, and worktree-private operations/forecasts.
- Validate supported causal record shapes, attachments, referenced Git
  objects, resolution signatures, retention refs/result blobs, record-ID
  conflicts, spec/source consistency, and local workspace health with stable
  diagnostic codes.
- Quarantine unknown, malformed, dangling, and conflicting records from causal
  coverage, exact-resolution lookup, and portable export without rewriting the
  source notes.
- Add deterministic `vcs-lab.metadata-envelope/v1` directories containing a
  hashed manifest and a sanitized Git bundle for notes and exact-resolution
  refs; tracked specs continue to travel with ordinary project content.
- Define clone/fork lineage with Git object format plus sorted root-commit
  anchors. Exact lineage or a shared root is import-compatible; unrelated and
  history-filtered lineages fail closed in envelope v1.
- Add import dry-run/apply with payload verification, exact record/ref/object
  previews, conflict refusal, staged refs, atomic final ref transactions, and
  idempotent repeated import.
- Explicitly exclude workspace paths, checkpoint refs, active reconciliation
  journals, and saved forecasts from portable envelopes and retain the
  distinction between integrity, cryptographic trust, and authorization.
- Add two disposable-repository integration scenarios covering damaged record
  quarantine, coverage safety, deterministic export, tamper rejection,
  unrelated-lineage rejection, conflict-safe dry runs, two-clone round trips,
  causal-plan/resolution/spec parity, idempotence, and local/private exclusion.

## [0.7.1] - 2026-08-21

- Add a full product requirements document with predecessor lessons, AI-agent
  and specification use cases, guiding principles, identified functional and
  non-functional requirements, acceptance signals, success metrics, release
  gates, roadmap criteria, risks, and open questions.
- Add a current architecture reference covering components, identity and
  persistence models, versioned schemas, causal planning, landing, forecast,
  reconciliation, resolution, workspace, specification, Git-session, failure,
  trust, performance, and extension boundaries.
- Add an architecture decision record process and ten initial ADRs: nine
  accepted decisions for the v0.7 implementation and one proposed metadata
  integrity/portability direction.
- Add a self-contained new-session handoff with the preserved product intent,
  Windows repository path, release history, source/runtime maps, invariant
  checklist, baseline commands, known risks, a detailed candidate v0.8 track,
  release discipline, and a copy/paste continuation prompt.
- Add an explicit documentation authority/navigation map and clarify that the
  earlier design notes are historical rationale rather than the sole current
  product contract.

## [0.7.0] - 2026-08-21

- Add a worktree-scoped persistent `git cat-file --batch-command` session for
  immutable object reads during planning, forecasting, and reconciliation.
- Enable the session automatically on Windows, where measured Git process
  startup dominates latency; retain explicit `--git-session` and
  `--no-git-session` controls on every command.
- Cache only full object-ID expressions, invalidate session state after
  mutations, isolate sessions by worktree path, and fall back to ordinary Git
  processes if the persistent worker becomes unavailable.
- Batch target and source commit metadata into two `git log` operations instead
  of spawning `git show` once per commit, keeping planning process count
  independent of branch length.
- Batch note-object reads and use one reachability walk rather than one ancestry
  and note process per causal record.
- Resolve related head/tree probes together and read cherry-pick state directly
  from each worktree's private Git directory.
- Distinguish logical Git queries, actual process launches, persistent-session
  queries, and immutable-object cache hits in forecasts, receipts, doctor
  output, and `--trace-git` diagnostics.
- Extend `vlab doctor --benchmark` with an object-session probe and add
  `npm run demo:git-session`, which verifies identical forecasts while
  comparing persistent and ordinary process counts.
- Reduce the 12-change forecast demo from 52 ordinary Git processes to 25
  processes (51.9% fewer on the release test host), while the deterministic
  spec reconciliation application uses 6 processes for 10 logical queries.
- Expand the integration suite to 29 tests and run it in both persistent and
  ordinary plumbing modes, including forced worker-failure fallback and
  multi-worktree forecast isolation.

## [0.6.0] - 2026-08-20

- Replace expanded v2 specification sidecars with sparse v3 manifests that
  persist only artifact/source identity, entity count, parser identity, Git
  blob identity when available, and exceptional stable-ID overrides.
- Derive titles, positions, content hashes, and ordinary entity IDs directly
  from canonical Markdown while keeping `vlab spec show` fully materialized.
- Migrate v1/v2 manifests on the next index without changing their logical
  entity IDs; only non-derived legacy IDs remain as compact overrides.
- Use Git index blob identities for repository-wide incremental indexing, so
  unchanged tracked documents need no filesystem read or content hash.
- Batch all base/target/source Markdown and manifest reads through one
  `git cat-file --batch` process and batch staged-result verification the same
  way.
- Batch applied commit/tree identity probes and raise the Git output ceiling for
  large documentation objects.
- Upgrade the corpus benchmark to compare sparse v3 metadata against an
  equivalent v2 representation and report blob-cache hits, content reads,
  bytes per entity, and raw/compressed reduction percentages.
- Reduce the representative 25-document, 2,025-entity corpus from 655,545
  equivalent v2 metadata bytes to 11,240 v3 bytes (98.29% less), while the
  semantic reconciliation integration path uses at most 10 Git subprocesses.
- Expand the integration suite to 28 tests, including v2 migration, sparse
  persistence, zero-read unchanged indexing, and subprocess-count regression
  coverage.

## [0.5.0] - 2026-08-20

- Add deterministic three-way reconciliation for indexed Markdown using stable
  preamble and heading-block identities.
- Combine independent block edits and move-plus-edit cases while keeping
  divergent same-block edits, delete-versus-edit, and incompatible ordering as
  explicit blockers.
- Integrate semantic decisions into disposable forecasts, pin their exact input
  signatures and output hashes, and batch-apply them only through a reviewed
  forecast.
- Add `vlab spec status` and `vlab spec resolve` for explicit application during
  a paused non-forecast reconciliation, with semantic decisions preserved in
  application and reconciliation receipts.
- Upgrade spec manifests to deterministic v2 metadata with cross-branch entity
  IDs, canonical LF rendering, and no generation timestamp.
- Make unchanged source hashes true cache hits and add `vlab spec index --all`
  for incremental repository-wide indexing.
- Add `vlab spec merge-plan` for direct three-revision inspection and
  `vlab spec benchmark` for generated-corpus latency and storage measurements.
- Add forecast phase timings and Git subprocess counts grouped by command.
- Add configurable benchmark warmup/sample counts plus min, median, p95,
  average, and max latency.
- Add a deterministic spec-merge demo and expand the integration suite to 27
  tests.

## [0.4.0] - 2026-08-20

- Add `vlab forecast <source>` to simulate proven-new changes in a disposable
  detached worktree without changing the caller's HEAD, index, or files.
- Predict clean applications, exact reusable resolutions, blocking conflicts,
  partial trees, complete result trees, and final state equality.
- Persist forecasts privately per worktree and pin them to source and target
  heads plus a complete causal merge-plan fingerprint.
- Add `vlab reconcile --use-forecast <id>` to batch-apply only the exact
  resolution IDs reviewed in that forecast.
- Recheck conflict signatures during application and verify a complete
  reconciliation's final tree against its forecast before publishing receipts.
- Add `vlab workspace forecast <target> <source>` for committed-head comparison
  between agent worktrees while explicitly reporting ignored dirty drafts.
- Record forecast IDs, exact-selection method, active application time, and
  elapsed wall time in reconciliation metadata.
- Add a proactive forecast demo and expand the integration suite to 19 tests.

## [0.3.0] - 2026-08-20

- Fingerprint conflicts with an exact, path-independent three-way signature
  derived from Git's base, ours, and theirs blob identities.
- Store completed conflict resolutions in repository-shared, garbage-collection
  safe refs and suggest them when the same conflict recurs in another worktree.
- Add `vlab resolve status`, `apply`, `reject`, and `list` with explicit handling
  for ambiguous resolution variants.
- Record whether a suggestion was created, accepted unchanged, modified, or
  rejected in application and reconciliation receipts.
- Keep resolution reuse conservative: suggestions are visible but never applied
  until the user asks.
- Make reconciliation output concise by default while retaining complete JSON
  through `--json`.
- Consolidate matching application and reconciliation edges in `vlab graph`.
- Add opt-in Git subprocess timings with `VLAB_TRACE=1` and repeatable local
  probes through `vlab doctor --benchmark`.
- Add a reusable-resolution/worktree demo and expand the integration suite to
  15 tests.

## [0.2.1] - 2026-08-20

- Make disposable test and demo repositories deterministic on Windows by
  disabling checkout-time CRLF conversion locally.
- Normalize line endings in assertions where exact newline bytes are not part
  of the behavior under test.
- Add repository line-ending policy through `.gitattributes`.

## [0.2.0] - 2026-08-20

- Add worktree-local, durable reconciliation operations.
- Add `vlab reconcile --status`, `--continue`, and `--abort`.
- Record contextual applications after user-resolved conflicts.
- Allow `--continue --fork` when a resolution changes logical intent.
- Keep partial application records private until reconciliation completes.
- Restore the original target and discard pending receipts on abort.
- Distinguish state equality before and after reconciliation.
- Hide Git notes history in `vlab graph` and improve causal edge output.
- Leave the standard demo worktree clean and add `npm run demo:conflict`.

## [0.1.0] - 2026-08-20

- Initial Git-backed causal source-control laboratory.
- Stable Change IDs, compact and hard-squash landings, causal merge planning,
  worktree-backed workspaces, checkpoints, and annotated Markdown specs.
