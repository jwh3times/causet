### Fixed

- **A native copy now counts a note that holds no records** (experimental). A Git note can be a valid
  record container with nothing in it. `cst import` kept no trace of one, so
  `cst metadata status` and `cst metadata validate` on the copy left it out of their count, and
  passed when it was attached to a commit the repository no longer holds. The copy now counts the
  note and reports a missing attachment, as the original does. To correct a copy made before this
  version, import the repository into it again. Earlier versions of `cst` report a copy that holds
  such a note as corrupt (#533).
