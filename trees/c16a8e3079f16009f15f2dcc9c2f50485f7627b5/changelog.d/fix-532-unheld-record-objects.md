### Fixed

- **A native copy now uses a record that names a commit the repository has since collected**
  (experimental). A record can name objects `cst` does not need to check it, such as the commit a
  conflict resolution came from. Once Git had collected such a commit, `cst import` set the whole
  record aside, so `cst receipts` and `cst metadata status` on the copy left it out while the
  original used it. The copy now uses the record and shows that commit's Git ID, as the original
  does. A record is still set aside when an object it does need is missing. To correct a copy made
  before this version, import the repository into it again. Earlier versions of `cst` report a copy
  that holds such a record as corrupt (#532).
