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
