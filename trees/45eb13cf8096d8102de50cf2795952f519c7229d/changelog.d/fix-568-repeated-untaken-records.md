### Fixed

- **A native copy now counts every copy of a record that one note repeats** (experimental). `cst
  import` kept only one copy of a repeated record it can't take, and at most two of one it can. On
  the copy, `cst metadata status` and `cst metadata validate` then counted too few records, could
  miss `record-id-conflict`, and could exit 0 where the original exits 1. Both now answer as the
  original does. The format of a repeated copy changed, so a copy made before this version that
  holds a repeat of a record import can take is reported as corrupt, and importing into it fails:
  import the repository into a new directory. Any other older copy still works, and importing the
  repository into it again corrects its counts. Earlier versions of `cst` report a new copy that
  holds a repeat as corrupt (#568).
