//! Import of a Git repository into a native one (ADR-0045 decisions 1 to 3):
//! every object reachable from the source's refs is imported with an alias
//! row. A blob becomes native content and a tree a native tree, or for a tree
//! that is not canonical a preserved Git object (objects.md §4.3); commits and
//! tags are preserved Git objects, and every commit a branch, a tag or a
//! remote-tracking ref reaches also becomes a native commit, and every
//! annotated tag one reaches a native tag (native history, commits.md §5).
//! Every ref is recorded verbatim in the ref
//! snapshot. Reachable means what the objects themselves name, followed by
//! import: `rev-list` is asked only for commit ancestry, so a tree Git would
//! not walk, such as one named by a file entry, is still read and imported
//! whole. Records are written in the order of import's walk (storage.md §3.2),
//! trees grouped by the path the walk first reaches each at, so a
//! fresh import of the same history writes the same bytes. A version of
//! a large file may be stored as a delta against the content its path held in
//! the first parent of the commit that introduced it (§5.1). An import
//! into an existing native repository reads and writes only what its store
//! does not hold already. The commits, tags and trees import reads wait in a
//! held file until it stores them, so its memory does not grow with their
//! bytes (#405).
#![forbid(unsafe_code)]

mod facts;
pub use facts::uses_legacy_names;
mod git;

use causet_engine::errors::{GitError, GitResult};
use causet_history::commit::{Commit, Commits, derive};
use causet_history::names;
use causet_history::op_log;
use causet_history::operation::{Operation, View};
use causet_history::tag::{self, Tags};
use causet_store::StoreError;
use causet_store::delta::{self, DeltaAccount};
use causet_store::id::{GitAlgorithm, GitId, NativeId, Type, hex, unhex};
use causet_store::objects::{
  Entry, GitKind, Kind, Preserved, Ref, RefTarget, Snapshot, Target, Tree, followed, git_mode,
  header_ids, parse_git_tree,
};
use causet_store::store::Store;
use causet_store::store::{Base, HeldObject, StoreWriter};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

/// A store failure as a published error.
pub fn store_error(error: StoreError) -> GitError {
  let message = error.to_string();
  match error {
    StoreError::Corrupt(_) => GitError::new("store-corrupt", message),
    StoreError::NotFound(_) | StoreError::Absent(_) => GitError::new("not-found", message),
    StoreError::Unsupported(_) => GitError::new("unsupported-feature", message),
    StoreError::TooLarge(_) => GitError::new("resource-bound-exceeded", message),
    StoreError::Exists(_) => GitError::new("already-exists", message),
    StoreError::Codec(_) => GitError::new("internal-invariant", message),
    StoreError::Io { errno, .. } => GitError::node(message, errno),
  }
}

/// What an import wrote.
#[derive(Debug, Default)]
pub struct Imported {
  pub algorithm: &'static str,
  /// Whether it added to an existing native repository, in which case every
  /// count is of what it added.
  pub added: bool,
  pub blobs: usize,
  pub trees: usize,
  /// Trees kept in Git's encoding because they are not canonical.
  pub preserved_trees: usize,
  pub commits: usize,
  pub tags: usize,
  /// The refs the snapshot records, `HEAD` included, and how many of them
  /// are symbolic.
  pub refs: usize,
  pub symbolic: usize,
  pub snapshot: Option<NativeId>,
  /// The object `HEAD` resolves to through the snapshot, unless it is
  /// unborn, by the ID a command names it by: a commit's native commit
  /// (commits.md §6).
  pub head: Option<NativeId>,
  /// What the import cost, reported and never checked (#347).
  pub cost: Cost,
}

/// What an import cost, reported and never checked (#347).
#[derive(Debug, Default)]
pub struct Cost {
  /// Each phase, in order.
  pub phases: Vec<Phase>,
  /// The peak size on disk of the held metadata file (`import.metadata`).
  pub held_metadata: u64,
  /// The peak size on disk of the held objects file (`import.objects`).
  pub held_objects: u64,
  /// What its large-file delta attempts cost (storage.md §5.1, #328).
  pub deltas: DeltaAccount,
}

/// How an import runs, beyond its source and destination.
#[derive(Clone, Copy, Debug, Default)]
pub struct Options {
  /// Also measure what each version written as a delta would have cost as
  /// chunks (`StoreWriter::measure_written_deltas`), which changes no byte
  /// the import stores, only its time (#328).
  pub measure_written_deltas: bool,
}

/// A phase of an import: `source` (opening the source and checking its
/// refs), `open` (opening or creating the store, and asking Git which
/// history it holds already), `reach`, `walk`, `content` (writing blobs),
/// `metadata` (encoding trees, commits and tags into the held file) and
/// `finish` (writing the held records in path order, the snapshot, the alias
/// file and the index, and putting the store in place).
#[derive(Debug)]
pub struct Phase {
  pub name: &'static str,
  pub took: Duration,
  /// The process's peak memory when the phase ended (`peak_memory`): the
  /// first phase whose figure reaches the import's peak is the one that set
  /// it.
  pub peak_memory: Option<u64>,
}

/// This process's peak resident memory in bytes, where the system tells it
/// without unsafe code: Linux's high-water mark, `VmHWM` in
/// `/proc/self/status`. Elsewhere `None`.
pub fn peak_memory() -> Option<u64> {
  if !cfg!(target_os = "linux") {
    return None;
  }
  let status = std::fs::read_to_string("/proc/self/status").ok()?;
  let line = status.lines().find_map(|line| line.strip_prefix("VmHWM:"))?;
  let kilobytes: u64 = line.trim().strip_suffix("kB")?.trim().parse().ok()?;
  Some(kilobytes * 1024)
}

/// The phases of an import, timed in order.
struct Phases {
  started: Instant,
  done: Vec<Phase>,
}

impl Phases {
  fn start() -> Phases {
    Phases {
      started: Instant::now(),
      done: Vec::new(),
    }
  }

  /// Ends the phase `name`, which began when the one before it ended.
  fn end(&mut self, name: &'static str) {
    let now = Instant::now();
    self.done.push(Phase {
      name,
      took: now - self.started,
      peak_memory: peak_memory(),
    });
    self.started = now;
  }

  /// Ends the last phase, and gives every phase to what was imported.
  fn close(mut self, imported: &mut Imported) {
    self.end("finish");
    imported.cost.phases = self.done;
  }
}

struct Importer<'a> {
  source: &'a git::Source,
  algorithm: GitAlgorithm,
  store: &'a mut StoreWriter,
  /// Every object reached that the store does not hold already: its Git type
  /// and size.
  types: HashMap<String, String>,
  sizes: HashMap<String, u64>,
  /// Where the store's writer holds the Git bytes of every commit, tag and
  /// tree reached, until it stores them (`import.objects`). Blobs are read
  /// once the walk has put them in order.
  held_at: HashMap<String, HeldObject>,
  /// Each commit's parents, as Git parses them: the ancestry reach followed.
  parents: HashMap<String, Vec<String>>,
  native: HashMap<String, NativeId>,
  git: HashMap<NativeId, Vec<u8>>,
  /// The commits this import reads that a name reaches (commits.md §5.1):
  /// each gets a native commit as it is stored.
  history: HashSet<String>,
  /// The native commit of each commit this import wrote one for.
  commits: HashMap<String, NativeId>,
  /// The native commits of the store an import adds to, by the preserved
  /// commit each derives from: read once, when a commit's parent is held.
  held_commits: Option<HashMap<NativeId, NativeId>>,
  /// The annotated tags this import reads that a name reaches: each gets a
  /// native tag as it is stored (commits.md §5.1).
  tag_history: HashSet<String>,
  /// The native tag of each tag this import wrote one for.
  tags: HashMap<String, NativeId>,
  /// The native tags of the store an import adds to, by the preserved tag
  /// each derives from: read once, when one is first asked for.
  held_tags: Option<HashMap<NativeId, NativeId>>,
  /// The note blobs this import reads, which the fact log (`facts`) reads
  /// again: their Git IDs, known before they are stored.
  note_blobs_wanted: HashSet<String>,
  /// Their bytes, kept as each is stored.
  note_blobs: HashMap<String, Vec<u8>>,
  imported: Imported,
  /// The current heads of the store an import adds to, and its current
  /// view: what its fact-log heads and the import operation's parents come
  /// from (operations.md §4.2). `None` for a new store.
  current: Option<(Vec<NativeId>, View)>,
  /// The native form of each preserved commit and tag this import derived
  /// one for, by the preserved object's ID.
  formed: HashMap<NativeId, NativeId>,
  /// The first lookup of the existing store that failed. The writer read
  /// that store whole, with every check, when it opened, so only the file
  /// system can fail one; the import then fails before it finishes.
  failed: RefCell<Option<StoreError>>,
}

/// What import's walk puts in order (storage.md §3.2): the commits, tags and
/// trees, each with its path, then the blobs.
struct Walk {
  metadata: Vec<(String, Vec<u8>)>,
  content: Vec<String>,
  /// Each blob of at least 1 MiB that a commit introduces: the commit, and
  /// the blob's path (§3.2), which find its base (§5.1).
  introduced: HashMap<String, (String, Vec<u8>)>,
}

/// Imports `source` into a new native repository at `destination`, which
/// must not exist or be empty, or into the native repository there. A source
/// that cannot be imported exactly is refused before anything is written; on
/// any later failure nothing is left that import created, and an existing
/// repository is as it was.
pub fn import(source: &str, destination: &Path) -> GitResult<Imported> {
  import_with(source, destination, Options::default())
}

/// `import`, run as `options` say.
pub fn import_with(source: &str, destination: &Path, options: Options) -> GitResult<Imported> {
  let measure = |store: &mut StoreWriter| {
    if options.measure_written_deltas {
      store.measure_written_deltas();
    }
  };
  let mut phases = Phases::start();
  let source = git::Source::open(source)?;
  let algorithm = GitAlgorithm::from_name(&source.format).ok_or_else(|| {
    GitError::new(
      "unsupported-repository-shape",
      format!(
        "{} uses the object format {}, which this build does not import",
        source.path, source.format
      ),
    )
  })?;
  // Every ref must name an object the source holds, before anything is
  // written (#330).
  let mut refs = source.refs()?;
  refs.sort_by(|a, b| a.name.cmp(&b.name));
  source.refuse_unheld(&refs)?;
  phases.end("source");
  if destination.join(".cst").join("format").is_file() {
    let mut store = StoreWriter::open(destination, algorithm).map_err(store_error)?;
    measure(&mut store);
    let written = write(&source, algorithm, &mut store, refs, &mut phases)?;
    let mut imported = finish(store, written)?;
    imported.added = true;
    phases.close(&mut imported);
    return Ok(imported);
  }
  let existed = destination.exists();
  let mut store = StoreWriter::create(destination, algorithm).map_err(store_error)?;
  measure(&mut store);
  let result = write(&source, algorithm, &mut store, refs, &mut phases).and_then(|written| finish(store, written));
  if result.is_err() {
    let _ = if existed {
      std::fs::remove_dir_all(destination.join(".cst-import"))
    } else {
      std::fs::remove_dir_all(destination)
    };
  }
  result.map(|mut imported| {
    phases.close(&mut imported);
    imported
  })
}

/// The test hook `CAUSET_TEST_IMPORT_WITHOUT_HISTORY=1`: the import writes
/// no native history, only N1's objects, which is what N1's storage gate
/// measures on a real repository (ADR-0044 item 2, #437). Native commits and
/// tags, facts and the fact log all stay out under it. Nothing outside the
/// suites sets it.
fn without_history() -> bool {
  causet_engine::environment::test_hook("CAUSET_TEST_IMPORT_WITHOUT_HISTORY").as_deref() == Some("1")
}

/// What `write` leaves for `finish`: the counts, the snapshot, and the
/// import operation it stored with the heads it replaces, which an import
/// without native history has none of.
struct Written {
  imported: Imported,
  snapshot: Snapshot,
  operation: Option<(NativeId, Vec<NativeId>)>,
}

/// Finishes `store` with the snapshot, and makes the import operation the
/// head in place of its parents: import's last step (operations.md §4.2).
/// The held files' sizes are read first: they have only grown until now,
/// and finishing removes them.
fn finish(store: StoreWriter, written: Written) -> GitResult<Imported> {
  let Written { mut imported, snapshot, operation } = written;
  imported.cost.held_metadata = store.held_metadata();
  imported.cost.held_objects = store.held_objects();
  imported.cost.deltas = store.delta_account().clone();
  match &operation {
    Some((head, parents)) => store.finish_with_head(&snapshot, head, parents),
    None => store.finish(&snapshot),
  }
  .map_err(store_error)?;
  imported.snapshot = Some(NativeId::of(Type::Snapshot, &snapshot.encode()));
  Ok(imported)
}

/// A store's current heads and its current view (operations.md §3.2), which
/// every command reads and import adds to: one head's view, or the merge of
/// several (§3.3), which the next operation names them all as parents of. A
/// store imported before the operation log, which has no current view, is
/// refused.
pub fn current_view(store: &Store) -> GitResult<(Vec<NativeId>, View)> {
  op_log::current(store).map_err(store_error)?.into_view().ok_or_else(|| {
    GitError::new(
      "precondition-not-met",
      format!(
        "{} was imported by an earlier build, before native repositories kept an operation log, so it has no current view to read or add to. Import the Git repository again into a new directory (native formats promise no compatibility yet, ADR-0042).",
        store.root.display()
      ),
    )
  })
}

/// Writes the history `refs` reach, the source's refs in byte order of
/// name, into `store`, with the import operation last.
fn write(
  source: &git::Source,
  algorithm: GitAlgorithm,
  store: &mut StoreWriter,
  refs: Vec<git::Listed>,
  phases: &mut Phases,
) -> GitResult<Written> {
  // The walk starts from the objects the refs that are not symbolic name, in
  // byte order of ref name, then from what only other worktrees' `HEAD`
  // names, which the snapshot does not record (objects.md §6, §9), in byte
  // order of Git ID.
  let mut tips: Vec<String> = Vec::new();
  let mut listed: HashSet<String> = HashSet::new();
  for id in refs
    .iter()
    .filter(|entry| entry.symbolic.is_none())
    .filter_map(|entry| entry.id.as_ref())
  {
    if listed.insert(id.clone()) {
      tips.push(id.clone());
    }
  }
  let mut others: Vec<String> = source
    .all_tips()?
    .into_iter()
    .filter(|id| !listed.contains(id))
    .collect();
  others.sort();
  others.dedup();
  tips.extend(others);
  // History the store holds already is not walked again: Git is asked for
  // no commit that its current refs reach and the source still holds.
  let except = match store.existing() {
    Some(existing) => source.holding(&held_tips(existing, algorithm)?)?,
    None => Vec::new(),
  };
  // Without native history there is no operation log to add to.
  let current = match store.existing() {
    Some(existing) if !without_history() => Some(current_view(existing)?),
    _ => None,
  };
  let mut importer = Importer {
    source,
    algorithm,
    store,
    types: HashMap::new(),
    sizes: HashMap::new(),
    held_at: HashMap::new(),
    parents: HashMap::new(),
    native: HashMap::new(),
    history: HashSet::new(),
    commits: HashMap::new(),
    held_commits: None,
    tag_history: HashSet::new(),
    tags: HashMap::new(),
    held_tags: None,
    note_blobs_wanted: HashSet::new(),
    note_blobs: HashMap::new(),
    git: HashMap::new(),
    imported: Imported {
      algorithm: algorithm.name(),
      ..Imported::default()
    },
    current,
    formed: HashMap::new(),
    failed: RefCell::new(None),
  };
  phases.end("open");
  importer.reach(&tips, &except)?;
  phases.end("reach");
  let walk = importer.walk(&tips);
  let bases = importer.bases(&walk);
  phases.end("walk");
  // An object the walk could not read back is the reason, not the objects
  // it then left out.
  if let Some(error) = importer.failed.take() {
    return Err(store_error(error));
  }
  if walk.metadata.len() + walk.content.len() != importer.types.len() {
    return Err(GitError::new(
      "internal-invariant",
      format!(
        "import's walk left {} of the {} objects it read",
        walk.metadata.len() + walk.content.len(),
        importer.types.len()
      ),
    ));
  }
  let notes = importer.notes_history(&refs)?;
  if let Some(notes) = &notes {
    importer.note_blobs_wanted = notes.blobs();
  }
  let local = importer.local_sources(&refs);
  if let Some(local) = &local {
    importer.note_blobs_wanted.extend(local.blobs());
  }
  importer.content(&walk.content, &bases)?;
  phases.end("content");
  // The commits records name are roots too (facts.md §5.5), so they get
  // native commits before the facts that name them are written.
  let mut roots = match &notes {
    Some(notes) => importer.fact_roots(notes)?,
    None => Vec::new(),
  };
  if let Some(local) = &local {
    roots.extend(importer.local_roots(local));
  }
  let (held, held_tags) = importer.history(&refs, roots)?;
  importer.derive_held(held)?;
  importer.derive_held_tags(held_tags)?;
  for (id, path) in &walk.metadata {
    importer.metadata(id, path)?;
  }
  phases.end("metadata");
  let notes_entry = match &notes {
    Some(notes) => importer.fact_log(notes)?,
    None => None,
  };
  let local_entry = match &local {
    Some(local) => importer.local_chain(local)?,
    None => None,
  };
  if notes.is_some() || local_entry.is_some() {
    phases.end("facts");
  }
  let mut recorded = Vec::with_capacity(refs.len());
  for listed in refs {
    let target = match (listed.symbolic, &listed.id) {
      (Some(name), _) => {
        importer.imported.symbolic += 1;
        RefTarget::Symbolic(name)
      }
      (None, Some(id)) => RefTarget::Direct(importer.native_of(id).ok_or_else(|| {
        // A lookup of the existing store that failed is the reason.
        if let Some(error) = importer.failed.take() {
          return store_error(error);
        }
        GitError::new(
          "internal-invariant",
          format!("the ref target {id} was not imported"),
        )
      })?),
      (None, None) => {
        return Err(GitError::new(
          "git-response-malformed",
          format!(
            "git listed the ref {} as neither symbolic nor naming an object",
            String::from_utf8_lossy(&listed.name)
          ),
        ));
      }
    };
    recorded.push(Ref {
      name: listed.name,
      target,
    });
  }
  if let Some(error) = importer.failed.take() {
    return Err(store_error(error));
  }
  let snapshot = Snapshot::new(algorithm, recorded).map_err(|what| {
    GitError::new(
      "git-response-malformed",
      format!("git listed refs that make no snapshot: {what}"),
    )
  })?;
  importer.imported.refs = snapshot.refs.len();
  importer.imported.head = match head(&snapshot) {
    Some(id) => Some(importer.named_form(&id)?),
    None => None,
  };
  let operation = if without_history() { None } else { importer.operation(&snapshot, notes_entry, local_entry)? };
  Ok(Written { imported: importer.imported, snapshot, operation })
}

impl Importer<'_> {
  /// Stores the import operation (operations.md §4.2): the snapshot's names;
  /// the notes ref's entry as the shared chain's head, as the Git-backed
  /// reader reads the ref's tip alone, so a rewritten notes ref leaves no
  /// earlier tip's facts current, or, when the view holds facts recorded
  /// natively, the entry that carries them onto it (`carried`), stored only
  /// when the operation is; and the local chain's head: the
  /// entry this import wrote, whose parents are the view's local heads, or
  /// those heads unchanged. No actor, no time, the command `import`, and the
  /// current heads as its parents. Its ID and its parents; `None` when it
  /// would leave the current view as it is, so that an import that finds
  /// nothing new adds nothing (storage.md §4.2).
  fn operation(
    &mut self,
    snapshot: &Snapshot,
    notes_entry: Option<facts::NotesChain>,
    local_entry: Option<NativeId>,
  ) -> GitResult<Option<(NativeId, Vec<NativeId>)>> {
    let names = names::from_snapshot(snapshot, |id| self.named_form(id))?;
    // The facts recorded natively outlive the import, carried onto the
    // notes ref's entry by one more, which is then the shared head.
    let carried = self.carried(notes_entry.as_ref())?;
    let shared: Vec<NativeId> = match &carried {
      Some(entry) => vec![entry.id()],
      None => notes_entry.map(|chain| chain.tip).into_iter().collect(),
    };
    // Every current head is a parent, whatever the local chain does.
    let parents: Vec<NativeId> = self.current.as_ref().map_or_else(Vec::new, |(heads, _)| heads.clone());
    let local = match (&self.current, local_entry) {
      (_, Some(entry)) => vec![entry],
      (None, None) => Vec::new(),
      (Some((_, view)), None) => view.local.clone(),
    };
    let view = View { shared, local, names };
    if self.current.as_ref().is_some_and(|(_, current)| *current == view) {
      return Ok(None);
    }
    if let Some(entry) = carried {
      self.store.put_metadata(Type::FactLogEntry, &entry.encode()).map_err(store_error)?;
    }
    let operation = Operation::import(parents.clone(), view);
    let id = self.store.put_metadata(Type::Operation, &operation.encode()).map_err(store_error)?;
    Ok(Some((id, parents)))
  }
}

/// The Git IDs of the objects an existing store's current refs name.
fn held_tips(store: &Store, algorithm: GitAlgorithm) -> GitResult<Vec<String>> {
  let snapshot = store.refs().map_err(store_error)?;
  let mut tips: Vec<String> = Vec::new();
  for entry in &snapshot.refs {
    if let RefTarget::Direct(id) = &entry.target
      && let Some(digest) = store.git(algorithm, id).map_err(store_error)?
    {
      tips.push(hex(&digest));
    }
  }
  tips.sort();
  tips.dedup();
  Ok(tips)
}

/// The object `HEAD` resolves to, following symbolic refs within the
/// snapshot; `None` when it is unborn.
fn head(snapshot: &Snapshot) -> Option<NativeId> {
  let mut name: &[u8] = b"HEAD";
  for _ in 0..=snapshot.refs.len() {
    let found = snapshot.refs.iter().find(|entry| entry.name == name)?;
    match &found.target {
      RefTarget::Direct(id) => return Some(*id),
      RefTarget::Symbolic(target) => name = target,
    }
  }
  None
}

fn digest(id: &str) -> GitResult<Vec<u8>> {
  unhex(id).ok_or_else(|| {
    GitError::new(
      "git-response-malformed",
      format!("git printed the object ID {id}, which is not hex"),
    )
  })
}

/// What a commit or tag is built on, as Git's parser reads it: its first
/// line's ID (`header_ids`), a commit's tree or a tag's object. A commit's
/// parents come from its ancestry instead.
fn built_on(algorithm: GitAlgorithm, kind: GitKind, raw: &[u8]) -> Option<String> {
  header_ids(algorithm, kind, raw)
    .into_iter()
    .find(|id| id.first)
    .map(|id| hex(&id.digest))
}

/// A tree entry's path, below the tree at `path`.
fn below(path: &[u8], name: &[u8]) -> Vec<u8> {
  if path.is_empty() {
    return name.to_vec();
  }
  [path, b"/", name].concat()
}

impl Importer<'_> {
  /// The native object the store held already for a Git ID.
  fn held(&self, id: &str) -> Option<NativeId> {
    self.found(self.store.existing()?.native(self.algorithm, &unhex(id)?))
  }

  /// The Git bytes of a commit, tag or tree this import read, from the file
  /// they are held in. A failure to read them back is kept for the import to
  /// report.
  fn body(&self, id: &str) -> Option<Vec<u8>> {
    let held = *self.held_at.get(id)?;
    self.found(self.store.read_held_object(held).map(Some))
  }

  /// A lookup of the existing store, or of what it holds for this import,
  /// its failure kept for the import to report.
  fn found<T>(&self, lookup: Result<Option<T>, StoreError>) -> Option<T> {
    lookup.unwrap_or_else(|error| {
      self.failed.borrow_mut().get_or_insert(error);
      None
    })
  }

  fn native_of(&self, id: &str) -> Option<NativeId> {
    self.native.get(id).copied().or_else(|| self.held(id))
  }

  /// A Git object's type: as the source gave it, or for one the store held
  /// already, as its native object records it.
  fn git_type(&self, id: &str) -> Option<&str> {
    if let Some(kind) = self.types.get(id) {
      return Some(kind);
    }
    let store = self.store.existing()?;
    let native = self.held(id)?;
    Some(match self.found(store.held(&native))? {
      Type::Content => "blob",
      Type::Tree => "tree",
      Type::Preserved => {
        let read = store.read(&native).ok()?;
        match Preserved::decode(&read.body).ok()?.kind {
          GitKind::Commit => "commit",
          GitKind::Tag => "tag",
          GitKind::Tree => "tree",
        }
      }
      Type::Snapshot
      | Type::Annotation
      | Type::NativeCommit
      | Type::NativeTag
      | Type::Fact
      | Type::FactLogEntry
      | Type::Operation => return None,
    })
  }

  /// Reads every object the tips reach that the store does not hold
  /// already, in rounds: each round reads the objects named so far and not
  /// yet read, with the ancestry of each new commit, and names what those
  /// objects name. A blob's bytes are not read here; every other object's
  /// are held in the store writer's file as they are read.
  fn reach(&mut self, tips: &[String], except: &[String]) -> GitResult<()> {
    let source = self.source;
    let mut seen: HashSet<String> = HashSet::new();
    let mut pending: Vec<String> = tips
      .iter()
      .filter(|id| seen.insert((*id).clone()) && self.held(id).is_none())
      .cloned()
      .collect();
    while !pending.is_empty() {
      let types = source.types(&pending)?;
      let commits: Vec<String> = pending
        .iter()
        .zip(&types)
        .filter(|(_, (kind, _))| kind == "commit")
        .map(|(id, _)| id.clone())
        .collect();
      let mut round: Vec<(String, String, u64)> = pending
        .drain(..)
        .zip(types)
        .map(|(id, (kind, size))| (id, kind, size))
        .collect();
      let mut ancestors: Vec<String> = Vec::new();
      for (commit, parents) in source.commits(&commits, except)? {
        if seen.insert(commit.clone()) && self.held(&commit).is_none() {
          ancestors.push(commit.clone());
        }
        self.parents.entry(commit).or_insert(parents);
      }
      for (id, (kind, size)) in ancestors.iter().zip(source.types(&ancestors)?) {
        round.push((id.clone(), kind, size));
      }
      let mut ids = Vec::new();
      let mut sizes = Vec::new();
      for (id, kind, size) in round {
        if !matches!(kind.as_str(), "blob" | "tree" | "commit" | "tag") {
          return Err(GitError::new(
            "git-response-malformed",
            format!("git named {id} an object of type {kind}"),
          ));
        }
        if kind != "blob" {
          ids.push(id.clone());
          sizes.push(size);
        }
        self.sizes.insert(id.clone(), size);
        self.types.insert(id, kind);
      }
      // Only what no earlier object named: a round's trees name tens of
      // millions of entries on a large history, most of them seen (#347).
      // Whether the store holds one already is asked once the round is read.
      let mut named = Vec::new();
      let mut name = |id: String| {
        if seen.insert(id.clone()) {
          named.push(id);
        }
      };
      let algorithm = self.algorithm;
      let store = &mut *self.store;
      let held_at = &mut self.held_at;
      source.contents(&ids, &sizes, &mut |id, kind, body| {
        match kind {
          "tree" => {
            for entry in parse_git_tree(&body, algorithm).unwrap_or_default() {
              if followed(&entry.mode) {
                name(hex(&entry.digest));
              }
            }
          }
          "commit" => built_on(algorithm, GitKind::Commit, &body).into_iter().for_each(&mut name),
          "tag" => built_on(algorithm, GitKind::Tag, &body).into_iter().for_each(&mut name),
          _ => {
            return Err(GitError::new(
              "git-response-malformed",
              format!("git printed {id} as an object of type {kind}"),
            ));
          }
        }
        held_at.insert(id.to_string(), store.hold_object(&body).map_err(store_error)?);
        Ok(())
      })?;
      pending = named.into_iter().filter(|id| self.held(id).is_none()).collect();
    }
    Ok(())
  }

  /// What an object names, in the order the walk follows it, each with the
  /// path it is reached at and the commit whose tree it is reached through: a
  /// commit's parents, as Git parses them, then its tree; a tag's object; a
  /// tree's entries Git follows, as stored. Only what this import reads.
  fn names(&self, id: &str, path: &[u8], commit: Option<&str>) -> Vec<(String, Vec<u8>, Option<String>)> {
    // A blob is not held, so it has no body here.
    let body = self.body(id);
    let raw = body.as_deref().unwrap_or_default();
    let named: Vec<(String, Vec<u8>, Option<String>)> = match self.types[id].as_str() {
      "commit" => self
        .parents
        .get(id)
        .into_iter()
        .flatten()
        .map(|parent| (parent.clone(), Vec::new(), None))
        .chain(built_on(self.algorithm, GitKind::Commit, raw).map(|tree| (tree, Vec::new(), Some(id.to_string()))))
        .collect(),
      "tag" => built_on(self.algorithm, GitKind::Tag, raw)
        .map(|target| (target, Vec::new(), None))
        .into_iter()
        .collect(),
      "tree" => parse_git_tree(raw, self.algorithm)
        .unwrap_or_default()
        .into_iter()
        .filter(|entry| followed(&entry.mode))
        .map(|entry| (hex(&entry.digest), below(path, &entry.name), commit.map(str::to_string)))
        .collect(),
      _ => Vec::new(),
    };
    named
      .into_iter()
      .filter(|(named, _, _)| self.types.contains_key(named))
      .collect()
  }

  /// Import's walk (storage.md §3.2): depth first from the tips, each object
  /// after everything it names. Commits, tags and trees are in the order the
  /// walk leaves them, each with the path it is first reached at, which the
  /// store orders trees by; blobs are grouped by the path each is first reached
  /// at, the paths in the order the walk first reaches a blob at them, and
  /// within a path in the walk's order, so a path's versions are adjacent,
  /// oldest first.
  fn walk(&self, tips: &[String]) -> Walk {
    enum Step {
      Enter(String, Vec<u8>, Option<String>),
      Leave(String, Vec<u8>, Option<String>),
    }
    let mut visited: HashSet<String> = HashSet::new();
    let mut paths: HashMap<Vec<u8>, usize> = HashMap::new();
    let mut content: Vec<(usize, usize, String)> = Vec::new();
    let mut metadata = Vec::new();
    let mut introduced = HashMap::new();
    let mut steps: Vec<Step> = tips
      .iter()
      .rev()
      .map(|id| Step::Enter(id.clone(), Vec::new(), None))
      .collect();
    while let Some(step) = steps.pop() {
      match step {
        Step::Enter(id, path, commit) => {
          if !self.types.contains_key(&id) || !visited.insert(id.clone()) {
            continue;
          }
          let named = self.names(&id, &path, commit.as_deref());
          steps.push(Step::Leave(id, path, commit));
          steps.extend(
            named
              .into_iter()
              .rev()
              .map(|(named, path, commit)| Step::Enter(named, path, commit)),
          );
        }
        Step::Leave(id, path, commit) => {
          if self.types[&id] == "blob" {
            if let Some(commit) = commit
              && self.sizes[&id] >= delta::SMALLEST as u64
            {
              introduced.insert(id.clone(), (commit, path.clone()));
            }
            let next = paths.len();
            let rank = *paths.entry(path).or_insert(next);
            content.push((rank, content.len(), id));
          } else {
            metadata.push((id, path));
          }
        }
      }
    }
    content.sort();
    Walk {
      metadata,
      content: content.into_iter().map(|(_, _, id)| id).collect(),
      introduced,
    }
  }

  /// Each large blob's base (storage.md §5.1): the blob its path held in the
  /// first parent of the commit that introduced it, when that is a blob
  /// other than itself.
  fn bases(&self, walk: &Walk) -> HashMap<String, String> {
    let mut bases = HashMap::new();
    for (id, (commit, path)) in &walk.introduced {
      let Some(parent) = self.parents.get(commit).and_then(|parents| parents.first()) else {
        continue;
      };
      if let Some(base) = self.blob_at(parent, path)
        && base != *id
      {
        bases.insert(id.clone(), base);
      }
    }
    bases
  }

  /// The blob a commit's tree holds at `path` (storage.md §5.1): each part
  /// of the path the first entry of its name, every part but the last a
  /// tree, the last a file or symbolic link. From what this import read or
  /// what the store held already.
  fn blob_at(&self, commit: &str, path: &[u8]) -> Option<String> {
    let mut tree = self.built_on_of(commit, GitKind::Commit)?;
    let mut names = path.split(|&byte| byte == b'/').peekable();
    while let Some(name) = names.next() {
      let (mode, id) = self
        .entries(&tree)?
        .into_iter()
        .find(|(entry, _, _)| entry == name)
        .map(|(_, mode, id)| (mode, id))?;
      let class = mode? & 0o170000;
      if names.peek().is_some() {
        if class != 0o040000 {
          return None;
        }
        tree = id;
      } else {
        return (matches!(class, 0o100000 | 0o120000) && self.git_type(&id) == Some("blob")).then_some(id);
      }
    }
    None
  }

  /// What a commit or tag this import read, or the store held, is built on.
  fn built_on_of(&self, id: &str, kind: GitKind) -> Option<String> {
    if self.held_at.contains_key(id) {
      return built_on(self.algorithm, kind, &self.body(id)?);
    }
    let store = self.store.existing()?;
    let preserved = Preserved::decode(&store.read(&self.held(id)?).ok()?.body).ok()?;
    (preserved.kind == kind).then(|| built_on(self.algorithm, kind, &preserved.payload))?
  }

  /// A tree's entries, each with its name, its mode as Git reads it and its
  /// Git ID, from what this import read or what the store held already. A
  /// mode Git cannot read is `None`, so the entry still has its place.
  fn entries(&self, id: &str) -> Option<Vec<(Vec<u8>, Option<u32>, String)>> {
    let git = |raw: &[u8]| {
      parse_git_tree(raw, self.algorithm).map(|records| {
        records
          .into_iter()
          .map(|record| (record.name, git_mode(&record.mode), hex(&record.digest)))
          .collect()
      })
    };
    if self.held_at.contains_key(id) {
      return git(&self.body(id)?);
    }
    let store = self.store.existing()?;
    let native = self.held(id)?;
    let body = store.read(&native).ok()?.body;
    match self.found(store.held(&native))? {
      Type::Tree => {
        Tree::decode(&body).ok()?.entries.into_iter().map(|entry| {
          let target = match &entry.target {
            Target::Native(target) => hex(&self.found(store.git(self.algorithm, target))?),
            Target::Git(target) => target.hex(),
          };
          Some((entry.name, git_mode(entry.kind.git_mode()), target))
        }).collect()
      }
      Type::Preserved => {
        let preserved = Preserved::decode(&body).ok()?;
        (preserved.kind == GitKind::Tree).then(|| git(&preserved.payload))?
      }
      _ => None,
    }
  }

  /// Reads the blobs in the walk's order and stores each as content, a large
  /// one against its base when the store holds the base present by then
  /// (§5.1). Only the blob stored last is kept in memory, since a version's
  /// base is most often the version before it; any other base is read again.
  fn content(&mut self, ids: &[String], bases: &HashMap<String, String>) -> GitResult<()> {
    let source = self.source;
    let sizes: Vec<u64> = ids.iter().map(|id| self.sizes[id]).collect();
    let wanted: HashSet<&str> = bases.values().map(String::as_str).collect();
    let mut last: Option<(String, Vec<u8>)> = None;
    source.contents(ids, &sizes, &mut |id, kind, body| {
      if kind != "blob" {
        return Err(GitError::new(
          "git-response-malformed",
          format!("git printed {id} as an object of type {kind}"),
        ));
      }
      let base = match bases.get(id) {
        Some(base) => self.base(base, last.as_ref())?,
        None => None,
      };
      let native = self
        .store
        .put_version(&body, base.as_ref().map(|(id, bytes)| Base { id: *id, bytes }))
        .map_err(store_error)?;
      drop(base);
      self.record(id, native)?;
      self.imported.blobs += 1;
      if self.note_blobs_wanted.contains(id) {
        self.note_blobs.insert(id.to_string(), body.clone());
      }
      if wanted.contains(id) {
        last = Some((id.to_string(), body));
      }
      Ok(())
    })
  }

  /// A base's native ID and bytes: the blob stored last, a blob of this
  /// import read again from Git, or content the store held already. Whether
  /// the store holds it present yet is the store's to decide (§5.1).
  fn base<'k>(
    &self,
    base: &str,
    last: Option<&'k (String, Vec<u8>)>,
  ) -> GitResult<Option<(NativeId, Cow<'k, [u8]>)>> {
    if let Some((id, bytes)) = last.filter(|(id, _)| id == base) {
      return Ok(self.native.get(id).map(|native| (*native, Cow::Borrowed(bytes.as_slice()))));
    }
    if let Some(size) = self.sizes.get(base) {
      let mut read = None;
      self.source.contents(&[base.to_string()], &[*size], &mut |_, kind, body| {
        if kind == "blob" {
          read = Some(body);
        }
        Ok(())
      })?;
      return Ok(read.map(|bytes| (NativeId::of(Type::Content, &bytes), Cow::Owned(bytes))));
    }
    let (Some(store), Some(id)) = (self.store.existing(), self.held(base)) else {
      return Ok(None);
    };
    match store.read(&id) {
      Ok(read) => Ok(Some((id, Cow::Owned(read.body)))),
      Err(StoreError::Absent(_)) => Ok(None),
      Err(error) => Err(store_error(error)),
    }
  }

  /// Stores a commit, tag or tree reached at `path`. Everything a tree names
  /// is stored already, since the walk leaves an object after what it names.
  fn metadata(&mut self, id: &str, path: &[u8]) -> GitResult<()> {
    let held = self.held_at.remove(id).ok_or_else(|| {
      GitError::new(
        "git-response-malformed",
        format!("git did not print the object {id}"),
      )
    })?;
    let payload = self.store.read_held_object(held).map_err(store_error)?;
    let native = match self.types[id].as_str() {
      "tree" => match self.canonical(&payload) {
        Some(tree) => {
          self.imported.trees += 1;
          self.store.put_tree(&tree, path).map_err(store_error)?
        }
        None => {
          self.imported.preserved_trees += 1;
          self.preserved(GitKind::Tree, payload, path)?
        }
      },
      "commit" => {
        self.imported.commits += 1;
        let preserved = Preserved {
          algorithm: self.algorithm,
          kind: GitKind::Commit,
          payload,
        };
        let native = self.store.put_preserved(&preserved, path).map_err(store_error)?;
        if self.history.contains(id) {
          self.native_commit(id, native, &preserved.payload)?;
        }
        native
      }
      _ => {
        self.imported.tags += 1;
        let native = self.preserved(GitKind::Tag, payload.clone(), path)?;
        if self.tag_history.contains(id) {
          self.native_tag(id, native, &payload)?;
        }
        native
      }
    };
    self.record(id, native)
  }

  /// Finds the commits and annotated tags a name reaches (commits.md §5.1):
  /// every commit and tag the refs under `refs/heads/`, `refs/tags/` and
  /// `refs/remotes/` lead to, through tags to what they name and from
  /// commits to their parents. What only another ref reaches, such as the
  /// notes' carrier commits, gets none. Those this import reads go in
  /// `history` and `tag_history`, to be derived as they are stored.
  /// Reachability decides, not the import that stored an object, so the
  /// walk continues into history the store held already: it returns the
  /// held commits and tags that have no native form yet, as an import of a
  /// carrier alone, or one before native history, left them. A held commit
  /// with one already ends the walk, since its ancestors have theirs.
  ///
  /// `roots` are the objects the records name (facts.md §5.5): each commit
  /// or tag among them is reached as a name's is.
  ///
  /// Under `without_history` it finds none, so the import writes no native
  /// history, only N1's objects.
  fn history(&mut self, refs: &[git::Listed], roots: Vec<String>) -> GitResult<(Vec<String>, Vec<String>)> {
    const NAMES: [&[u8]; 3] = [b"refs/heads/", b"refs/tags/", b"refs/remotes/"];
    if without_history() {
      return Ok((Vec::new(), Vec::new()));
    }
    let mut pending: Vec<String> = refs
      .iter()
      .filter(|entry| entry.symbolic.is_none() && NAMES.iter().any(|prefix| entry.name.starts_with(prefix)))
      .filter_map(|entry| entry.id.clone())
      .chain(roots)
      .collect();
    let mut seen = HashSet::new();
    let mut held = Vec::new();
    let mut held_tags = Vec::new();
    while let Some(id) = pending.pop() {
      if !seen.insert(id.clone()) {
        continue;
      }
      match self.types.get(&id).map(String::as_str) {
        Some("tag") => {
          pending.extend(self.built_on_of(&id, GitKind::Tag));
          self.tag_history.insert(id);
        }
        Some("commit") => {
          pending.extend(self.parents.get(&id).into_iter().flatten().cloned());
          self.history.insert(id);
        }
        Some(_) => {}
        None => {
          let Some(kept) = self.held_preserved(&id)? else {
            continue;
          };
          match kept.1.kind {
            GitKind::Tag => {
              pending.extend(self.built_on_of(&id, GitKind::Tag));
              if self.held_tag(&kept.0)?.is_none() {
                held_tags.push(id);
              }
            }
            GitKind::Commit if self.held_commit(&kept.0)?.is_none() => {
              pending.extend(
                kept
                  .1
                  .header_ids()
                  .into_iter()
                  .filter(|header| !header.first)
                  .map(|header| hex(&header.digest)),
              );
              held.push(id);
            }
            _ => {}
          }
        }
      }
    }
    Ok((held, held_tags))
  }

  /// The preserved object the store held already for a Git ID, with its ID.
  fn held_preserved(&self, id: &str) -> GitResult<Option<(NativeId, Preserved)>> {
    let (Some(store), Some(native)) = (self.store.existing(), self.held(id)) else {
      return Ok(None);
    };
    if store.held(&native).map_err(store_error)? != Some(Type::Preserved) {
      return Ok(None);
    }
    let body = store.read(&native).map_err(store_error)?.body;
    let kept = Preserved::decode(&body)
      .map_err(|why| GitError::new("store-corrupt", format!("the preserved object {native} is corrupt: {why}")))?;
    Ok(Some((native, kept)))
  }

  /// Derives the native commits of held commits that have none, each after
  /// its parents. Their preserved commits are in an earlier container, so
  /// they come first among this import's commits.
  fn derive_held(&mut self, mut remaining: Vec<String>) -> GitResult<()> {
    while !remaining.is_empty() {
      let before = remaining.len();
      let mut later = Vec::new();
      for id in remaining {
        let (preserved, kept) = self.held_preserved(&id)?.ok_or_else(|| self.lost(&id))?;
        let ready = kept.header_ids().iter().filter(|header| !header.first).all(|header| {
          let parent = hex(&header.digest);
          self.commits.contains_key(&parent)
            || self
              .held(&parent)
              .and_then(|native| self.held_commits.as_ref()?.get(&native).copied())
              .is_some()
        });
        if ready {
          self.native_commit(&id, preserved, &kept.payload)?;
        } else {
          later.push(id);
        }
      }
      if later.len() == before {
        return Err(GitError::new(
          "internal-invariant",
          format!("the held commits {} wait on one another", later.join(", ")),
        ));
      }
      remaining = later;
    }
    Ok(())
  }

  /// Derives and stores the native commit of the commit `id`, whose
  /// preserved commit is `preserved` (commits.md §5.2), straight after it. A
  /// commit Git's `log` cannot read either is refused, naming it.
  fn native_commit(&mut self, id: &str, preserved: NativeId, payload: &[u8]) -> GitResult<()> {
    let refused = |what: String| {
      GitError::new(
        "unsupported-repository-shape",
        format!("the commit {id} {what}, which Git's log cannot read either, so it cannot be imported as native history"),
      )
    };
    let headers = header_ids(self.algorithm, GitKind::Commit, payload);
    let tree = headers
      .iter()
      .find(|header| header.first)
      .map(|header| hex(&header.digest))
      .ok_or_else(|| refused("names no tree on its first line".into()))?;
    if self.git_type(&tree) != Some("tree") {
      return Err(refused(format!("names {tree} as its tree, which is not a tree")));
    }
    let tree = self.native_of(&tree).ok_or_else(|| self.lost(&tree))?;
    let mut parents = Vec::new();
    for parent in headers.iter().filter(|header| !header.first).map(|header| hex(&header.digest)) {
      if self.git_type(&parent) != Some("commit") {
        return Err(refused(format!("names {parent} as a parent, which is not a commit")));
      }
      parents.push(self.commit_of(&parent)?);
    }
    let commit = derive(payload, preserved, tree, parents);
    let native = self.store.put_native_commit(&commit.encode()).map_err(store_error)?;
    self.commits.insert(id.to_string(), native);
    self.formed.insert(preserved, native);
    Ok(())
  }

  /// Derives the native tags of held tags that have none, each after the
  /// tag it names, when it names one. Like held commits', their preserved
  /// tags are in an earlier container.
  fn derive_held_tags(&mut self, mut remaining: Vec<String>) -> GitResult<()> {
    while !remaining.is_empty() {
      let before = remaining.len();
      let mut later = Vec::new();
      for id in remaining {
        let (preserved, kept) = self.held_preserved(&id)?.ok_or_else(|| self.lost(&id))?;
        let target = built_on(self.algorithm, GitKind::Tag, &kept.payload);
        if target.as_deref().is_some_and(|target| self.waits_on_tag(target)) {
          later.push(id);
        } else {
          self.native_tag(&id, preserved, &kept.payload)?;
        }
      }
      if later.len() == before {
        return Err(GitError::new(
          "internal-invariant",
          format!("the held tags {} wait on one another", later.join(", ")),
        ));
      }
      remaining = later;
    }
    Ok(())
  }

  /// Whether a tag's target is a tag that has no native tag yet.
  fn waits_on_tag(&mut self, target: &str) -> bool {
    if self.git_type(target) != Some("tag") || self.tags.contains_key(target) {
      return false;
    }
    match self.held(target) {
      Some(native) => matches!(self.held_tag(&native), Ok(None)),
      None => true,
    }
  }

  /// Derives and stores the native tag of the tag `id`, whose preserved tag
  /// is `preserved` (commits.md §5.4), straight after it. A tag whose first
  /// line names no object is refused, naming it.
  fn native_tag(&mut self, id: &str, preserved: NativeId, payload: &[u8]) -> GitResult<()> {
    let target = built_on(self.algorithm, GitKind::Tag, payload).ok_or_else(|| {
      GitError::new(
        "unsupported-repository-shape",
        format!("the tag {id} names no object on its first line, which Git cannot read either, so it cannot be imported as native history"),
      )
    })?;
    let native = match self.git_type(&target) {
      Some("commit") => self.commit_of(&target)?,
      Some("tag") => self.tag_of(&target)?,
      _ => self.native_of(&target).ok_or_else(|| self.lost(&target))?,
    };
    let derived = tag::derive(payload, preserved, native);
    let native = self.store.put_native_tag(&derived.encode()).map_err(store_error)?;
    self.tags.insert(id.to_string(), native);
    self.formed.insert(preserved, native);
    Ok(())
  }

  /// The ID a name targets for an object a ref names (operations.md §4.1):
  /// a preserved commit's or tag's native form, which this import derived
  /// or the store held already, and otherwise the object itself. A held one
  /// is found where import puts it, straight after its preserved object
  /// (storage.md §3.2), before every native commit or tag is read.
  fn named_form(&mut self, id: &NativeId) -> GitResult<NativeId> {
    if let Some(native) = self.formed.get(id) {
      return Ok(*native);
    }
    let Some(store) = self.store.existing() else {
      return Ok(*id);
    };
    if store.held(id).map_err(store_error)? != Some(Type::Preserved) {
      return Ok(*id);
    }
    let kind = Preserved::decode(&store.read_known(id).map_err(store_error)?.body)
      .map_err(|why| store_error(StoreError::Corrupt(format!("the preserved object {id}: {why}"))))?
      .kind;
    let following = store.following(id).map_err(store_error)?;
    let found = match (kind, following) {
      (GitKind::Commit, Some((next, Type::NativeCommit)))
        if Commit::decode(&store.read_known(&next).map_err(store_error)?.body)
          .is_ok_and(|commit| commit.preserved == Some(*id)) =>
      {
        Some(next)
      }
      (GitKind::Tag, Some((next, Type::NativeTag)))
        if tag::Tag::decode(&store.read_known(&next).map_err(store_error)?.body)
          .is_ok_and(|derived| derived.preserved == Some(*id)) =>
      {
        Some(next)
      }
      (GitKind::Commit, _) => self.held_commit(id)?,
      (GitKind::Tag, _) => self.held_tag(id)?,
      (GitKind::Tree, _) => None,
    };
    Ok(found.unwrap_or(*id))
  }

  /// The native tag of a tag a tag names: one this import wrote, or one the
  /// store held already.
  fn tag_of(&mut self, target: &str) -> GitResult<NativeId> {
    if let Some(native) = self.tags.get(target) {
      return Ok(*native);
    }
    let preserved = self.held(target).ok_or_else(|| self.lost(target))?;
    self.held_tag(&preserved)?.ok_or_else(|| {
      GitError::new(
        "internal-invariant",
        format!("the tag {target}, which a tag a name reaches names, has no native tag"),
      )
    })
  }

  /// The native tag the store held already for a preserved tag. The store's
  /// native tags are read once, when one is first asked for.
  fn held_tag(&mut self, preserved: &NativeId) -> GitResult<Option<NativeId>> {
    if self.held_tags.is_none() {
      let found = match self.store.existing() {
        Some(store) => Tags::read(store).map_err(store_error)?.by_preserved,
        None => HashMap::new(),
      };
      self.held_tags = Some(found);
    }
    Ok(self.held_tags.as_ref().expect("just read").get(preserved).copied())
  }

  /// The native commit of a commit's parent: one this import wrote, or one
  /// the store held already.
  fn commit_of(&mut self, parent: &str) -> GitResult<NativeId> {
    if let Some(native) = self.commits.get(parent) {
      return Ok(*native);
    }
    let preserved = self.held(parent).ok_or_else(|| self.lost(parent))?;
    self.held_commit(&preserved)?.ok_or_else(|| {
      GitError::new(
        "internal-invariant",
        format!("the parent {parent} of a commit a name reaches has no native commit"),
      )
    })
  }

  /// The native commit the store held already for a preserved commit. The
  /// store's native commits are read once, when one is first asked for.
  fn held_commit(&mut self, preserved: &NativeId) -> GitResult<Option<NativeId>> {
    if self.held_commits.is_none() {
      let found = match self.store.existing() {
        Some(store) => Commits::read(store).map_err(store_error)?.by_preserved,
        None => HashMap::new(),
      };
      self.held_commits = Some(found);
    }
    Ok(self.held_commits.as_ref().expect("just read").get(preserved).copied())
  }

  /// An object the walk stored before what names it, and yet has no native
  /// object: a lookup that failed, or a broken invariant.
  fn lost(&self, id: &str) -> GitError {
    match self.failed.take() {
      Some(error) => store_error(error),
      None => GitError::new("internal-invariant", format!("{id} was not imported before what names it")),
    }
  }

  fn preserved(&mut self, kind: GitKind, payload: Vec<u8>, path: &[u8]) -> GitResult<NativeId> {
    let preserved = Preserved {
      algorithm: self.algorithm,
      kind,
      payload,
    };
    self.store.put_preserved(&preserved, path).map_err(store_error)
  }

  fn record(&mut self, id: &str, native: NativeId) -> GitResult<()> {
    let digest = digest(id)?;
    self.native.insert(id.to_string(), native);
    self.git.insert(native, digest.clone());
    self.store.alias(digest, native);
    Ok(())
  }

  /// The native tree a Git tree becomes, or `None` when it is not canonical
  /// (objects.md §4.3). Every tree it names is stored already.
  fn canonical(&self, payload: &[u8]) -> Option<Tree> {
    let records = parse_git_tree(payload, self.algorithm)?;
    let mut entries = Vec::with_capacity(records.len());
    for record in records {
      let kind = Kind::from_git_mode(&record.mode)?;
      let id = hex(&record.digest);
      let target = match kind {
        Kind::Submodule => Target::Git(GitId::new(self.algorithm, record.digest)),
        Kind::Tree if self.git_type(&id) == Some("tree") => Target::Native(self.native_of(&id)?),
        Kind::File | Kind::Executable | Kind::Symlink if self.git_type(&id) == Some("blob") => {
          Target::Native(self.native_of(&id)?)
        }
        _ => return None,
      };
      entries.push(Entry {
        name: record.name,
        kind,
        target,
      });
    }
    let tree = Tree::from_entries(entries).ok()?;
    let git = &self.git;
    let existing = self.store.existing();
    let git_of = |native: &NativeId| {
      git
        .get(native)
        .cloned()
        .or_else(|| existing.and_then(|store| self.found(store.git(self.algorithm, native))))
    };
    (tree.git_encoding(&git_of).as_deref() == Some(payload)).then_some(tree)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn peak_memory_is_told_exactly_where_linux_tells_it() {
    assert_eq!(peak_memory().is_some(), cfg!(target_os = "linux"));
  }
}
