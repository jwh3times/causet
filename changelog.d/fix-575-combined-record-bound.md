### Fixed

- **Native repositories keep all records visible after a re-import.** If a commit already
  had a native review, importing a note with 4,096 records hid all 4,097 records from
  `cst receipts`, `cst provenance`, and the metadata reports. These commands now show
  all of them. Stored notes and new writes still have a 4,096-record limit (#575).
