### Added

- **The generated-history corpus carries cst's records** (#427, ADR-0047 decision 17). About five
  histories in eight now hold the records the Git-backed cst writes, in both stages, so N2's checks
  have them to run on. `test-support/generated-records.js` writes them as cst's writers shape them,
  with IDs and times from the seed, so a seed still gives the same corpus on every host:
  - compact and hard-squash landings, rebases and reconciliations, each change with a `Change-Id`,
    their applications and receipts, and the provenance each change declared, carried as cst
    carries it;
  - a conflict resolved in a reconciliation into a work branch, retained under
    `refs/causet/resolutions/<signature>/<result blob>`, and the work branch then landed;
  - provenance declared after its commit;
  - incoming copies parked under `refs/causet/quarantine/`, disputing local records, and disputes
    settled by a disposition in `causet/dispositions.json`, keeping the local record or replacing
    it;
  - what import parks: notes that are a tree, empty, not JSON or not a container; a record of an
    unknown version, one its schema refuses, and receipts whose timings hold fractions; and a
    record ID given twice;
  - all of it under the names used before #159, `refs/notes/vcs-lab` and `refs/vcs-lab/*`.

  Each record kind is a case of its own, so the corpus CI checks, one history per case, holds them
  all, reftable histories included. After each stage, the Git-backed `cst metadata validate` must
  report exactly the diagnostics the generator made on purpose, so a record written wrong by
  accident fails its history in any seed. A history under the legacy names is validated after
  `cst migrate` migrates a copy. That copy keeps both sets of names, as every migrated repository
  does, and N1's checks run on it too. The weekly rotating-seed run uses the same generator. N1's
  import, reconstruction and incremental checks pass on every record-carrying history. A
  history the seed gives no records is byte-identical to before, but the corpus digests changed
  with the new cases. A change to `test-support/generated-records.js` now runs `corpora.yml` on
  its pull request. No behavior of `cst` changes.
