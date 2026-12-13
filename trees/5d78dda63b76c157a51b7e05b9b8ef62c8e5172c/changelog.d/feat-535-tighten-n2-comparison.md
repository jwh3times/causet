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
