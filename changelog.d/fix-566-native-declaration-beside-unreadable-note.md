### Fixed

- **Recording provenance on a native copy now treats a note `cst` can't read as the original does**
  (experimental). When a commit's note was not JSON, or only whitespace, `cst provenance declare` on
  the copy left `cst metadata status` and `cst metadata validate` counting that note twice, and
  `validate` exiting 1 where the original exits 0. The copy now counts it once, with any text kept
  as a `legacy-note` record. A copy declared on by an earlier version also reports correctly,
  without importing again. When the note is JSON but not a `cst` record container, or is over the
  limit of 8 MiB or 4,096 records, or would be with the new record, `cst provenance declare` and
  `cst provenance review` on the copy are now refused, with the code `declare` gives on the
  original: `wrong-record-family` or `resource-bound-exceeded`. Before, they recorded a fact that
  could not have been written into that note. One recorded that way by an earlier version stays,
  and is still counted apart from the note (#566).
