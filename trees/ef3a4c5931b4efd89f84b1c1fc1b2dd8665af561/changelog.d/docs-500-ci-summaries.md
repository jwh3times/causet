### Changed

- **The CI and promotion summaries match what the workflows do.** `AGENTS.md`, `README.md`,
  `docs/agents/landing.md` and `docs/agents/open-pr.md` described the pull request CI matrix from
  before the native-kind and SHA-256 modes joined it. Each now states the rule briefly and points to
  "Continuous integration" in `docs/testing.md`: a code PR runs the default suite on Ubuntu and
  Windows, and a change under `native/`, `test/` or `test-support/` adds the native-kind mode on
  both and SHA-256 on Ubuntu. `AGENTS.md` and `docs/testing.md` also said `promote.yml` always
  moves npm's `latest`. It moves it, and checks that npm has the version, only when the repository
  variable `NPM_PUBLISH` is `true`; otherwise it makes the version stable by its GitHub release
  alone.
