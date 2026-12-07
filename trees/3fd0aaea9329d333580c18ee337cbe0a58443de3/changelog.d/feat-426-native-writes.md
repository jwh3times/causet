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
