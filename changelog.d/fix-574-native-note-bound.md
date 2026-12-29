### Fixed

- **Native provenance writes now count the whole imported note.** `cst provenance declare`
  and `cst provenance review` include fields beside `records` when checking the 8 MiB
  limit. A rewrite exactly at the limit succeeds. One byte over, the command refuses
  without recording anything. Undo and restore bring those fields back with the records.
  Re-import an older copy to include fields its original import omitted. Earlier views
  keep the data they had when imported (#574).
