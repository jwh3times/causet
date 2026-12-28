# Dependabot

## Resolution

For a Rust dependency change, run `node scripts/build-native.mjs` from the repository
root with Node 26 and the Rust toolchain pinned in `native/rust-toolchain.toml`.
This is the build in `.github/workflows/ci.yml`. It runs `cargo build --locked --release`
in `native/` and checks that each linked third-party crate supplies license text.

## Where to look

- For crates, check the member manifests and imports under `native/`, the workspace
  lockfile `native/Cargo.lock` and the notice generation in `scripts/build-native.mjs`.
- For actions and toolchain pins, check `.github/workflows/` and the Node and OS
  matrix in `scripts/ci-plan.mjs`.

## Grounding facts

The root `package.json` and `package-lock.json` declare no npm dependencies.
The Node integration suite runs the compiled Rust CLI through `test-support/cst-command.js`.
The CI matrix uses hosted Ubuntu and Windows runners. Manual qualification also
tests the Node 24 minimum on Ubuntu.
