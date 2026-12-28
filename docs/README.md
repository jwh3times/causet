# Documentation

The repository keeps current product, architecture, testing, and decision
records here. The root README is the user-facing entry point; the changelog is
the versioned record of delivered behavior.

## Current references

- [Product requirements](product.md) — product intent, requirements, priorities,
  success metrics, quality gates, investment themes, the native implementation
  gates, and the trace from every incomplete requirement to its issue.
- [Architecture](architecture.md) — implemented components, persisted state,
  runtime flows, invariants, failure handling, and known debt.
- [Schema catalog](schemas/README.md) — one JSON Schema document per persisted
  and automation-facing record family, and the CLI JSON output contracts.
- [Compatibility contract](schemas/compatibility.md) — what may change inside a
  version, which versions each family reads and writes, what happens to a
  version this build does not know, and the resource bounds on every record.
- [Human/JSON conformance](conformance/README.md) — which command output is
  text, which is JSON, and which members the two renderings must agree on.
- [Logical identity protocol](identity/README.md) — the identifier form,
  namespace set, entropy, and cross-repository import rule.
- [Canonical JSON profile](canonical-json/README.md) — the frozen RFC 8785
  serialization profile, encoder registry, and shared test vectors.
- [Native store contract](native-store/README.md) — the byte-level format of a
  native repository's store (ADR-0045), published before its code, with no
  compatibility promised yet.
- [Native history contract](native-history/README.md) — the byte-level format
  of a native repository's history (ADR-0047): native commits and tags, their
  signatures and actors, facts and the fact log, names and the operation log,
  how import derives them, what `cst log` and `cst show` print of them,
  what `cst branch` and `cst tag` list, how `cst branch` writes branches,
  what `cst op log` and `cst op show` show, how `cst op undo` and
  `cst op restore` write, and which facts `cst provenance`,
  `cst receipts` and `cst metadata status` and `validate` read, published
  before its code, with no compatibility promised yet.
- [Structured-document adapter contract](structured-document-adapters.md) —
  acceptance requirements for formats and the current Markdown worked example.
- [Semantic-merge conformance](semantic-conformance/README.md) — shared merge
  fixtures, exact output checks, corrected fences, and historical parser views.
- [Testing](testing.md) — supported validation commands and release evidence
  policy.
- [Optional native reads](native-engine.md) — build, fallback boundaries, and
  resolution-catalog qualification.
- [Benchmark host baselines](testing.md#benchmark-regression-check) — machine
  labels, recording, skipped latency, and qualification requirements; the
  [wiki walkthrough](https://github.com/jwh3times/causet/wiki/Benchmark-host-baselines)
  provides a quick operational guide.
- [Required human follow-ups](agents/human-follow-up.md) — agent completion settings for
  public follow-up issues/wiki, private board tracking, and restricted security advisories.
- [Domain glossary](CONTEXT.md) — the terms accepted decisions have settled, and
  the wordings to avoid for each. It grows as terms are resolved rather than
  describing everything at once.
- [Architecture decision records](adr/README.md) — decisions whose constraints
  should survive refactoring.
- [Brand assets](brand/README.md) — the causet icon as an SVG favicon, the
  raster sizes a page renders from it, and how a page links them.

## Where future work lives

Future work is tracked on the
[causet project board](https://github.com/users/jwh3times/projects/7), one
issue per increment, each with a Status, the Gate that must clear before it can
start, an Area and a Priority, in priority order. The board replaced
`docs/roadmap.md` on 2026-09-04 and the continuation brief `docs/handoff.md`
with it, so there is no Markdown backlog to keep in sync with the tracker.

What did *not* move: the investment criteria the board's gates refer to. The two
native implementation gates, the evidence rows that permit a next step, the
native-core phase sequence, and the incomplete-requirement trace are in
[product.md §15](product.md); the inherited invariants are §7; the open product
questions are §17, each citing the issue that will settle it.

## Agent configuration

Engineering skills use the [issue tracker configuration](agents/issue-tracker.md),
[triage label mapping](agents/triage-labels.md), and
[domain documentation rules](agents/domain.md). The
[development flow](../.agents/skills/open-pr/settings/dev-flow.md) makes their flow the binding process:
the ready-issue gate, routing, exemptions, and issue linking;
[this repository's additions](agents/dev-flow.md) sit beside the settings.
The shared skills that install from `jwh3times/skills` read this repository's
facts from settings files beside them: [workspace](agents/workspace.md),
[documents](agents/docs.md), [releases](agents/releases.md),
[opening a PR](agents/open-pr.md), [Dependabot reviews](agents/dependabot.md),
[merging](agents/merging.md), [handoffs](agents/handoffs.md) and
[human follow-ups](agents/human-follow-up.md), plus the issue tracker
configuration; "Shared skills" in [AGENTS.md](../AGENTS.md) installs them.
Edit these files directly when repository conventions change.
Three guides every agent reads sit beside them:
[committing and landing](agents/landing.md), [local runs](agents/local-runs.md) and
[verification](agents/verification.md).
See [agent and skill mirrors](agents/mirrors.md) for authored sources,
generated outputs, and regeneration rules.

## Documentation lifecycle

The module and persisted-schema tables in [architecture.md](architecture.md)
are generated by `npm run sync:architecture`; add `-- --check` to check drift
without writing. The modules are the source files of the Rust crates and of
the npm launcher (`bin/native/`); each row's responsibility is the first
sentence of the file's own header comment, so a new file needs one, and its
uses are the modules and crates it names. Schema families, readable and written
versions, stores, and scopes come from `RECORD_FAMILIES` in
`native/model/src/registry.rs`. Surrounding prose and command-output descriptions remain
hand-written. `test/architecture-tables.test.js` checks agreement in the ordinary
suite and in CI static checks, including documentation-only changes.

Commit documentation when it describes a current contract, a durable decision,
or maintained user behavior. Keep it independent of a particular workstation,
temporary directory, session, commit under test, or fixed test count.

Use the project issue tracker for active work, bugs, implementation briefs, and
session handoffs, and for dated progress on a maintained document's subject —
what landed when belongs on the issue, not restated in the document. Use pull
requests for implementation rationale and test summaries. Use CI job summaries
and retained CI artifacts for individual test runs, logs, hashes, and
host-specific evidence. Use GitHub Releases and the changelog for release
history; the changelog is the one dated narrative.

Do not add an archive directory for superseded session or test documents. Git
history already preserves deleted versions. Add a dated incident document only
when an event has durable operational lessons not captured by an ADR,
regression test, or changelog entry.

Performance results belong in an ADR when they support a decision. Commit a
machine-readable benchmark baseline only when an automated regression check
consumes it; otherwise retain the result with the relevant issue, pull request,
or CI run.

Required human actions left by agent-completed work follow
[the human follow-up settings](agents/human-follow-up.md): a labeled public issue, membership on
the private project board, and a linked public wiki procedure with step-by-step
execution and verification. The wiki's `human-todo` page indexes those issues and
instructions; it is not an in-tree backlog or a replacement for issue status.
Sensitive vulnerability actions use draft repository security advisories with
restricted instructions and access-appropriate private board tracking until
public disclosure is authorized.
