### Added

- **The native-kind suite can report where comparison time goes.** Set `CAUSET_KIND_TIMING=1`
  alongside `CAUSET_KIND=native` to see elapsed time and direct Git and `cst` process counts
  by phase for each suite file that runs the comparison hooks. Timing is off by default (#395).
