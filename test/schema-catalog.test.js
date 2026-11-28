import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { probe as modelProbe, registry } from "../test-support/model-probe.js";
import { testEnv } from "../test-support/git-environment.js";
import { cstCommand, cstPrefix } from "../test-support/cst-command.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemasDir = path.join(projectRoot, "docs", "schemas");

// The runtime authority is the Rust record model (`native/model`, #243),
// reached through its probe.
const RECORD_FAMILIES = new Map(registry().families.map(({ name, ...policy }) => [name, policy]));
const schemaClassification = (schema) => modelProbe([{ op: "classify", schema }])[0].classification;
const validateNoteRecords = (records, format = "sha1") =>
  modelProbe(records.map((record) => ({ op: "validate", text: JSON.stringify(record), format })))
    .map((reply) => reply.errors);

// The Rust sources a schema identifier can be used in, without their unit
// tests, which name identifiers no build uses.
const RUST_SOURCES = ["native/cli/src", "native/engine/src", "native/model/src"];
function rustSourceTexts() {
  const texts = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".rs")) texts.push(fs.readFileSync(full, "utf8").split("#[cfg(test)]")[0]);
    }
  };
  for (const directory of RUST_SOURCES) walk(path.join(projectRoot, directory));
  return texts;
}

// causet.forecast/v1 is accepted when reading stored forecasts but never
// written; the catalog lists it as superseded without a document.
const SUPERSEDED_WITHOUT_DOCUMENT = new Set([
  "causet.forecast/v1",
  // Registered so a refusal can say "this build knows that version and does not
  // read it" rather than "unknown family", but documented only as superseded:
  // a rewrite in flight under either is finished with the build that wrote it
  // (ADR-0034).
  "causet.rebase-forecast/v1",
  "causet.rebase-operation/v1",
  "causet.rebase-forecast/v2",
  "causet.rebase-operation/v2",
]);

// Frozen output contracts remain available after their writers advance.
const HISTORICAL_OUTPUT_DOCUMENTS = new Map([
  ["causet.spec-merge-plan/v1", "causet.spec-merge-plan/v2"],
  ["causet.spec-benchmark/v2", "causet.spec-benchmark/v3"],
]);

// Profile identifiers name contracts documented elsewhere -- the serialization
// profile in docs/canonical-json/, the identifier protocol in docs/identity/ --
// rather than record families, so they carry no schema document.
const PROFILE_IDENTIFIERS = new Set([
  "causet.canonical-json/v1",
  "causet.logical-id/v1",
]);

// ---------------------------------------------------------------------------
// Catalog loading
// ---------------------------------------------------------------------------

const documents = new Map();
for (const file of fs.readdirSync(schemasDir).filter((name) => name.endsWith(".schema.json")).sort()) {
  const document = JSON.parse(fs.readFileSync(path.join(schemasDir, file), "utf8"));
  assert.equal(typeof document.$id, "string", `${file} has no $id`);
  assert.ok(!documents.has(document.$id), `duplicate $id '${document.$id}'`);
  documents.set(document.$id, { file, document });
}

// ---------------------------------------------------------------------------
// Minimal JSON Schema validator for the keyword subset the catalog uses.
// Unknown keywords are an error so a document cannot silently rely on a
// constraint this validator would ignore.
// ---------------------------------------------------------------------------

const ANNOTATION_KEYWORDS = new Set([
  "$schema", "$id", "title", "description", "format", "examples", "deprecated",
  "x-causet-scope", "default",
]);
const SCHEMA_KEYWORDS = new Set([
  "$defs", "$ref", "type", "const", "enum", "pattern", "required",
  "properties", "items", "minLength", "minimum", "maximum",
]);

function assertKnownKeywords(node, where) {
  for (const key of Object.keys(node)) {
    assert.ok(
      ANNOTATION_KEYWORDS.has(key) || SCHEMA_KEYWORDS.has(key),
      `unsupported JSON Schema keyword '${key}' at ${where}`,
    );
  }
}

function walkSchema(node, where) {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return;
  assertKnownKeywords(node, where);
  for (const [name, child] of Object.entries(node.$defs ?? {})) {
    walkSchema(child, `${where}/$defs/${name}`);
  }
  for (const [name, child] of Object.entries(node.properties ?? {})) {
    walkSchema(child, `${where}/properties/${name}`);
  }
  if (node.items) walkSchema(node.items, `${where}/items`);
}

function resolveRef(ref, currentDocument) {
  let target = currentDocument;
  let fragment = ref;
  if (!ref.startsWith("#")) {
    const [id, rest] = ref.split("#");
    const entry = documents.get(id);
    assert.ok(entry, `$ref to unknown catalog document '${id}'`);
    target = entry.document;
    fragment = rest ?? "";
  } else {
    fragment = ref.slice(1);
  }
  let node = target;
  for (const rawSegment of fragment.split("/").filter(Boolean)) {
    const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
    node = node?.[segment];
  }
  assert.ok(node, `$ref '${ref}' did not resolve`);
  return { schema: node, document: target };
}

function jsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function typeMatches(value, type) {
  const actual = jsonType(value);
  if (type === "integer") return actual === "number" && Number.isInteger(value);
  return actual === type;
}

function validate(value, schema, document, errors, at) {
  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, document);
    validate(value, resolved.schema, resolved.document, errors, at);
    return;
  }
  assertKnownKeywords(schema, at);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) {
      errors.push(`${at}: expected ${types.join("|")}, got ${jsonType(value)}`);
      return;
    }
  }
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errors.push(`${at}: expected constant ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum !== undefined && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push(`${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (typeof value === "string") {
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${at}: '${value.slice(0, 80)}' does not match ${schema.pattern}`);
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${at}: shorter than minLength ${schema.minLength}`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${at}: ${value} below minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${at}: ${value} above maximum ${schema.maximum}`);
    }
  }
  if (jsonType(value) === "object") {
    for (const name of schema.required ?? []) {
      if (!(name in value)) errors.push(`${at}: missing required member '${name}'`);
    }
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      if (name in value) validate(value[name], child, document, errors, `${at}/${name}`);
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let index = 0; index < value.length; index += 1) {
      validate(value[index], schema.items, document, errors, `${at}[${index}]`);
    }
  }
}

function validateAgainst(schemaId, value) {
  const entry = documents.get(schemaId);
  assert.ok(entry, `no catalog document for '${schemaId}'`);
  const errors = [];
  validate(value, entry.document, entry.document, errors, schemaId);
  return errors;
}

function assertValid(schemaId, value, label) {
  const errors = validateAgainst(schemaId, value);
  assert.deepEqual(errors, [], `${label ?? schemaId} does not match its document:\n${errors.join("\n")}`);
}

// ---------------------------------------------------------------------------
// Static catalog checks
// ---------------------------------------------------------------------------

test("every schema identifier the Rust CLI uses has exactly one catalog document", () => {
  const used = new Set();
  for (const content of rustSourceTexts()) {
    for (const match of content.matchAll(/causet\.[a-z-]+\/v\d+/g)) used.add(match[0]);
  }
  // The compatibility registry holds versions as data rather than as literal
  // identifiers, so a family's registered, readable, and written versions are
  // part of what the CLI uses even when no literal string names them.
  for (const [family, policy] of RECORD_FAMILIES) {
    for (const version of [...policy.registered, ...policy.readable, ...policy.written]) {
      used.add(`${family}/v${version}`);
    }
  }
  for (const id of used) {
    if (SUPERSEDED_WITHOUT_DOCUMENT.has(id) || PROFILE_IDENTIFIERS.has(id)) continue;
    assert.ok(documents.has(id), `schema '${id}' is used in native/ but has no document in docs/schemas/`);
  }
  for (const id of PROFILE_IDENTIFIERS) {
    assert.ok(used.has(id), `profile identifier '${id}' is no longer referenced; drop it from the allowlist`);
    assert.ok(!documents.has(id), `profile identifier '${id}' unexpectedly has a schema document`);
  }
  for (const id of documents.keys()) {
    assert.ok(used.has(id) || HISTORICAL_OUTPUT_DOCUMENTS.has(id),
      `document '${id}' names a schema the Rust CLI does not use`);
  }
  for (const [id, successor] of HISTORICAL_OUTPUT_DOCUMENTS) {
    assert.ok(documents.has(id), `historical output '${id}' must keep its document`);
    assert.equal(documents.get(id).document["x-causet-scope"], "cli-output");
    assert.ok(documents.has(successor) && used.has(successor),
      `historical output '${id}' must name a documented successor the Rust CLI still uses`);
  }
  for (const id of SUPERSEDED_WITHOUT_DOCUMENT) {
    assert.ok(used.has(id), `superseded schema '${id}' is no longer referenced; drop it from the allowlist`);
    assert.ok(!documents.has(id), `superseded schema '${id}' unexpectedly has a document`);
  }
});

test("document identity, file naming, and scope agree with the runtime registry", () => {
  const scopeToClassification = new Map([
    ["note-container", "note-container"],
    ["note-record", "note-record"],
    ["worktree-private", "private"],
    ["shared-local", "shared-local"],
    ["tracked", "tracked"],
    ["envelope", "envelope"],
    ["advertisement", "advertisement"],
  ]);
  for (const [id, { file, document }] of documents) {
    const match = id.match(/^causet\.(.+)\/v(\d+)$/);
    assert.ok(match, `$id '${id}' is not a versioned causet schema identifier`);
    assert.equal(file, `${match[1]}.v${match[2]}.schema.json`, `file name for '${id}'`);
    assert.equal(document.$schema, "https://json-schema.org/draft/2020-12/schema", `$schema of '${id}'`);
    // Both spellings, because records written before issue #159 keep theirs (ADR-0039 §2).
    assert.deepEqual(document.properties?.schema?.enum, [id, `vcs-lab.${match[1]}/v${match[2]}`],
      `properties.schema.enum of '${id}'`);
    walkSchema(document, id);

    const scope = document["x-causet-scope"];
    const classification = schemaClassification(id);
    if (scope === "cli-output") {
      assert.equal(classification.known, false,
        `'${id}' is registered in the Rust model but its document claims cli-output scope`);
    } else {
      assert.ok(scopeToClassification.has(scope), `'${id}' has unsupported scope '${scope}'`);
      assert.equal(classification.known, true, `'${id}' is not registered in the Rust model`);
      assert.equal(classification.scope, scopeToClassification.get(scope),
        `scope of '${id}' disagrees with the Rust model`);
    }
  }
});

// ---------------------------------------------------------------------------
// Live agreement: records produced by the real CLI must satisfy both the
// runtime validators and the catalog documents.
// ---------------------------------------------------------------------------

function exec(command, args, cwd, options = {}) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    env: testEnv(),
    ...options,
  }).trim();
}

function git(cwd, ...args) {
  return exec("git", args, cwd);
}

function vlab(cwd, ...args) {
  return exec(cstCommand, [...cstPrefix(), ...args], cwd);
}

function vlabJson(cwd, ...args) {
  return JSON.parse(vlab(cwd, ...args));
}

function vlabResult(cwd, ...args) {
  return spawnSync(cstCommand, [...cstPrefix(), ...args], {
    cwd,
    encoding: "utf8",
    env: testEnv(),
  });
}

function write(repo, relative, content) {
  const target = path.join(repo, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function commit(repo, message) {
  git(repo, "add", "-A");
  return vlabJson(repo, "commit", "-m", message, "--json");
}

let scenarioState = null;
let scenarioParent = null;

// Registered at module scope, not from inside a test: the scenario is built
// once and shared by every test below, so a hook registered while the first
// one runs would delete the repository the rest still need.
after(() => {
  if (scenarioParent) fs.rmSync(scenarioParent, { recursive: true, force: true });
});

/**
 * One disposable repository exercised through the real CLI so that every
 * persisted family and every schema-bearing CLI output exists as a genuine
 * record. Built once and shared by the agreement tests below.
 */
function scenario() {
  if (scenarioState) return scenarioState;
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "vcs-lab-schema-catalog-")));
  scenarioParent = parent;
  const repo = path.join(parent, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "config", "core.eol", "lf");
  git(repo, "config", "user.name", "VCS Lab Schema Catalog Test");
  git(repo, "config", "user.email", "vcs-lab-schema@example.invalid");

  const captured = {
    repo,
    parent,
    outputs: new Map(),
    noteRecords: [],
  };
  const keep = (name, value) => {
    captured.outputs.set(name, value);
    return value;
  };

  // Base history and a conflicting feature branch.
  write(repo, "a.txt", "alpha\n");
  commit(repo, "Base");
  const baseCommit = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-c", "feature");
  write(repo, "a.txt", "feature\n");
  commit(repo, "Feature change");
  write(repo, "b.txt", "beta\n");
  commit(repo, "Feature companion");
  git(repo, "switch", "main");
  write(repo, "a.txt", "main\n");
  commit(repo, "Main change");

  keep("merge-plan", vlabJson(repo, "merge-plan", "feature", "--json"));
  keep("forecast", vlabJson(repo, "forecast", "feature", "--json"));

  // A conflicted reconciliation exposes the private journal, then continues
  // to publish reconciliation, application, and resolution records.
  const conflicted = vlabResult(repo, "reconcile", "feature", "--json");
  assert.notEqual(conflicted.status, 0, "the reconcile fixture must pause on a conflict");
  keep("reconciliation-journal", JSON.parse(
    fs.readFileSync(path.join(repo, ".git", "causet", "reconciliation.json"), "utf8"),
  ));
  write(repo, "a.txt", "resolved\n");
  git(repo, "add", "a.txt");
  keep("reconcile-result", vlabJson(repo, "reconcile", "--continue", "--json"));

  // Landing receipt.
  git(repo, "switch", "-c", "topic");
  write(repo, "c.txt", "topic\n");
  commit(repo, "Topic change");
  git(repo, "switch", "main");
  keep("landing", vlabJson(repo, "compact-merge", "topic", "--json"));

  // Direct cherry-pick application receipt.
  git(repo, "switch", "-c", "pick-source", baseCommit);
  write(repo, "d.txt", "delta\n");
  commit(repo, "Pick source change");
  const pickCommit = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "main");
  keep("cherry-pick", vlabJson(repo, "cherry-pick", pickCommit, "--json"));

  // Specs: current manifest plus a trivially clean semantic merge plan.
  write(repo, "spec.md", "# Spec title\n\nPreamble text.\n\nREQ-CAT-01: The catalog is versioned.\n");
  vlab(repo, "spec", "index", "spec.md", "--json");
  commit(repo, "Add spec and manifest");
  keep("spec-manifest", JSON.parse(
    fs.readFileSync(path.join(repo, ".causet", "specs", "spec.md.json"), "utf8"),
  ));
  keep("spec-merge-plan", vlabJson(repo, "spec", "merge-plan", "spec.md", "HEAD", "HEAD", "HEAD", "--json"));

  // Causal rebase: a conflicting branch exposes the private journal, a clean
  // branch produces the forecast and receipts.
  git(repo, "switch", "-c", "rebase-conflict", baseCommit);
  write(repo, "a.txt", "rebase conflict\n");
  commit(repo, "Conflicting rebase change");
  const rebaseBlocked = vlabResult(repo, "rebase", "main", "--json");
  assert.notEqual(rebaseBlocked.status, 0, "the rebase fixture must pause on a conflict");
  keep("rebase-journal", JSON.parse(
    fs.readFileSync(path.join(repo, ".git", "causet", "rebase.json"), "utf8"),
  ));
  keep("rebase-abort", vlabJson(repo, "rebase", "--abort", "--json"));

  git(repo, "switch", "-c", "rebase-clean", baseCommit);
  write(repo, "e.txt", "epsilon\n");
  commit(repo, "Clean rebase change");
  keep("rebase-plan", vlabJson(repo, "rebase-plan", "main", "--json"));
  keep("rebase-forecast", vlabJson(repo, "rebase-forecast", "main", "--json"));
  keep("rebase-result", vlabJson(repo, "rebase", "main", "--json"));

  // An interactive rebase, so the two families only it publishes exist: an
  // amendment from an `edit` that changed content, and an absorption from a
  // `fixup` (ADR-0035). Both are note records and both must satisfy their
  // documents like any other.
  git(repo, "switch", "-c", "rebase-interactive", baseCommit);
  write(repo, "i1.txt", "one\n");
  const interactiveFirst = commit(repo, "Interactive survivor").commit;
  write(repo, "i2.txt", "two\n");
  const interactiveAbsorbed = commit(repo, "Interactive absorbed").commit;
  write(repo, "i3.txt", "three\n");
  const interactiveEdited = commit(repo, "Interactive edited").commit;
  const paused = vlabResult(
    repo, "rebase", "main",
    "--fixup", `${interactiveAbsorbed}=${interactiveFirst}`,
    "--edit", interactiveEdited,
    "--json",
  );
  assert.notEqual(paused.status, 0, "the interactive fixture must pause for content");
  write(repo, "i3.txt", "three, edited\n");
  git(repo, "add", "-A");
  keep("rebase-interactive-result", vlabJson(repo, "rebase", "--continue", "--json"));
  git(repo, "switch", "main");

  // Workspaces, checkpoint, prune, and the shared-local registry.
  const workspacePath = path.join(parent, "workspaces", "ws1");
  keep("workspace", vlabJson(repo, "workspace", "create", "ws1", "--from", "main", "--path", workspacePath, "--json"));
  keep("workspace-list", vlabJson(repo, "workspace", "list", "--json"));
  write(workspacePath, "draft.txt", "draft\n");
  keep("checkpoint", vlabJson(workspacePath, "workspace", "checkpoint", "--label", "schema catalog", "--json"));
  keep("workspace-prune", vlabJson(repo, "workspace", "prune", "--dry-run", "--json"));
  keep("workspace-registry", JSON.parse(
    fs.readFileSync(path.join(repo, ".git", "causet", "workspaces.json"), "utf8"),
  ));

  // Metadata inventory, envelope round trip, and the engine differential.
  keep("metadata-status", vlabJson(repo, "metadata", "status", "--json"));
  keep("metadata-retention", vlabJson(repo, "metadata", "retain", "--dry-run", "--json"));
  const validation = vlabResult(repo, "metadata", "validate", "--json");
  keep("metadata-validation", JSON.parse(validation.stdout));
  const envelopeDir = path.join(parent, "envelope");
  keep("metadata-export", vlabJson(repo, "metadata", "export", envelopeDir, "--json"));
  keep("metadata-envelope", JSON.parse(
    fs.readFileSync(path.join(envelopeDir, "manifest.json"), "utf8"),
  ));
  keep("metadata-import-preview", vlabJson(repo, "metadata", "import", envelopeDir, "--dry-run", "--json"));
  keep("metadata-import", vlabJson(repo, "metadata", "import", envelopeDir, "--apply", "--json"));

  // The conflict policy (ADR-0030). Altering one exported record in place makes
  // the envelope carry the same identifier with different content, which is the
  // conflict `--park-conflicts` parks and `vlab metadata dispose` resolves.
  const landingRecord = captured.outputs.get("landing");
  const conflictedCommit = landingRecord.landingCommit;
  const container = JSON.parse(git(repo, "notes", "--ref=causet", "show", conflictedCommit));
  execFileSync("git", ["notes", "--ref=causet", "add", "-f", "-F", "-", conflictedCommit], {
    cwd: repo,
    input: `${JSON.stringify({
      ...container,
      records: container.records.map((record) =>
        record.id === landingRecord.id
          ? { ...record, sourceSubject: "a subject the peer never wrote" }
          : record),
    }, null, 2)}\n`,
    encoding: "utf8",
    env: testEnv(),
  });
  const parkResult = vlabJson(repo, "metadata", "import", envelopeDir, "--apply", "--park-conflicts", "--json");
  assert.equal(parkResult.summary.parkRecords, 1, "the catalog fixture must park one record");
  keep("metadata-import-parked", parkResult);
  keep("quarantined-record", JSON.parse(
    git(repo, "cat-file", "-p", parkResult.parked[0].ref),
  ));
  keep("metadata-disposition", vlabJson(
    repo, "metadata", "dispose", landingRecord.id, "--keep-local",
    "--reason", "the catalog fixture keeps the record it published", "--json",
  ));
  keep("disposition-registry", JSON.parse(
    fs.readFileSync(path.join(repo, ".git", "causet", "dispositions.json"), "utf8"),
  ));
  keep("doctor", vlabJson(repo, "doctor", "--differential"));

  // The capability document and a negotiation against this repository's own
  // envelope, so both advertisement documents exist as real CLI output.
  keep("capabilities", vlabJson(repo, "capabilities", "--json"));
  keep("capability-report", vlabJson(repo, "capabilities", "--against", envelopeDir, "--json"));

  // Small bounded benchmarks for the two benchmark families.
  keep("scale-benchmark", vlabJson(
    repo, "metadata", "benchmark",
    "--history", "5", "--workspaces", "1", "--notes", "2",
    "--resolutions", "1", "--samples", "1", "--json",
  ));
  keep("spec-benchmark", vlabJson(repo, "spec", "benchmark", "--documents", "1", "--blocks", "2", "--json"));

  // Declared provenance with ADR-0047's actor kind and whom it acts for, so the
  // family is published like every other note record.
  write(repo, "provenance.txt", "declared\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "Declared provenance");
  keep("provenance-declare", vlabJson(
    repo, "provenance", "declare", "HEAD",
    "--generated-by", "claude-opus-5-5", "--kind", "agent", "--for", "VCS Lab Schema Catalog Test",
    "--json",
  ));

  // Native history's reads (ADR-0047 decision 12): the scenario imported into
  // a native repository, with an annotated tag of a tag, as log and show
  // print them.
  git(repo, "tag", "-a", "-m", "the first", "v1");
  git(repo, "tag", "-a", "-m", "a tag of a tag", "chain", "v1");
  const native = (cwd, ...args) => execFileSync(cstCommand, [...cstPrefix(), ...args], {
    cwd, encoding: "utf8", env: testEnv({ CAUSET_EXPERIMENTAL: "native" }),
  });
  native(parent, "import", "repo", "native");
  keep("native-log", JSON.parse(native(path.join(parent, "native"), "log", "--json")));
  keep("native-show", JSON.parse(native(path.join(parent, "native"), "show", "--json", "chain", "HEAD~1")));
  keep("native-branches", JSON.parse(native(path.join(parent, "native"), "branch", "--all", "--json")));
  keep("native-tags", JSON.parse(native(path.join(parent, "native"), "tag", "--json")));
  // The operation log (#423): a branch write, and the log and the operation.
  keep("native-branch-write", JSON.parse(native(path.join(parent, "native"), "branch", "--actor", "claude-opus-5-5",
    "--kind", "agent", "--for", "VCS Lab Schema Catalog Test", "--local", "operation-log", "HEAD~1", "--json")));
  keep("native-op-log", JSON.parse(native(path.join(parent, "native"), "op", "log", "--json")));
  keep("native-op-show", JSON.parse(native(path.join(parent, "native"), "op", "show", "--json")));
  // Undo and restore (#425): each prints the operation it wrote.
  const actor = ["--actor", "claude-opus-5-5", "--kind", "agent"];
  keep("native-op-undo", JSON.parse(native(path.join(parent, "native"), "op", "undo", ...actor, "--json")));
  keep("native-op-restore", JSON.parse(native(path.join(parent, "native"), "op", "restore", ...actor,
    captured.outputs.get("native-branch-write").id, "--json")));

  // Every published note record, and one raw note container.
  captured.noteRecords = vlabJson(repo, "receipts", "--json");
  // The records are judged in the format of the repository that wrote them,
  // which is the run's default (#278).
  captured.objectFormat = git(repo, "rev-parse", "--show-object-format");
  const noteList = git(repo, "notes", "--ref=causet", "list").split(/\r?\n/)[0];
  keep("note-container", JSON.parse(git(repo, "cat-file", "blob", noteList.split(" ")[0])));

  // Last, because it changes the repository: `cst migrate` on a repository
  // already using the current names only records its marker (ADR-0039 §3).
  keep("migration-report-preview", vlabJson(repo, "migrate", "--dry-run", "--json"));
  keep("migration-report", vlabJson(repo, "migrate", "--json"));
  keep("migration-marker", JSON.parse(fs.readFileSync(path.join(repo, ".git", "causet", "migration.json"), "utf8")));

  scenarioState = captured;
  return captured;
}

test("live CLI records and outputs match their catalog documents", { timeout: 600_000 }, () => {
  const state = scenario();
  const cases = [
    ["causet.note/v1", "note-container"],
    ["causet.merge-plan/v1", "merge-plan"],
    ["causet.forecast/v2", "forecast"],
    ["causet.reconciliation-operation/v4", "reconciliation-journal"],
    ["causet.spec-merge-plan/v2", "spec-merge-plan"],
    ["causet.spec-manifest/v4", "spec-manifest"],
    ["causet.rebase-operation/v3", "rebase-journal"],
    ["causet.rebase-plan/v3", "rebase-plan"],
    ["causet.rebase-forecast/v3", "rebase-forecast"],
    ["causet.workspace/v1", "workspace"],
    ["causet.checkpoint/v1", "checkpoint"],
    ["causet.workspace-prune/v1", "workspace-prune"],
    ["causet.workspaces/v1", "workspace-registry"],
    ["causet.metadata-status/v1", "metadata-status"],
    ["causet.metadata-validation/v1", "metadata-validation"],
    ["causet.metadata-export/v1", "metadata-export"],
    ["causet.metadata-envelope/v1", "metadata-envelope"],
    ["causet.metadata-import-preview/v1", "metadata-import-preview"],
    ["causet.metadata-import/v1", "metadata-import"],
    ["causet.capabilities/v1", "capabilities"],
    ["causet.capability-report/v1", "capability-report"],
    ["causet.migration-report/v1", "migration-report-preview"],
    ["causet.migration-report/v1", "migration-report"],
    ["causet.migration/v1", "migration-marker"],
    ["causet.metadata-import/v1", "metadata-import-parked"],
    ["causet.quarantined-record/v1", "quarantined-record"],
    ["causet.dispositions/v1", "disposition-registry"],
    ["causet.metadata-disposition/v1", "metadata-disposition"],
    ["causet.repository-scale-benchmark/v1", "scale-benchmark"],
    ["causet.spec-benchmark/v3", "spec-benchmark"],
    ["causet.log/v1", "native-log"],
    ["causet.show/v1", "native-show"],
    ["causet.names/v2", "native-branches"],
    ["causet.names/v2", "native-tags"],
    ["causet.operation/v1", "native-branch-write"],
    ["causet.operations/v1", "native-op-log"],
    ["causet.operation/v1", "native-op-show"],
    ["causet.operation/v1", "native-op-undo"],
    ["causet.operation/v1", "native-op-restore"],
  ];
  for (const [schemaId, outputName] of cases) {
    const value = state.outputs.get(outputName);
    assert.ok(value, `scenario did not capture '${outputName}'`);
    assert.equal(value.schema, schemaId, `'${outputName}' does not carry schema '${schemaId}'`);
    assertValid(schemaId, value, outputName);
  }

  assertValid("causet.landing/v1", state.outputs.get("landing"), "landing");
  assertValid("causet.application/v1", state.outputs.get("cherry-pick"), "cherry-pick");
  assertValid("causet.reconciliation/v6", state.outputs.get("reconcile-result").receipt, "reconcile receipt");
  assertValid("causet.merge-plan/v1", state.outputs.get("reconcile-result").plan, "reconcile plan");
  assertValid("causet.rebase/v3", state.outputs.get("rebase-result").receipt, "rebase receipt");
  assertValid("causet.rebase-plan/v3", state.outputs.get("rebase-result").plan, "rebase plan");
  assertValid("causet.engine-differential/v1", state.outputs.get("doctor").differential, "doctor differential");
  for (const workspace of state.outputs.get("workspace-list")) {
    assertValid("causet.workspace/v1", workspace, `workspace listing '${workspace.name}'`);
  }
  for (const entry of state.outputs.get("disposition-registry").dispositions) {
    assertValid("causet.disposition/v1", entry, `disposition '${entry.id}'`);
  }
});

test("every published note record satisfies its document and the runtime validator", { timeout: 600_000 }, () => {
  const state = scenario();
  const families = new Set();
  const verdicts = validateNoteRecords(state.noteRecords, state.objectFormat);
  const otherFormat = state.objectFormat === "sha1" ? "sha256" : "sha1";
  const verdictsOther = validateNoteRecords(state.noteRecords, otherFormat);
  const references = modelProbe(state.noteRecords.map((record) => ({ op: "refs", text: JSON.stringify(record) })));
  for (const [index, record] of state.noteRecords.entries()) {
    const classification = schemaClassification(record.schema);
    assert.equal(classification.scope, "note-record",
      `unexpected published record schema '${record.schema}'`);
    families.add(record.schema);
    assert.deepEqual(verdicts[index], [],
      `runtime validator rejects published record '${record.id}' (${record.schema})`);
    // Both object formats are judged without a throw, and every referenced
    // object is listed (#172).
    assert.ok(Array.isArray(verdictsOther[index]), `${otherFormat} validation of '${record.id}' answers`);
    assert.ok(Array.isArray(references[index].objects), `references of '${record.id}' are listed`);
    assertValid(record.schema, record, `published record '${record.id}'`);
  }
  assert.deepEqual(
    [...families].sort(),
    [
      "causet.amendment/v1",
      "causet.application/v1",
      "causet.application/v4",
      "causet.interactive-absorption/v1",
      "causet.landing/v1",
      "causet.provenance/v1",
      "causet.rebase-application/v1",
      "causet.rebase/v3",
      "causet.reconciliation/v6",
      "causet.resolution/v1",
    ],
    "the scenario must publish every note-record family",
  );
});

test("the provenance document and the runtime agree on an actor's kind", { timeout: 600_000 }, () => {
  const state = scenario();
  const declared = state.noteRecords.find((record) => record.schema === "causet.provenance/v1");
  assert.ok(declared, "the scenario declares provenance");
  // ADR-0047 decision 3: `kind` is human or agent, and nothing else.
  const cases = [["human", true], ["agent", true], ["robot", false], ["Agent", false], [null, false]];
  const records = cases.map(([kind]) => ({ ...declared, actors: [{ role: "generated", actor: "a", kind }] }));
  const verdicts = validateNoteRecords(records, state.objectFormat);
  for (const [index, [kind, valid]] of cases.entries()) {
    assert.equal(verdicts[index].length === 0, valid, `runtime verdict on kind ${JSON.stringify(kind)}`);
    assert.equal(validateAgainst(declared.schema, records[index]).length === 0, valid,
      `document verdict on kind ${JSON.stringify(kind)}`);
  }
});

test("documents are at least as strict as the runtime validator on missing fields", { timeout: 600_000 }, () => {
  const state = scenario();
  const sampleByFamily = new Map();
  for (const record of state.noteRecords) {
    if (!sampleByFamily.has(record.schema)) sampleByFamily.set(record.schema, record);
  }
  for (const [family, record] of sampleByFamily) {
    const mutants = Object.keys(record).map((field) => {
      const mutant = { ...record };
      delete mutant[field];
      return [field, mutant];
    });
    const verdicts = validateNoteRecords(mutants.map(([, mutant]) => mutant), state.objectFormat);
    for (const [index, [field, mutant]] of mutants.entries()) {
      const runtimeErrors = verdicts[index];
      if (runtimeErrors.length === 0) continue;
      const documentErrors = validateAgainst(family, mutant);
      assert.ok(
        documentErrors.length > 0,
        `removing '${field}' from a ${family} record fails the runtime validator ` +
        `(${runtimeErrors.map((error) => error.field).join(", ")}) but not the document`,
      );
    }
  }
});
