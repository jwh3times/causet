### Changed

- **Experimental: a native repository records why import parked a record it could not take**
  (#536, part of #311). A parked fact of reason `02` now holds a cause, the first of import's
  checks the record failed: `invalid` (the validators refuse it), `non-canonical` (it holds a
  fraction, a number beyond 2^53 − 1 or negative zero) or `missing-object` (the store does not
  hold its attachment or an object it names). `cst metadata validate` and `cst metadata status`
  give the `parked-fact` diagnostic of such a record a `cause` member beside `reason`, such as
  `"non-canonical"`, and its message names the cause. A reason-`02` parked fact with no cause, or
  one that is no cause, is corrupt, and `cst fsck` reports it (`docs/native-history/facts.md`
  §3.1, §3.3, §5.6). The parked fact's encoding changed, so a native repository an earlier build
  imported is re-imported: N2 has no format compatibility promise (ADR-0042, decision 5). The
  reference vectors in `docs/native-history/facts-vectors.json` changed with it.
- **The native-kind comparison puts back fewer parked records.** A record a native copy reports
  unused with a `parked-fact` warning is put back as the original reports it only when it is a
  repeated copy (reason `03`) or was parked as `non-canonical`, which the generated histories make
  on purpose. One parked as `missing-object` names an object Git holds and the store does not, an
  import bug, and is now a difference.
