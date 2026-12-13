# Docs

## Doc map

- `README.md` — the user-facing entry point: install, usage and the command overview. **When:** a
  command, flag, install step or supported platform changes.
- `CHANGELOG.md` — the versioned record of delivered behavior: each landing gets a dated
  `## [x.y.z] - date` section for the version it mints, stamped by `version.yml` after it lands
  (`Scheme: stamp-on-tag`, ADR-0049), and `Unreleased` stays an empty placeholder. `frozen`: no
  branch edits it.
- `changelog.d/README.md` — the fragment format and how fragments are stamped. **When:** the
  fragment rules in `scripts/check-changelog.mjs` or the stamping in `scripts/stamp-changelog.mjs`
  change.
- `changelog.d/*.md` — each branch's changelog fragment (every file there but the README), stamped
  into `CHANGELOG.md` after its landing and checked by the `changelog` CI job. `ship-owned`.
  **When:** a user-visible behavior or contract changes.
- `AGENTS.md` — durable rules for working in this repository: structure, commands, style, testing,
  commits, tracking, the development flow. **When:** one of those rules, or a command it quotes,
  changes.
- `CLAUDE.md` — a thin entry point: only the `@AGENTS.md` import. **When:** only a Claude Code-only
  note is needed; content goes in `AGENTS.md`.
- `LICENSE` — `owner-only`.
- `THIRD_PARTY_NOTICES.md` — the license notices of third-party files kept here. `owner-only`: report
  the change when a skill's source changes.
- `docs/README.md` — the documentation index and where future work lives. **When:** a document is
  added, moved or removed.
- `docs/product.md` — product intent, requirements, quality and investment gates, and the trace
  from every incomplete requirement to its issue. **When:** a capability is added or cancelled, a
  gate's evidence changes, or a requirement's issue changes.
- `docs/architecture.md` — implemented components, persisted state, runtime flows, invariants,
  failure handling and known debt. **When:** a component, flow, persisted record or invariant
  changes (`bin/`, `native/`, `scripts/`); its tables are checked by
  `test/architecture-tables.test.js`.
- `docs/testing.md` — supported validation commands, release gates and evidence policy, and the
  repository rules record. **When:** a test command, suite mode, CI job, release gate or ruleset
  changes (`package.json`, `.github/workflows/`).
- `docs/native-engine.md`, `docs/structured-document-adapters.md` — the optional native reads and
  the structured-document adapter contract. **When:** the native engine's build, fallback or
  qualification changes; an adapter's format or acceptance requirements change.
- `docs/brand/README.md` — the icon (`favicon.svg`, the only source), its colors, the raster
  sizes a page renders from it and how a page links them. **When:** the icon is redrawn or an
  icon file is added or removed.
- `docs/CONTEXT.md`, `docs/adr/*.md` — the domain glossary and decisions, written by the
  `domain-modeling` skill. `frozen` for this skill: point at them, and report a contradiction
  between an accepted ADR and the code instead of editing either.
- `docs/schemas/`, `docs/conformance/`, `docs/canonical-json/`, `docs/identity/`,
  `docs/semantic-conformance/`, `docs/native-store/`, `docs/native-history/` — published contracts
  the suites check, which the development flow counts as code. `owner-only`: report drift; a change
  goes through an issue.
- `docs/agents/*.md` — conventions and settings the installed skills read, plus three guides every
  agent reads: `landing.md` (every source-control command through `cst`, committing, landing and
  promotion), `local-runs.md` (running suites and measurements on a development machine) and
  `verification.md` (checking a claim before reporting it). **When:** a convention or setting changes; a lesson is learned that a script or
  test can't enforce.
- `docs/agents/mirrors.md` — how agent and skill sources are mirrored and linted, and which scripts
  are copies of the canonical ones. **When:** `scripts/sync-agents.mjs` or
  `scripts/lint-agent-neutrality.mjs` changes, or a canonical script is added.
- `docs/agents/guard.md` — the commands and paths `scripts/guard.mjs` stops here, on top of its
  shared rules: bare `git` forms of the commands `cst` defines, and the landing steps that need the
  owner; and the `cst` forms its shared git rules read as `git`. **When:** `landing.md`'s command
  table, a never-run command, a never-remove path, or which `cst` commands pass their words to Git
  changes.
- `docs/agents/dev-flow.md` — what this repository adds to the shared development flow: the
  owner's steps per ticket, how to present a decision, the published contracts that are code, and
  its bump, release and linking details. **When:** one of those changes.
- The public wiki's usage pages (`https://github.com/jwh3times/causet.wiki.git`) — operational
  walkthroughs such as benchmark host baselines and the landing procedure. **When:** the command or
  procedure they walk through changes. Dated audit findings there stay historical; link them to the
  current instructions.
- `.agents/skills/*/**` — skills, mirrored to `.claude/skills/`. Every skill `skills-lock.json`
  lists is installed (`end-session`, `handoff`, `lets-go`, `open-pr`, `land`, `dependabot`,
  `docs-updater` and `what-next` from `jwh3times/skills`, the rest from `mattpocock/skills`):
  `frozen` here, since a reinstall overwrites local edits; fix them upstream.

**Never in public docs:** sensitive vulnerability details (they stay in the draft advisory), secret
values, and run-specific evidence or session handoffs (they belong in issues, PRs or CI artifacts).

## Drift probes

- Commands and flags: `bin/` and the `native/cli/` crate's command definitions, and
  `native/target/release/cst --help` when built
- npm scripts: `scripts` in `package.json`
- CI jobs and release gates: `.github/workflows/*.yml` (jobs by their top-level keys)
- Required status checks: `gh api repos/jwh3times/causet/rules/branches/main`
- Architecture tables: `node --test test/architecture-tables.test.js`

## Docs validation

- `node scripts/check-docs.mjs`
- `node --test test/architecture-tables.test.js`
- `git diff --check`
