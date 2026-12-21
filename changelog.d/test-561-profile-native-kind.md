### Changed

- **Native-kind timing reports now separate scratch setup from record reads.** With
  `CAUSET_KIND=native CAUSET_KIND_TIMING=1`, compare Git-backed and native reads by command,
  see time spent in each import phase and count Git processes observed inside `cst`.
  Missing measurements are flagged separately from command failures (#561).
