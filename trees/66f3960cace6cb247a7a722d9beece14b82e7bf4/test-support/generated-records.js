/**
 * cst's records in a generated history (ADR-0047 decision 17, #427): what
 * the Git-backed cst writes beside a history, written as cst's writers shape
 * it, so N2's checks have records to run on.
 *
 * - **Notes.** Each record is appended to the `causet.note/v1` container on
 *   its attachment, a commit, and each append is a commit of the notes ref,
 *   whose tree holds every note at its attachment's ID, as `append_note`
 *   writes it. The retention ref gains a commit with each append, reaching
 *   the attachment and the objects the record references, so a prune keeps
 *   them.
 * - **Operations.** Compact and hard-squash landings, rebases and
 *   reconciliations make the commits `cst merge`, `cst rebase` and
 *   `cst reconcile` would, each change with a `Change-Id`, and record their
 *   receipts, applications and carried provenance in cst's order. Main only
 *   adds files while a branch is out, so none of them conflicts, but for a
 *   reconciliation into a work branch that resolves a conflict: its
 *   resolution is retained under
 *   `refs/causet/resolutions/<signature>/<result blob>`, and the work branch
 *   then lands. Provenance may be
 *   declared as a commit is made, or later (`cst provenance declare`).
 * - **Disputes.** A record's incoming copy whose ID names different content
 *   is parked under `refs/causet/quarantine/<lineage>/<record id>`, as
 *   `cst metadata import` parks it, and may be settled: `keep-local` removes
 *   it, `replace-local` puts it in the local record's place, and either is
 *   filed in `causet/dispositions.json` under the repository.
 * - **What import parks** (docs/native-history/facts.md §3.3): notes that
 *   are a tree, empty, not JSON or not a container (reason 01); a record of
 *   a version no build knows, one its schema refuses, and one whose timings
 *   hold a fraction, outside the canonical profile (02); and a record given
 *   two or three times in one note, whether or not import can take it (03).
 * - **Legacy names.** Now and then a history keeps all of it under the names
 *   cst used before #159: `refs/notes/vcs-lab`, `refs/vcs-lab/*`,
 *   `vcs-lab/dispositions.json` and `vcs-lab.` schema names.
 *
 * A history's records are drawn from a stream of their own, given to the
 * history's commits and edits while they are made, so a history the seed
 * gives no records is what it would be without this layer. IDs and times
 * come from that stream and the history's clock, never the host's. The
 * records keep the diagnostics `cst metadata validate` reports of them on
 * purpose (`diagnostics`), so a check can tell those from an accident.
 */
import crypto from "node:crypto";

/** The cases of cst's records a corpus covers. */
export const RECORD_CASES = [
  "compact-landing",
  "hard-squash-landing",
  "rebase",
  "reconciliation",
  "resolution",
  "late-provenance",
  "quarantined-record",
  "disposition",
  "parked-note",
  "parked-record",
  "repeated-record",
  "legacy-names",
  "fractional-timing",
];

/** The names cst keeps its records under (ADR-0039), and those before #159. */
const CURRENT = { notes: "refs/notes/causet", root: "refs/causet", schema: "causet", runtime: "causet" };
const LEGACY = { notes: "refs/notes/vcs-lab", root: "refs/vcs-lab", schema: "vcs-lab", runtime: "vcs-lab" };

/** `JSON.stringify(value, null, 2)` and a line feed, as cst writes a document. */
const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** `value` with every object's members sorted, as `legacy_canonical_json` sorts them. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  }
  return value;
}

/** A record's digest on `attachment`, as `record_digest` computes it. */
function recordDigest(attachment, record) {
  return crypto.createHash("sha256").update(JSON.stringify(sorted({ attachment, record }))).digest("hex");
}

/** The resolution signature of three stages, as `resolution_signature` computes it. */
function resolutionSignature({ base, ours, theirs }) {
  const document = { algorithm: "ordered-three-way-blobs/v1", base, ours, theirs };
  return `rsig_${crypto.createHash("sha256").update(JSON.stringify(document)).digest("hex")}`;
}

/**
 * The objects `record` references, each `[id, type]`, in the order
 * `referenced_objects` (`native/model/src/schemas.rs`) lists them: the
 * fields of the families this layer writes. Another family, or a version no
 * build knows, references none.
 */
function referencedObjects(record) {
  const found = [];
  const add = (id, kind) => {
    if (typeof id === "string") found.push([id, kind]);
  };
  const each = (list) => (Array.isArray(list) ? list : []);
  const fields = (fromObject, names, kind) => {
    for (const name of names) add(fromObject?.[name], kind);
  };
  switch (record?.schema?.replace(/^vcs-lab\./, "causet.")) {
    case "causet.landing/v1":
      fields(record, ["sourceHead", "targetBefore", "landingCommit", "base"], "commit");
      for (const id of each(record.absorbedCommits)) add(id, "commit");
      add(record.resultTree, "tree");
      break;
    case "causet.application/v4":
      fields(record, ["originCommit", "appliedCommit", "targetBefore"], "commit");
      fields(record, ["sourceTree", "resultTree"], "tree");
      break;
    case "causet.reconciliation/v6":
      fields(record, ["sourceHead", "targetBefore", "resultCommit"], "commit");
      for (const id of each(record.absorbedCommits)) add(id, "commit");
      fields(record, ["targetTreeBefore", "sourceTree", "resultTree"], "tree");
      break;
    case "causet.rebase-application/v1":
      fields(record, ["originCommit", "appliedCommit", "targetBefore"], "commit");
      fields(record, ["sourceTree", "targetBeforeTree", "resultTree"], "tree");
      break;
    case "causet.rebase/v3":
      fields(record, ["sourceHead", "ontoHead", "physicalBase", "resultCommit"], "commit");
      add(record.effectiveBase?.commit, "commit");
      for (const id of each(record.absorbedCommits)) add(id, "commit");
      for (const application of each(record.applications)) {
        fields(application, ["sourceCommit", "appliedCommit"], "commit");
        fields(application, ["targetBeforeTree", "resultTree"], "tree");
      }
      fields(record, ["sourceTree", "ontoTree", "resultTree"], "tree");
      break;
    case "causet.provenance/v1":
      add(record.commit, "commit");
      for (const id of each(record.carriedFrom)) add(id, "commit");
      break;
    case "causet.resolution/v1":
      add(record.resolutionCommit, "commit");
      for (const stage of ["base", "ours", "theirs"]) add(record[stage]?.blob, "blob");
      add(record.resultBlob, "blob");
      break;
    default:
  }
  return found;
}

/** Actors in cst's order: by role, then by actor. */
const byRoleThenActor = (a, b) => (a.role === b.role ? (a.actor < b.actor ? -1 : 1) : a.role < b.role ? -1 : 1);

/** The records layer of one generated history. */
export class Records {
  constructor(history, random) {
    this.history = history;
    this.random = random;
    this.names = CURRENT;
    this.active = false;
    // Each attachment's note: its records in append order, or a note no
    // record came from (`parked`), and the refs' tips.
    this.notes = new Map();
    this.notesTip = null;
    this.retentionTip = null;
    // Each commit's change identity, message and subject, the provenance
    // declared or carried on it, the open disputes and the dispositions.
    this.changes = new Map();
    // The first parent of each commit this layer made.
    this.parents = new Map();
    this.provenance = new Map();
    this.disputes = [];
    this.dispositions = [];
    // The records written for import to park, which nothing disputes, each
    // with the diagnostics `cst metadata validate` reports for one copy.
    this.unusable = new Map();
    // What `cst metadata validate` reports on purpose, by a key a later
    // stage may take it back by.
    this.meant = new Map();
  }

  get repo() {
    return this.history.repo;
  }

  get cases() {
    return this.history.cases;
  }

  /** The diagnostics `cst metadata validate` reports on purpose, each `{ code, subject }`. */
  get diagnostics() {
    return [...this.meant.values()].flat();
  }

  /** Runs `body` with the history drawing from the records' stream. */
  drawing(body) {
    const saved = this.history.random;
    this.history.random = this.random;
    try {
      return body();
    } finally {
      this.history.random = saved;
    }
  }

  // ----- what every record needs ------------------------------------------

  /** A moment of the history's clock, in milliseconds, a little after the last. */
  moment() {
    this.history.time += this.random.between(1, 30);
    return this.history.time * 1000 + this.random.int(1000);
  }

  /** A time as a record holds it. */
  at() {
    return new Date(this.moment()).toISOString();
  }

  /** A logical ID in `namespace`, as `new_id` mints one. */
  id(namespace) {
    return `${namespace}_${this.moment().toString(36).padStart(9, "0")}${this.random.bytes(6).toString("hex")}`;
  }

  /** A digest-shaped value: 64 hex digits. */
  hex64() {
    return this.random.bytes(32).toString("hex");
  }

  /** A record's schema name in the names this history uses. */
  schema(family, version) {
    return `${this.names.schema}.${family}/v${version}`;
  }

  /** A commit's change identity: its `Change-Id`, or `git:<commit>`. */
  changeOf(commit) {
    return this.changes.get(commit)?.change ?? `git:${commit}`;
  }

  /** The tree of a commit this history made. */
  treeOfCommit(commit) {
    return this.history.treeOf(this.history.files.get(commit)).tree;
  }

  /** Whether `entry` is a file whose bytes an edit may change. */
  regular(entry) {
    return ["100644", "100755"].includes(entry.mode) && !entry.large;
  }

  /** A plain commit of `files` with `parents` and `message`, which `branch` then points at. */
  put(branch, files, parents, message) {
    const id = this.history.commit(files, parents, { message, plain: true });
    this.parents.set(id, parents[0]);
    this.history.files.set(id, files);
    this.history.branches.set(branch, id);
    return id;
  }

  /**
   * A commit on `branch` with a `Change-Id`, as `cst commit` writes one: a
   * few edits (none when `edits` is false), then `set`'s files, and now and
   * then the provenance it declares.
   */
  change(branch, set = new Map(), { edits = true } = {}) {
    const history = this.history;
    const tip = history.branches.get(branch);
    const files = new Map(history.files.get(tip));
    if (edits) for (let k = this.random.between(1, 2); k > 0; k--) history.edit(files);
    for (const [file, entry] of set) files.set(file, entry);
    const change = this.id("ch");
    const subject = history.random.words(this.random.between(1, 6));
    const message = `${subject}\n\nChange-Id: ${change}\n`;
    const id = this.put(branch, files, [tip], message);
    this.changes.set(id, { change, message, subject });
    if (this.random.chance(0.6)) this.declare(id);
    return id;
  }

  /**
   * A change on main that only adds a file, so a branch made before it
   * lands, rebases or reconciles onto it without a conflict.
   */
  advanceMain() {
    const file = `${this.history.name("f")}.txt`;
    return this.change("main", new Map([[file, { mode: "100644", id: this.repo.blob(`${this.history.random.words(4)}\n`) }]]), { edits: false });
  }

  /**
   * `files` with what changed from `before` to `after` applied: each path
   * `after` changed or added, and each it removed.
   */
  applied(files, before, after) {
    const result = new Map(files);
    for (const [file, entry] of after) {
      const old = before.get(file);
      if (old && old.id === entry.id && old.mode === entry.mode) continue;
      if (result.has(file) || !this.history.conflicts(result, file)) result.set(file, entry);
    }
    for (const file of before.keys()) if (!after.has(file)) result.delete(file);
    return result;
  }

  /**
   * A commit on `target` applying what `origin` changed from `parent`, with
   * `origin`'s message, as a cherry-pick writes it; `set`'s files last.
   */
  replay(target, origin, parent, set = new Map()) {
    const history = this.history;
    const tip = history.branches.get(target);
    const files = this.applied(history.files.get(tip), history.files.get(parent), history.files.get(origin));
    for (const [file, entry] of set) files.set(file, entry);
    const id = this.put(target, files, [tip], this.changes.get(origin).message);
    this.changes.set(id, this.changes.get(origin));
    return id;
  }

  /** An operation's timings; `fractional` gives them the fractions cst measures. */
  timings(fractional) {
    const ms = (low, high) => {
      const whole = this.random.between(low, high);
      return fractional ? whole + this.random.between(1, 99) / 100 : whole;
    };
    const count = this.random.between(1, 6);
    const total = ms(5, 400);
    return {
      activeApplicationMs: ms(5, 400),
      elapsedWallMs: this.random.between(5, 500),
      git: {
        count, processes: count, sessionQueries: 0, cacheHits: 0, totalMs: total, failed: 0,
        byCommand: [{ command: "cherry-pick", count, processes: count, sessionQueries: 0, cacheHits: 0, totalMs: total, maxMs: total }],
      },
    };
  }

  /** Whether an operation's timings hold fractions: import parks its receipt. */
  fractional() {
    // The case's own history makes its first operation so.
    const fractional = (this.history.forced === "fractional-timing" && !this.cases.has("fractional-timing"))
      || this.random.chance(0.3);
    if (fractional) this.cases.add("fractional-timing");
    return fractional;
  }

  // ----- provenance -------------------------------------------------------

  /** The actors a provenance record declares: one to three, in cst's order. */
  actors() {
    const people = ["Ada Human", "Grace Reviewer", "model-x-1", "model-y-2"];
    const chosen = [];
    for (let k = this.random.between(1, 3); k > 0; k--) {
      const actor = this.random.pick(people);
      const role = actor.startsWith("model") ? "generated" : this.random.pick(["authored", "reviewed"]);
      if (chosen.some((each) => each.role === role && each.actor === actor)) continue;
      const entry = { role, actor };
      if (this.random.chance(0.3)) {
        entry.kind = actor.startsWith("model") ? "agent" : "human";
        if (entry.kind === "agent" && this.random.chance(0.5)) entry.for = "Ada Human";
      }
      chosen.push(entry);
    }
    return chosen.sort(byRoleThenActor);
  }

  /**
   * Provenance declared on `commit`, as `cst commit --generated-by` or a
   * later `cst provenance declare` writes it: its `Change-Id`, or null.
   */
  declare(commit) {
    const record = {
      schema: this.schema("provenance", 1), type: "provenance", id: this.id("prov"), commit,
      changeId: this.changes.get(commit)?.change ?? null, actors: this.actors(), origin: "declared", carriedFrom: [],
      createdAt: this.at(),
    };
    this.provenance.set(commit, record);
    this.publish(commit, record);
    this.cases.add("provenance");
    return record;
  }

  /**
   * Provenance carried onto `commit` from the `sources` that have some, as
   * `normalize_actors` unites it: each (role, actor) once, keeping a kind or
   * `for` one entry states and another leaves unstated, leaving out one two
   * entries state differently, and keeping `for` only beside kind `agent`.
   */
  carry(commit, sources, changeId) {
    const from = sources.filter((source) => this.provenance.has(source)).sort();
    if (from.length === 0) return;
    const contested = Symbol("contested");
    const unite = (known, claim) => (known === undefined ? claim : claim === undefined || claim === known ? known : contested);
    const united = new Map();
    for (const source of from) {
      for (const { role, actor, kind, for: behalf } of this.provenance.get(source).actors) {
        const key = `${role}\0${actor}`;
        const seen = united.get(key);
        united.set(key, seen
          ? { role, actor, kind: unite(seen.kind, kind), for: unite(seen.for, behalf) }
          : { role, actor, kind, for: behalf });
      }
    }
    const actors = [...united.values()].map(({ role, actor, kind, for: behalf }) => {
      const entry = { role, actor };
      if (kind !== undefined && kind !== contested) entry.kind = kind;
      if (entry.kind === "agent" && behalf !== undefined && behalf !== contested) entry.for = behalf;
      return entry;
    });
    const record = {
      schema: this.schema("provenance", 1), type: "provenance", id: this.id("prov"), commit, changeId,
      actors: actors.sort(byRoleThenActor), origin: "carried", carriedFrom: from, createdAt: this.at(),
    };
    this.provenance.set(commit, record);
    this.publish(commit, record);
    this.cases.add("carried-provenance");
  }

  /** Provenance declared on one to three commits made before, with none yet. */
  late() {
    for (let k = this.random.between(1, 3); k > 0; k--) {
      const free = this.free();
      if (free.length === 0) return;
      this.declare(this.random.pick(free));
      this.cases.add("late-provenance");
    }
  }

  /** The history's commits that hold no note. */
  free() {
    return this.history.commits.map((commit) => commit.id).filter((id) => !this.notes.has(id));
  }

  // ----- notes and retention ----------------------------------------------

  /** A commit of `tree` with `parents`, by cst, holding `message`. */
  carrier(tree, parents, message) {
    const identity = this.history.ident("causet");
    const lines = [`tree ${tree}`, ...parents.map((parent) => `parent ${parent}`), `author ${identity}`, `committer ${identity}`];
    return this.repo.write("commit", Buffer.from(`${lines.join("\n")}\n\n${message}\n`));
  }

  /** Appends `record` to the note on `attachment`, as `append_note` does. */
  publish(attachment, record) {
    const note = this.notes.get(attachment) ?? { records: [] };
    if (note.parked) throw new Error(`the note on ${attachment} holds no container to append to`);
    note.records.push(record);
    this.writeNote(attachment, note);
    this.retain(attachment, record);
  }

  /** Writes `note`'s container as its blob, and a notes commit holding it. */
  writeNote(attachment, note) {
    note.blob = this.repo.blob(pretty({ schema: this.schema("note", 1), records: note.records }));
    this.notes.set(attachment, note);
    this.commitNotes();
  }

  /** A notes commit of every note as it is now, each at its attachment's ID. */
  commitNotes() {
    const entries = [...this.notes].map(([attachment, note]) => ({
      mode: note.mode ?? "100644", name: Buffer.from(attachment), id: note.blob,
    }));
    this.notesTip = this.carrier(this.repo.tree(entries), this.notesTip ? [this.notesTip] : [], "Publish causet causal note");
  }

  /**
   * A retention commit after the last, reaching `attachment` and the objects
   * `record` references, as `record_dependencies` and
   * `build_retention_commit` write it: its commits as parents in the order
   * first referenced, its blobs and trees, sorted, in `blobs/` and `trees/`.
   * A note no record came from gets one too, which cst never writes, so a
   * prune keeps its attachment and validate never finds it missing.
   */
  retain(attachment, record) {
    const dependencies = new Map([[attachment, "commit"]]);
    for (const [id, kind] of referencedObjects(record)) if (!dependencies.has(id)) dependencies.set(id, kind);
    const of = (kind) => [...dependencies].filter(([, type]) => type === kind).map(([id]) => id);
    const directories = [];
    for (const kind of ["blob", "tree"]) {
      const ids = of(kind).sort();
      if (ids.length === 0) continue;
      const tree = this.repo.tree(ids.map((id) => ({ mode: kind === "tree" ? "40000" : "100644", name: Buffer.from(id), id })));
      directories.push({ mode: "40000", name: Buffer.from(`${kind}s`), id: tree });
    }
    const parents = [...(this.retentionTip ? [this.retentionTip] : []), ...of("commit")];
    this.retentionTip = this.carrier(this.repo.tree(directories), parents, "causet object retention");
  }

  /** Points the record refs at their tips, and writes the dispositions. */
  writeRefs() {
    if (this.notesTip) this.repo.ref(this.names.notes, this.notesTip);
    if (this.retentionTip) this.repo.ref(`${this.names.root}/retention`, this.retentionTip);
    if (this.dispositions.length > 0) {
      this.history.writeFile([this.names.runtime, "dispositions.json"],
        pretty({ schema: this.schema("dispositions", 1), dispositions: this.dispositions }));
    }
  }

  // ----- landings, rebases and reconciliations ---------------------------

  /**
   * A landing into main, as `cst merge` writes it: `compact`, a merge of
   * both, or `hard-squash`, one commit on main. Its files are main's with
   * what the branch changed from their merge base applied, and main has
   * only added files since, so neither landing conflicts. The branch is a
   * new one of one to three changes, or `source`, made at `base`, whose
   * commits since are `absorbed`.
   */
  land(mode, { source, base, absorbed = [] } = {}) {
    const history = this.history;
    if (!source) {
      base = history.branches.get("main");
      source = history.branch(base);
      for (let k = this.random.between(1, 3); k > 0; k--) absorbed.push(this.change(source));
    }
    if (this.random.chance(0.6)) this.advanceMain();
    const targetBefore = history.branches.get("main");
    const sourceHead = history.branches.get(source);
    const absorbedChanges = absorbed.map((commit) => this.changeOf(commit));
    const title = `${mode === "compact" ? "Compact merge" : "Hard squash"} ${source}`;
    const trailers = [`Landing-Mode: ${mode}`, `Source-Revision: ${sourceHead}`, ...absorbedChanges.map((change) => `Absorbs: ${change}`)];
    const parents = mode === "compact" ? [targetBefore, sourceHead] : [targetBefore];
    const files = this.applied(history.files.get(targetBefore), history.files.get(base), history.files.get(sourceHead));
    const landing = this.put("main", files, parents, `${title}\n\n${trailers.join("\n")}\n`);
    this.publish(landing, {
      schema: this.schema("landing", 1), type: "landing", id: this.id("land"), mode, sourceRef: source,
      sourceHead, sourceSubject: this.changes.get(sourceHead).subject, targetBefore, landingCommit: landing, base,
      absorbedCommits: absorbed, absorbedChanges, resultTree: this.treeOfCommit(landing), createdAt: this.at(),
    });
    this.carry(landing, absorbed, null);
    this.cases.add(`${mode}-landing`);
  }

  /**
   * A branch of one to three changes rebased onto main after main moved on,
   * as `cst rebase main` records it: a `causet.rebase-application/v1` and
   * carried provenance on each rewritten commit, then the receipt on the
   * tip. The rewritten commits stay reachable through the records.
   */
  rebase() {
    const history = this.history;
    const base = history.branches.get("main");
    const source = history.branch(base);
    const origins = [];
    for (let k = this.random.between(1, 3); k > 0; k--) origins.push(this.change(source));
    for (let k = this.random.between(1, 2); k > 0; k--) this.advanceMain();
    const sourceHead = history.branches.get(source);
    const ontoHead = history.branches.get("main");
    const operationId = this.id("rebase_op");
    const fractional = this.fractional();
    const startedAt = this.at();
    history.branches.set(source, ontoHead);
    const applications = origins.map((origin, k) => {
      const targetBefore = history.branches.get(source);
      const applied = this.replay(source, origin, k === 0 ? base : origins[k - 1]);
      return {
        schema: this.schema("rebase-application", 1), type: "rebase-application", id: this.id("rebase_apply"),
        rebaseOperation: operationId, forecastId: null, originCommit: origin, originChangeId: this.changeOf(origin),
        appliedCommit: applied, appliedChangeId: this.changeOf(applied), targetBefore,
        targetBeforeTree: this.treeOfCommit(targetBefore), sourceTree: this.treeOfCommit(origin), resultTree: this.treeOfCommit(applied),
        relation: "causal-rebase", conflictedPaths: [], resolutions: [], semanticMerges: [], createdAt: this.at(),
      };
    });
    const resultCommit = history.branches.get(source);
    const [sourceTree, resultTree] = [this.treeOfCommit(sourceHead), this.treeOfCommit(resultCommit)];
    this.recordOperation(applications, fractional, {
      schema: this.schema("rebase", 3), type: "rebase", id: this.id("rebase"), operationId, forecastId: null,
      sourceRef: source, sourceHead, ontoRef: "main", ontoHead, physicalBase: base,
      effectiveBase: { commit: base, reason: "physical-ancestry" }, planFingerprint: this.hex64(), quarantinedFacts: [],
      range: { baseRef: null, base, tip: sourceHead, explicit: false }, excludedByRange: [], acceptCandidates: false,
      candidatePolicy: "none", omitted: [], acceptedCandidates: [],
      applications: applications.map((application) => ({
        id: application.id, sourceCommit: application.originCommit, sourceChangeId: application.originChangeId,
        appliedCommit: application.appliedCommit, appliedChangeId: application.appliedChangeId,
        targetBeforeTree: application.targetBeforeTree, resultTree: application.resultTree, relation: application.relation,
        conflictedPaths: [], resolutions: [], semanticMerges: [],
      })),
      recreatedMerges: [], interactive: [], amendments: [], absorptions: [], forkedSourceCommits: [],
      absorbedCommits: origins, absorbedChanges: origins.map((origin) => this.changeOf(origin)), resultCommit,
      sourceTree, ontoTree: this.treeOfCommit(ontoHead), resultTree, exactStateEqualityAfter: sourceTree === resultTree,
      timings: this.timings(fractional), startedAt, createdAt: this.at(),
    });
    this.cases.add("rebase");
  }

  /**
   * Records an operation's `applications`, each on its applied commit and
   * after the resolutions it made, then the provenance each carries, then
   * its `receipt` on its last, in `cst rebase`'s and `cst reconcile`'s
   * order. A receipt whose timings hold fractions is never disputed: import
   * parks it already.
   */
  recordOperation(applications, fractional, receipt) {
    for (const application of applications) {
      for (const outcome of application.resolutions) this.retainResolution(outcome, application);
      this.publish(application.appliedCommit, application);
    }
    for (const application of applications) {
      this.carry(application.appliedCommit, [application.originCommit], application.appliedChangeId);
    }
    if (fractional) this.unusable.set(receipt, []);
    this.publish(applications.at(-1).appliedCommit, receipt);
  }

  /**
   * A branch of one to three changes reconciled into main, as `cst reconcile`
   * records it: an application on each applied commit, carried provenance,
   * then the receipt on the last. With `conflict`, the changes are
   * reconciled into a work branch instead, which the branch and the work
   * branch change one file both ways: the first application resolves it,
   * the resolution is retained under its ref and recorded on its commit, and
   * the work branch then lands on main.
   */
  reconcile({ conflict }) {
    const history = this.history;
    const target = conflict ? history.branch(history.branches.get("main")) : "main";
    const start = history.branches.get(target);
    let resolving = null;
    if (conflict) {
      let files = history.files.get(start);
      if (![...files.values()].some((entry) => this.regular(entry))) {
        this.change(target, new Map([[`${history.name("f")}.txt`, { mode: "100644", id: this.repo.blob("to be resolved\n") }]]), { edits: false });
        files = history.files.get(history.branches.get(target));
      }
      const file = this.random.pick([...files.keys()].filter((name) => this.regular(files.get(name))));
      resolving = { file, base: files.get(file) };
    }
    const base = history.branches.get(target);
    const source = history.branch(base);
    const version = (side) => ({ mode: resolving.base.mode, id: this.repo.blob(`${side}: ${history.random.words(4)}\n`) });
    const origins = [];
    for (let k = this.random.between(1, 3); k > 0; k--) {
      const set = resolving && origins.length === 0 ? new Map([[resolving.file, (resolving.theirs = version("theirs"))]]) : undefined;
      origins.push(this.change(source, set));
    }
    if (resolving) this.change(target, new Map([[resolving.file, (resolving.ours = version("ours"))]]), { edits: false });
    else if (this.random.chance(0.6)) this.advanceMain();
    const sourceHead = history.branches.get(source);
    const targetBefore = history.branches.get(target);
    const operationId = this.id("reconcile_op");
    const fractional = this.fractional();
    const startedAt = this.at();
    const applications = [];
    for (const [k, origin] of origins.entries()) {
      const before = history.branches.get(target);
      const conflicted = resolving && k === 0;
      let outcomes = [];
      let set;
      if (conflicted) {
        const stage = (entry) => ({ mode: entry.mode, blob: entry.id });
        const result = version("resolved");
        const stages = { base: stage(resolving.base), ours: stage(resolving.ours), theirs: stage(resolving.theirs) };
        outcomes = [{
          path: resolving.file, signature: resolutionSignature(stages), algorithm: "ordered-three-way-blobs/v1", ...stages,
          resultMode: result.mode, resultBlob: result.id, decision: "created", selectionMethod: null,
          selectedResolutionId: null, reusedResolutionId: null,
        }];
        set = new Map([[resolving.file, result]]);
      }
      const applied = this.replay(target, origin, k === 0 ? base : origins[k - 1], set);
      const application = {
        schema: this.schema("application", 4), type: "application", id: this.id("apply"),
        reconciliationOperation: operationId, originCommit: origin, originChangeId: this.changeOf(origin),
        appliedCommit: applied, appliedChangeId: this.changeOf(applied), targetBefore: before,
        sourceTree: this.treeOfCommit(origin), resultTree: this.treeOfCommit(applied),
        relation: conflicted ? "contextual-application" : "causal-reconciliation", forecastId: null,
        conflictedPaths: conflicted ? [resolving.file] : [], resolutions: outcomes, semanticMerges: [], createdAt: this.at(),
      };
      applications.push(application);
    }
    const resultCommit = history.branches.get(target);
    const [sourceTree, resultTree] = [this.treeOfCommit(sourceHead), this.treeOfCommit(resultCommit)];
    this.recordOperation(applications, fractional, {
      schema: this.schema("reconciliation", 6), type: "reconciliation", id: this.id("reconcile"), operationId,
      forecastId: null, sourceRef: source, sourceHead, targetBefore, resultCommit, absorbedCommits: origins,
      absorbedChanges: origins.map((origin) => this.changeOf(origin)),
      applied: applications.map((application) => ({
        sourceCommit: application.originCommit, appliedCommit: application.appliedCommit,
        changeId: application.appliedChangeId, relation: application.relation,
        conflictedPaths: application.conflictedPaths, resolutions: application.resolutions, semanticMerges: [],
      })),
      forkedSourceCommits: [], quarantinedFacts: [], targetTreeBefore: this.treeOfCommit(targetBefore), sourceTree, resultTree,
      exactStateEqualityBefore: false, exactStateEqualityAfter: sourceTree === resultTree,
      timings: this.timings(fractional), startedAt, createdAt: this.at(),
    });
    this.cases.add("reconciliation");
    if (!resolving) return;
    this.cases.add("resolution");
    // The work branch's commits since main: the change on its side, then
    // the applied ones.
    const absorbed = [];
    for (let commit = history.branches.get(target); commit !== start; commit = this.parentOf(commit)) absorbed.unshift(commit);
    this.land("compact", { source: target, base: start, absorbed });
    this.cases.add("resolution-landed");
  }

  /** The first parent of a commit this layer made. */
  parentOf(commit) {
    return this.parents.get(commit);
  }

  /**
   * A resolution retained as `publish_resolution` retains it: a commit whose
   * tree holds its result as `result`, under
   * `<root>/resolutions/<signature>/<result blob>`, and its record on that
   * commit.
   */
  retainResolution(outcome, application) {
    const mode = outcome.resultMode === "100755" ? "100755" : "100644";
    const tree = this.repo.tree([{ mode, name: Buffer.from("result"), id: outcome.resultBlob }]);
    const message = [`Conflict resolution ${outcome.signature.slice(0, 20)}`, "",
      `Resolution-Signature: ${outcome.signature}`, `Result-Blob: ${outcome.resultBlob}`].join("\n");
    const commit = this.carrier(tree, [], message);
    const ref = `${this.names.root}/resolutions/${outcome.signature}/${outcome.resultBlob}`;
    this.repo.ref(ref, commit);
    this.publish(commit, {
      schema: this.schema("resolution", 1), type: "resolution", id: this.id("resolution"), signature: outcome.signature,
      algorithm: outcome.algorithm, base: outcome.base, ours: outcome.ours, theirs: outcome.theirs,
      resultBlob: outcome.resultBlob, resultMode: outcome.resultMode, originalPath: outcome.path,
      originatingApplication: application.id, originatingCommit: application.appliedCommit,
      originatingChangeId: application.appliedChangeId, decision: outcome.decision, ref, resolutionCommit: commit,
      createdAt: this.at(),
    });
  }

  // ----- disputes ---------------------------------------------------------

  /**
   * What `cst metadata validate` also reports when it can no longer use
   * `record`: a resolution's ref then retains no accepted record. The ref is
   * named as validate names it, under the current names, since a history
   * under the legacy names is validated migrated.
   */
  unused(record) {
    if (record.type !== "resolution") return [];
    return [{ code: "missing-resolution-record", subject: record.ref.replace(/^refs\/vcs-lab\//, `${CURRENT.root}/`) }];
  }

  /** The records a dispute may name: each `{ attachment, record }`, one per ID. */
  local() {
    return this.undisputed((record) => !this.unusable.has(record));
  }

  /** The records import parks (reason 02), each as `local` gives one. */
  untaken() {
    return this.undisputed((record) => this.unusable.has(record));
  }

  /** The records `wanted` accepts whose ID no dispute and no other record of their note holds. */
  undisputed(wanted) {
    const disputed = new Set(this.disputes.map((dispute) => dispute.record.id));
    const found = [];
    for (const [attachment, note] of this.notes) {
      if (note.parked) continue;
      for (const record of note.records) {
        if (record.id && wanted(record) && !disputed.has(record.id) && !note.records.some((other) => other !== record && other.id === record.id)) {
          found.push({ attachment, record });
        }
      }
    }
    return found;
  }

  /**
   * An incoming copy of a local record, whose ID names other content, parked
   * as `cst metadata import` parks it: the local record is disputed until
   * the copy is disposed of. A record of `type` is chosen when there is
   * one. Returns the dispute, or nothing when no record can be disputed.
   */
  dispute(type) {
    if (this.local().length === 0) this.late();
    const local = this.local();
    if (local.length === 0) return undefined;
    const typed = local.filter(({ record }) => record.type === type);
    const { attachment, record } = this.random.pick(typed.length > 0 ? typed : local);
    const incoming = { ...record, createdAt: this.at() };
    const lineage = `lineage_${this.hex64()}`;
    const ref = `${this.names.root}/quarantine/${lineage}/${record.id}`;
    const [localDigest, digest] = [recordDigest(attachment, record), recordDigest(attachment, incoming)];
    this.repo.ref(ref, this.repo.blob(pretty({
      schema: this.schema("quarantined-record", 1), recordId: record.id, digest, attachment, sourceLineage: lineage,
      envelopeHash: this.hex64(), disputedLocalDigests: [localDigest], parkedAt: this.at(), record: incoming,
    })));
    const dispute = { ref, attachment, record, incoming, lineage, localDigest, digest };
    this.disputes.push(dispute);
    this.meant.set(`dispute ${record.id}`, [{ code: "parked-record-conflict", subject: record.id }, ...this.unused(record)]);
    this.cases.add("quarantined-record");
    return dispute;
  }

  /**
   * Settles the open dispute `dispute` as `cst metadata dispose` does, and
   * returns the parked ref it removed.
   */
  settle(dispute) {
    const outcome = this.random.pick(["keep-local", "replace-local"]);
    const keep = outcome === "keep-local";
    if (!keep) {
      const note = this.notes.get(dispute.attachment);
      note.records[note.records.indexOf(dispute.record)] = dispute.incoming;
      this.writeNote(dispute.attachment, note);
      this.retain(dispute.attachment, dispute.incoming);
    }
    this.repo.deleteRef(dispute.ref);
    this.dispositions.push({
      schema: this.schema("disposition", 1), id: this.id("disposition"), recordId: dispute.record.id, outcome,
      sourceLineage: dispute.lineage, parkedRef: dispute.ref, attachment: dispute.attachment,
      keptDigest: keep ? dispute.localDigest : dispute.digest, rejectedDigests: [keep ? dispute.digest : dispute.localDigest],
      reason: this.random.chance(0.5) ? this.history.random.words(4) : null, decidedAt: this.at(),
    });
    this.disputes.splice(this.disputes.indexOf(dispute), 1);
    this.meant.delete(`dispute ${dispute.record.id}`);
    this.cases.add("disposition");
    return dispute.ref;
  }

  // ----- what import parks ------------------------------------------------

  /**
   * Notes no record comes from: an empty blob, text that is not JSON and
   * JSON that is not a container, which import parks (reason 01), and a
   * tree (#420), which gives no fact (facts.md §5.2, #428). Each is on a
   * commit of its own, which retention reaches.
   */
  parkNotes(all) {
    const shapes = {
      tree: () => ({ mode: "40000", blob: this.repo.tree([{ mode: "100644", name: Buffer.from("note"), id: this.repo.blob("a note as a tree\n") }]) }),
      empty: () => ({ blob: this.repo.blob("") }),
      text: () => ({ blob: this.repo.blob(`${this.history.random.words(5)}\n`) }),
      json: () => ({ blob: this.repo.blob(pretty({ comment: this.history.random.words(3) })) }),
    };
    const chosen = all ? Object.keys(shapes) : Object.keys(shapes).filter(() => this.random.chance(0.4));
    for (const shape of chosen) {
      const free = this.free();
      if (free.length === 0) return;
      const attachment = this.random.pick(free);
      this.notes.set(attachment, { parked: shape, ...shapes[shape]() });
      this.commitNotes();
      this.retain(attachment, null);
      // The Git-backed reader reads no note that is not a blob, so a tree
      // gives it nothing to report.
      if (shape !== "tree") this.meant.set(`note ${attachment}`, [{ code: "malformed-record", subject: attachment }]);
      this.cases.add(`parked-note:${shape}`);
    }
    this.cases.add("parked-note");
  }

  /**
   * Records import cannot take (reason 02), on a commit's note: a landing of
   * a version no build knows, and provenance its schema refuses, with no
   * actor.
   */
  parkRecords(all) {
    const free = this.free();
    if (free.length === 0) return;
    const attachment = this.random.pick(free);
    if (all || this.random.chance(0.5)) {
      const record = {
        schema: this.schema("landing", 9), type: "landing", id: this.id("land"), mode: "compact", landingCommit: attachment,
        createdAt: this.at(),
      };
      this.refuse(attachment, record, "unknown-schema");
      this.cases.add("parked-record:unknown-version");
    }
    if (all || this.random.chance(0.5)) {
      const record = {
        schema: this.schema("provenance", 1), type: "provenance", id: this.id("prov"), commit: attachment, changeId: null,
        actors: [], origin: "declared", carriedFrom: [], createdAt: this.at(),
      };
      this.refuse(attachment, record, "malformed-record");
      this.cases.add("parked-record:invalid");
    }
    this.cases.add("parked-record");
  }

  /** Publishes a record import cannot take, which `cst metadata validate` reports with `code`. */
  refuse(attachment, record, code) {
    const refused = [{ code, subject: record.id }];
    this.unusable.set(record, refused);
    this.publish(attachment, record);
    this.meant.set(`refused ${record.id}`, refused);
  }

  /**
   * One of `candidates` given again in its note (reason 03), once or, now
   * and then, twice. A copy is now and then changed, which makes it another
   * fact with the record's ID, not a copy of it. With `exactlyThrice`, the
   * note holds the record three times in all, and no copy is changed. One
   * import cannot take is refused in every copy, as validate reports each
   * (#568).
   */
  repeat(candidates, exactlyThrice = false) {
    if (candidates.length === 0) return;
    const { attachment, record } = this.random.pick(candidates);
    const note = this.notes.get(attachment);
    const refused = this.unusable.get(record);
    const copies = exactlyThrice || this.random.chance(0.3) ? 2 : 1;
    const meant = [{ code: "record-id-conflict", subject: record.id }, ...this.unused(record)];
    for (let k = 0; k < copies; k++) {
      const copy = exactlyThrice || this.random.chance(0.5) ? { ...record } : { ...record, createdAt: this.at() };
      note.records.push(copy);
      if (refused) {
        this.unusable.set(copy, refused);
        meant.push(...refused);
      }
    }
    this.writeNote(attachment, note);
    this.meant.set(`repeated ${record.id}`, meant);
    this.cases.add("repeated-record");
    if (refused) this.cases.add("repeated-record:untaken");
    if (copies > 1) this.cases.add("repeated-record:third-copy");
  }

  // ----- the stages -------------------------------------------------------

  /** The records of the first stage, made before the history's refs are written. */
  generate() {
    this.drawing(() => {
      const forced = this.history.forced;
      this.active = RECORD_CASES.includes(forced) || ["reftable", "non-utf8-ref-name"].includes(forced) || this.random.chance(0.4);
      if (!this.active) return;
      // A case's own history makes it. The history of the legacy names makes
      // the records that have a ref or a file of their own there, with a
      // resolution's dispute left open, and so do the reftable cases'
      // histories, so the corpus CI checks writes and validates them in
      // reftable storage too.
      const refs = ["compact-landing", "resolution", "quarantined-record", "disposition"];
      const also = { "legacy-names": refs, reftable: refs, "non-utf8-ref-name": refs, "fractional-timing": ["rebase"] };
      const want = (kind, p) => forced === kind || also[forced]?.includes(kind) || this.random.chance(p);
      if (want("legacy-names", 0.1)) {
        this.names = LEGACY;
        this.cases.add("legacy-names");
      }
      if (want("compact-landing", 0.5)) this.land("compact");
      if (want("hard-squash-landing", 0.3)) this.land("hard-squash");
      if (want("rebase", 0.3)) this.rebase();
      if (want("reconciliation", 0.3)) this.reconcile({ conflict: false });
      if (want("resolution", 0.2)) this.reconcile({ conflict: true });
      if (want("late-provenance", 0.3)) this.late();
      if (want("quarantined-record", 0.2)) this.dispute(forced === "legacy-names" ? "resolution" : undefined);
      if (want("disposition", 0.15)) {
        const disputed = this.dispute();
        if (disputed) this.settle(disputed);
      }
      if (want("parked-note", 0.15)) this.parkNotes(forced === "parked-note");
      if (want("parked-record", 0.15)) this.parkRecords(forced === "parked-record");
      if (forced === "repeated-record") {
        // Its own history repeats a record of each kind, three times in all.
        if (this.untaken().length === 0) this.parkRecords(true);
        this.repeat(this.untaken(), true);
        this.repeat(this.local(), true);
      } else if (want("repeated-record", 0.1)) {
        this.repeat(this.random.chance(0.5) ? this.untaken() : this.local());
      }
      this.writeRefs();
    });
  }

  /**
   * The records of the second stage: provenance declared late, a landing,
   * disputes settled and a new one. Returns the refs it removed.
   */
  advance() {
    return this.drawing(() => {
      if (!this.active) return [];
      const removed = [];
      if (this.random.chance(0.5)) this.late();
      if (this.random.chance(0.3)) this.land(this.random.pick(["compact", "hard-squash"]));
      for (const dispute of [...this.disputes]) if (this.random.chance(0.6)) removed.push(this.settle(dispute));
      if (this.random.chance(0.2)) this.dispute();
      this.writeRefs();
      return removed;
    });
  }
}
