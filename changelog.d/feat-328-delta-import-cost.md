### Changed

- **The real-repository corpora report what import's large-file delta attempts cost** (#328,
  part of #297). Each job's summary has a second table: for each import, how many versions it
  compressed as a delta (`docs/native-store/storage.md` §5.1), how many of those it wrote and how
  many lost to their chunks, the seconds all the attempts and the losing ones took, with the
  losing ones' share of the import, and the bytes the losing deltas came to. The same figures are
  broken down by the share of each version's bytes in chunks the store did not hold yet, in
  tenths, with the bytes the written deltas took against what their versions would have taken as
  chunks: the evidence for any rule that skips an attempt early, which would change §5.1. The
  `CAUSET_TEST_IMPORT_REPORT` test hook's JSON carries them as `deltas`. Asked for a report,
  import compresses one more frame for each written delta to measure its chunks; that changes its
  time, never a byte it stores or prints. Nothing is gated on these numbers.
- **The corpora report each import's peak memory on Windows too.** A process there cannot read
  its own without unsafe code, so the check runs each import under PowerShell 7 and reads its
  peak working set from outside once it ends (`test-support/peak-memory.js`). It is the whole
  import's figure; the phases' figures stay Linux's. Running the suites on Windows now needs
  PowerShell 7 (`pwsh`).
