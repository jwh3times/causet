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
