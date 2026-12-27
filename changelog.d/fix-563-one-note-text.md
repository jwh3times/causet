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
