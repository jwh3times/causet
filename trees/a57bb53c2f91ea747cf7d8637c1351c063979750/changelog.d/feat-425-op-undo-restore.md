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
