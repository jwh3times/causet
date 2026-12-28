//! Writing causal notes: the notes lock and `appendNote` of `src/notes.js`,
//! and the note and retention carriers of `src/git-carriers.js`.

use crate::envelope::io_failure;
use crate::host;
use causet_engine::errors::{GitError, GitResult};
use causet_engine::locations::{names, ref_family};
use causet_engine::process::{RunOptions, run_git};
use causet_engine::{engine, text};
use causet_model::js::get;
use causet_model::json::{Object, Value, lossy, parse, string, stringify, stringify_pretty};
use causet_model::note::NoteText;
use causet_model::registry::RESOURCE_BOUNDS;
use causet_model::schemas::{canonical_schema, referenced_objects, validate_note_record, within_bound};
use causet_model::tree_mode::git_mode;
use std::cell::RefCell;
use std::collections::BTreeSet;

const NOTE_SCHEMA: &str = "causet.note/v1";
const NOTES_LOCK_NAME: &str = "notes.lock";
const NOTES_LOCK_WAIT_MS: f64 = 5_000.0;
const NOTES_LOCK_STALE_MS: f64 = 60_000.0;
const NOTES_LOCK_POLL_MS: u64 = 15;

thread_local! {
  /// `heldNotesLocks`: the lock is reentrant within one process.
  static HELD: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) };
}

fn bound(name: &str) -> u64 {
  RESOURCE_BOUNDS
    .iter()
    .find(|(bound, _)| *bound == name)
    .map_or(0, |(_, limit)| *limit)
}

/// Besides `EEXIST`, Windows reports these while another process still has the
/// lock file open as it is removed or renamed.
pub(crate) fn transient(error: &std::io::Error) -> bool {
  matches!(
    error.kind(),
    std::io::ErrorKind::AlreadyExists
      | std::io::ErrorKind::PermissionDenied
      | std::io::ErrorKind::ResourceBusy
  )
}

struct LockState {
  present: bool,
  holder: Option<Value>,
  age_ms: f64,
  stale: bool,
}

fn holder_of(path: &str) -> Option<Value> {
  let raw = std::fs::read(path).ok()?;
  parse(&String::from_utf8_lossy(&raw)).ok()
}

fn integer_pid(holder: Option<&Value>) -> Option<i64> {
  match get(holder, "pid") {
    Some(Value::Number(number)) if number.fract() == 0.0 && number.is_finite() => Some(*number as i64),
    _ => None,
  }
}

/// `inspectNotesLock(lockPath)`.
fn inspect_notes_lock(lock_path: &str) -> GitResult<LockState> {
  let metadata = match std::fs::metadata(lock_path) {
    Ok(metadata) => metadata,
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
      return Ok(LockState { present: false, holder: None, age_ms: 0.0, stale: false });
    }
    Err(error) => return Err(io_failure(&error, "stat", lock_path)),
  };
  let holder = holder_of(lock_path);
  let modified = metadata
    .modified()
    .ok()
    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
    .map_or(0.0, |elapsed| elapsed.as_secs_f64() * 1000.0);
  let age_ms = (host::now_ms() - modified).max(0.0);
  let pid = integer_pid(holder.as_ref());
  let local = matches!(get(holder.as_ref(), "hostname"), Some(Value::String(name)) if lossy(name) == host::hostname())
    && pid.is_some();
  let own = local && pid == Some(i64::from(std::process::id()));
  let stale = own
    || if local {
      !host::process_is_running(pid.expect("local holder"))
    } else {
      age_ms >= NOTES_LOCK_STALE_MS
    };
  Ok(LockState { present: true, holder, age_ms, stale })
}

/// `abandonNotesLock(lockPath)`.
fn abandon_notes_lock(lock_path: &str) -> GitResult<()> {
  let abandoned = format!(
    "{lock_path}.abandoned-{}-{}",
    std::process::id(),
    host::now_ms() as u64
  );
  if let Err(error) = std::fs::rename(lock_path, &abandoned) {
    if error.kind() == std::io::ErrorKind::NotFound || transient(&error) {
      return Ok(());
    }
    return Err(io_failure(&error, "rename", lock_path));
  }
  let _ = std::fs::remove_file(&abandoned);
  Ok(())
}

/// `acquireNotesLock(lockPath)`.
fn acquire_notes_lock(lock_path: &str) -> GitResult<()> {
  let mut claim = Object::new();
  claim.set("pid", Value::Number(f64::from(std::process::id())));
  claim.set("hostname", string(&host::hostname()));
  claim.set("createdAt", string(&causet_engine::metrics::iso_now()));
  let claim = format!("{}\n", stringify(&Value::Object(claim)));
  let deadline = host::now_ms() + NOTES_LOCK_WAIT_MS;
  let mut last_error: Option<std::io::Error>;
  loop {
    let created = std::fs::OpenOptions::new()
      .write(true)
      .create_new(true)
      .open(lock_path);
    match created {
      Ok(mut file) => {
        use std::io::Write as _;
        file
          .write_all(claim.as_bytes())
          .map_err(|error| io_failure(&error, "write", lock_path))?;
        return Ok(());
      }
      Err(error) if transient(&error) => last_error = Some(error),
      Err(error) => return Err(io_failure(&error, "open", lock_path)),
    }
    let lock = inspect_notes_lock(lock_path)?;
    if lock.present && lock.stale {
      abandon_notes_lock(lock_path)?;
      continue;
    }
    if host::now_ms() >= deadline {
      if !lock.present {
        let error = last_error.expect("a failed claim");
        return Err(io_failure(&error, "open", lock_path));
      }
      // `lock.holder?.pid ? \`process ${pid} on ${hostname}\` : "another process"`.
      let holder = if causet_model::js::truthy(get(lock.holder.as_ref(), "pid")) {
        format!(
          "process {} on {}",
          causet_model::js::text(get(lock.holder.as_ref(), "pid")),
          causet_model::js::text(get(lock.holder.as_ref(), "hostname"))
        )
      } else {
        "another process".to_string()
      };
      return Err(
        GitError::new(
          "notes-locked",
          format!(
            "The causal notes are locked by {holder}; the lock is {} s old.",
            (lock.age_ms / 1000.0).round()
          ),
        )
        .details(format!(
          "Wait for that publication to finish and retry. If the process is gone, remove {lock_path}."
        )),
      );
    }
    std::thread::sleep(std::time::Duration::from_millis(NOTES_LOCK_POLL_MS));
  }
}

/// `releaseNotesLock(lockPath)`: remove only this process's claim.
fn release_notes_lock(lock_path: &str) {
  let Some(holder) = holder_of(lock_path) else {
    return;
  };
  let mine = integer_pid(Some(&holder)) == Some(i64::from(std::process::id()))
    && matches!(get(Some(&holder), "hostname"), Some(Value::String(name)) if lossy(name) == host::hostname());
  if mine {
    let _ = std::fs::remove_file(lock_path);
  }
}

/// `withNotesLock(cwd, action)`.
pub fn with_notes_lock<T>(cwd: &str, action: impl FnOnce() -> GitResult<T>) -> GitResult<T> {
  let runtime = crate::store::ensure_lab_runtime(cwd)?;
  let lock_path = text::join(&runtime, NOTES_LOCK_NAME);
  if HELD.with(|held| held.borrow().contains(&lock_path)) {
    return action();
  }
  acquire_notes_lock(&lock_path)?;
  HELD.with(|held| held.borrow_mut().insert(lock_path.clone()));
  let result = action();
  HELD.with(|held| held.borrow_mut().remove(&lock_path));
  release_notes_lock(&lock_path);
  result
}

// ---------------------------------------------------------------------------
// Note containers
// ---------------------------------------------------------------------------

/// What a note's text is to a rewrite of the note.
pub(crate) enum NoteKind {
  Empty,
  Oversize,
  Legacy,
  Foreign,
  Accept,
}

fn empty_note() -> Object {
  let mut note = Object::new();
  note.set("schema", string(NOTE_SCHEMA));
  note.set("records", Value::Array(Vec::new()));
  note
}

/// `classifyNoteText(text)`: the container a rewrite of a note starts from,
/// and what the note's text is.
pub(crate) fn classify_note_text(text: &NoteText) -> (Object, NoteKind) {
  let NoteText::Text(text) = text else {
    return (empty_note(), NoteKind::Oversize);
  };
  if text.is_empty() {
    return (empty_note(), NoteKind::Empty);
  }
  let Ok(parsed) = parse(text) else {
    let mut legacy = Object::new();
    legacy.set("type", string("legacy-note"));
    legacy.set("text", string(text));
    let mut note = empty_note();
    note.set("records", Value::Array(vec![Value::Object(legacy)]));
    return (note, NoteKind::Legacy);
  };
  let schema = match get(Some(&parsed), "schema") {
    Some(Value::String(units)) => Some(canonical_schema(&lossy(units))),
    _ => None,
  };
  let records = match get(Some(&parsed), "records") {
    Some(Value::Array(records)) => Some(records.len()),
    _ => None,
  };
  let (Some(schema), Some(count), Value::Object(note)) = (schema, records, &parsed) else {
    return (empty_note(), NoteKind::Foreign);
  };
  if schema != NOTE_SCHEMA {
    return (empty_note(), NoteKind::Foreign);
  }
  if !within_bound("noteContainerRecords", count as u64) {
    return (empty_note(), NoteKind::Oversize);
  }
  (note.clone(), NoteKind::Accept)
}

// ---------------------------------------------------------------------------
// Carriers (`src/git-carriers.js`)
// ---------------------------------------------------------------------------

struct TreeEntry {
  mode: u32,
  kind: &'static str,
  name: Vec<u8>,
  oid: String,
}

fn git(args: &[&str], cwd: &str, input: Option<Vec<u8>>) -> GitResult<String> {
  let mut options = RunOptions::new(cwd);
  options.input = input;
  let args: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
  Ok(run_git(&args, &options)?.stdout)
}

/// `writeTree(entries, cwd)`: `git mktree -z`.
fn write_tree(entries: &[TreeEntry], cwd: &str) -> GitResult<String> {
  let mut input = Vec::new();
  for entry in entries {
    input.extend_from_slice(format!("{:o} {} {}\t", entry.mode, entry.kind, entry.oid).as_bytes());
    input.extend_from_slice(&entry.name);
    input.push(0);
  }
  git(&["mktree", "-z"], cwd, Some(input))
}

/// `readTree(oid, cwd, oidBytes)`.
fn read_tree(oid: &str, cwd: &str, oid_bytes: usize) -> GitResult<Vec<TreeEntry>> {
  let object = engine::read_git_objects(&[oid.to_string()], cwd)?.records.remove(0);
  if !object.exists || object.kind.as_deref() != Some("tree") {
    return Err(GitError::new("malformed-input", "The notes tree is missing or malformed."));
  }
  let content = object.content.unwrap_or_default();
  let mut entries = Vec::new();
  let mut offset = 0;
  while offset < content.len() {
    let space = content[offset..].iter().position(|byte| *byte == b' ').map(|at| offset + at);
    let nul = space.and_then(|space| {
      content[space + 1..].iter().position(|byte| *byte == 0).map(|at| space + 1 + at)
    });
    let (Some(space), Some(nul)) = (space, nul) else {
      return Err(GitError::new("git-response-malformed", "Git returned a malformed notes tree."));
    };
    if nul + 1 + oid_bytes > content.len() {
      return Err(GitError::new("git-response-malformed", "Git returned a malformed notes tree."));
    }
    let Some(mode) = git_mode(&content[offset..space]) else {
      return Err(GitError::new("git-response-malformed", "Git returned a malformed notes tree."));
    };
    // `git mktree` picks the kind by this rule and saturates a mode too long for
    // it, so `write_tree` gives it the value Git's tree reader read.
    let kind = match mode & 0o170000 {
      0o040000 => "tree",
      0o160000 => "commit",
      _ => "blob",
    };
    entries.push(TreeEntry {
      mode,
      kind,
      name: content[space + 1..nul].to_vec(),
      oid: content[nul + 1..nul + 1 + oid_bytes].iter().map(|byte| format!("{byte:02x}")).collect(),
    });
    offset = nul + 1 + oid_bytes;
  }
  Ok(entries)
}

fn two_hex(name: &[u8]) -> bool {
  name.len() == 2 && name.iter().all(u8::is_ascii_hexdigit)
}

/// Where `suffix`'s note sits in one level of the notes tree. Git reads a note
/// path's hex in either case (`get_oid_hex_segment` in its `notes.c`) and
/// concatenates every note it finds for one object, so each spelling counts:
/// `notes` are the regular files named `suffix` in any case, `directories` the
/// fan-out directories whose name begins it in any case, each in tree order.
/// Git takes only a regular file for a note (`load_subtree` in its `notes.c`), so
/// anything else at a spelling of the path is no note and is left as it is;
/// `occupied` says one sits at the exact name, where the note would be written.
struct Spellings {
  notes: Vec<usize>,
  directories: Vec<usize>,
  occupied: bool,
}

fn spellings(entries: &[TreeEntry], suffix: &str) -> Spellings {
  let mut found = Spellings { notes: Vec::new(), directories: Vec::new(), occupied: false };
  for (index, entry) in entries.iter().enumerate() {
    if entry.name.eq_ignore_ascii_case(suffix.as_bytes()) {
      if entry.mode & 0o170000 == 0o100000 {
        found.notes.push(index);
      } else if entry.name == suffix.as_bytes() {
        found.occupied = true;
      }
    } else if entry.kind == "tree"
      && two_hex(&entry.name)
      && entry.name.len() < suffix.len()
      && suffix.as_bytes()[..entry.name.len()].eq_ignore_ascii_case(&entry.name)
    {
      found.directories.push(index);
    }
  }
  found
}

/// The spelling to keep of several: the one already in lowercase, as Git writes
/// a note path, or else the first.
fn preferred(entries: &[TreeEntry], candidates: &[usize]) -> Option<usize> {
  candidates
    .iter()
    .copied()
    .find(|index| !entries[*index].name.iter().any(u8::is_ascii_uppercase))
    .or_else(|| candidates.first().copied())
}

/// `replaceNote(tree, suffix, blob, cwd, oidBytes)`: the tree with `suffix`'s
/// note set to `blob`, under a lowercase name. Every other spelling of that note
/// is removed, since Git would show it concatenated with this one; its text is
/// already in `blob`, which was built from what Git showed (#381).
fn replace_note(tree: Option<&str>, suffix: &str, blob: &str, cwd: &str, oid_bytes: usize) -> GitResult<String> {
  let mut entries = match tree {
    Some(tree) => read_tree(tree, cwd, oid_bytes)?,
    None => Vec::new(),
  };
  let found = spellings(&entries, suffix);
  if found.occupied {
    return Err(GitError::new(
      "malformed-input",
      "A non-note object occupies the notes attachment path; publication refused.",
    ));
  }
  let mut removed = vec![false; entries.len()];
  if let Some(kept) = preferred(&entries, &found.notes) {
    let entry = &mut entries[kept];
    entry.name = suffix.as_bytes().to_vec();
    entry.oid = blob.to_string();
    entry.kind = "blob";
    entry.mode = 0o100644;
    for index in found.notes.iter().copied().filter(|index| *index != kept) {
      removed[index] = true;
    }
    prune(&mut entries, &found.directories, &mut removed, suffix, cwd, oid_bytes)?;
  } else if let Some(kept) = preferred(&entries, &found.directories) {
    let others: Vec<usize> = found.directories.iter().copied().filter(|index| *index != kept).collect();
    prune(&mut entries, &others, &mut removed, suffix, cwd, oid_bytes)?;
    // The directory keeps its name: Git reads it under either spelling, and
    // another entry may already hold the lowercase one.
    let entry = &mut entries[kept];
    let child = entry.oid.clone();
    entry.oid = replace_note(Some(&child), &suffix[entry.name.len()..], blob, cwd, oid_bytes)?;
  } else {
    entries.push(TreeEntry {
      mode: 0o100644,
      kind: "blob",
      name: suffix.as_bytes().to_vec(),
      oid: blob.to_string(),
    });
  }
  drop_marked(&mut entries, &removed);
  write_tree(&entries, cwd)
}

/// Remove every spelling of `suffix`'s note from each fan-out directory in
/// `directories`, marking in `removed` each one left empty, since Git writes no
/// empty directory into a notes tree.
fn prune(
  entries: &mut [TreeEntry],
  directories: &[usize],
  removed: &mut [bool],
  suffix: &str,
  cwd: &str,
  oid_bytes: usize,
) -> GitResult<()> {
  for index in directories.iter().copied() {
    let entry = &mut entries[index];
    match remove_note(&entry.oid, &suffix[entry.name.len()..], cwd, oid_bytes)? {
      Some(tree) => entry.oid = tree,
      None => removed[index] = true,
    }
  }
  Ok(())
}

/// The tree with every spelling of `suffix`'s note removed, or `None` when
/// nothing is left in it. A tree holding none is returned unchanged.
fn remove_note(tree: &str, suffix: &str, cwd: &str, oid_bytes: usize) -> GitResult<Option<String>> {
  let mut entries = read_tree(tree, cwd, oid_bytes)?;
  let found = spellings(&entries, suffix);
  if found.notes.is_empty() && found.directories.is_empty() {
    return Ok(Some(tree.to_string()));
  }
  let mut removed = vec![false; entries.len()];
  for index in found.notes.iter().copied() {
    removed[index] = true;
  }
  prune(&mut entries, &found.directories, &mut removed, suffix, cwd, oid_bytes)?;
  drop_marked(&mut entries, &removed);
  if entries.is_empty() {
    return Ok(None);
  }
  write_tree(&entries, cwd).map(Some)
}

/// Drop the entries `removed` marks. Entries past its end, added after it was
/// made, are kept.
fn drop_marked(entries: &mut Vec<TreeEntry>, removed: &[bool]) {
  let mut index = 0;
  entries.retain(|_| {
    let marked = removed.get(index).copied().unwrap_or(false);
    index += 1;
    !marked
  });
}

/// `commitWithParents(tree, parents, cwd, { message })`.
pub fn commit_with_parents(tree: &str, parents: &[String], cwd: &str, message: &str, env: &[(&str, &str)]) -> GitResult<String> {
  let mut layer: Vec<String> = Vec::new();
  for parent in parents {
    if !layer.contains(parent) {
      layer.push(parent.clone());
    }
  }
  text::sort(&mut layer);
  let commit = |group: &[String]| -> GitResult<String> {
    let mut args = vec!["commit-tree".to_string(), tree.to_string()];
    for oid in group {
      args.push("-p".into());
      args.push(oid.clone());
    }
    args.push("-F".into());
    args.push("-".into());
    let mut options = RunOptions::new(cwd);
    options.input = Some(format!("{message}\n").into_bytes());
    options.env = env.iter().map(|(name, value)| ((*name).to_string(), (*value).to_string())).collect();
    Ok(run_git(&args, &options)?.stdout)
  };
  while layer.len() > 64 {
    let mut next = Vec::new();
    for group in layer.chunks(64) {
      next.push(commit(group)?);
    }
    layer = next;
  }
  commit(&layer)
}

/// `buildNoteTree(note, attachment, previousTree, cwd)`: the notes tree with
/// `attachment`'s note replaced.
pub fn build_note_tree(note: &Object, attachment: &str, previous_tree: Option<&str>, cwd: &str) -> GitResult<String> {
  let blob = git(
    &["hash-object", "-w", "--stdin"],
    cwd,
    Some(format!("{}\n", stringify_pretty(&Value::Object(note.clone()))).into_bytes()),
  )?;
  replace_note(previous_tree, attachment, &blob, cwd, attachment.len() / 2)
}

/// `buildNoteCommit(note, attachment, previous, cwd)`.
fn build_note_commit(note: &Object, attachment: &str, previous: Option<&str>, cwd: &str) -> GitResult<String> {
  let previous_tree = previous.map(|previous| format!("{previous}^{{tree}}"));
  let tree = build_note_tree(note, attachment, previous_tree.as_deref(), cwd)?;
  let parents: Vec<String> = previous.map(|previous| vec![previous.to_string()]).unwrap_or_default();
  commit_with_parents(&tree, &parents, cwd, "Publish causet causal note", &[])
}

/// `recordDependencies(entries, cwd)`: every object an accepted fact needs,
/// in first-reference order, validated against the repository.
pub fn record_dependencies(entries: &[(String, Value)], cwd: &str, validate: bool) -> GitResult<Vec<(String, &'static str)>> {
  let mut dependencies: Vec<(String, &'static str)> = Vec::new();
  let format = engine::repo_context(cwd)?.object_format;
  for (attachment, record) in entries {
    if validate {
    let mut attached = match record {
      Value::Object(object) => object.clone(),
      _ => Object::new(),
    };
    attached.set("attachedTo", string(attachment));
    let errors = validate_note_record(Some(&Value::Object(attached)), &format);
    if !errors.is_empty() {
      let details = Value::Array(
        errors
          .iter()
          .map(|error| {
            let mut object = Object::new();
            object.set("field", string(&error.field));
            object.set("expectation", string(&error.expectation));
            Value::Object(object)
          })
          .collect(),
      );
      return Err(
        GitError::new("malformed-input", "Cannot publish an invalid causal record.")
          .details(stringify(&details)),
      );
    }
    }
    let mut references = vec![(attachment.clone(), "commit")];
    references.extend(
      referenced_objects(Some(record))
        .into_iter()
        .map(|reference| (lossy(&reference.oid), reference.kind)),
    );
    for (oid, kind) in references {
      match dependencies.iter_mut().find(|(known, _)| *known == oid) {
        Some((_, known)) if *known != kind => {
          return Err(GitError::new(
            "malformed-input",
            "A causal record assigns incompatible types to one object.",
          ));
        }
        Some(_) => {}
        None => dependencies.push((oid, kind)),
      }
    }
  }
  if validate && !dependencies.is_empty() {
    let expressions: Vec<String> = dependencies.iter().map(|(oid, _)| oid.clone()).collect();
    let objects = engine::inspect_git_objects(&expressions, cwd)?.records;
    for ((oid, kind), object) in dependencies.iter().zip(objects) {
      if !object.exists || object.kind.as_deref() != Some(kind) {
        return Err(GitError::new(
          "integrity-check-failed",
          format!("Required {kind} '{oid}' is missing or has the wrong type."),
        ));
      }
    }
  }
  Ok(dependencies)
}

/// `buildRetentionCommit(dependencies, previous, cwd)`.
pub fn build_retention_commit(
  dependencies: &[(String, &'static str)],
  previous: Option<&str>,
  cwd: &str,
  message: &str,
  env: &[(&str, &str)],
) -> GitResult<String> {
  let mut parents: Vec<String> = previous.map(|previous| vec![previous.to_string()]).unwrap_or_default();
  let mut directories = Vec::new();
  for kind in ["blob", "tree"] {
    let mut oids: Vec<String> = dependencies
      .iter()
      .filter(|(_, known)| *known == kind)
      .map(|(oid, _)| oid.clone())
      .collect();
    text::sort(&mut oids);
    if oids.is_empty() {
      continue;
    }
    let entries: Vec<TreeEntry> = oids
      .into_iter()
      .map(|oid| TreeEntry {
        mode: if kind == "tree" { 0o40000 } else { 0o100644 },
        kind,
        name: oid.as_bytes().to_vec(),
        oid,
      })
      .collect();
    directories.push(TreeEntry {
      mode: 0o40000,
      kind: "tree",
      oid: write_tree(&entries, cwd)?,
      name: format!("{kind}s").into_bytes(),
    });
  }
  for (oid, kind) in dependencies {
    if *kind == "commit" {
      parents.push(oid.clone());
    }
  }
  let tree = write_tree(&directories, cwd)?;
  commit_with_parents(&tree, &parents, cwd, message, env)
}

/// `checkedRefUpdate(ref, next, previous)`.
pub fn checked_ref_update(name: &str, next: &str, previous: Option<&str>) -> String {
  match previous {
    Some(previous) => format!("update {name} {next} {previous}"),
    None => format!("create {name} {next}"),
  }
}

/// `appendNote(commit, record, cwd)`: the container with the record appended,
/// published together with the objects it keeps reachable.
pub fn append_note(commit: &str, record: &Value, cwd: &str, ref_updates: &[String]) -> GitResult<Object> {
  rewrite_note(
    commit,
    |mut records| {
      records.push(record.clone());
      Ok(records)
    },
    std::slice::from_ref(record),
    cwd,
    ref_updates,
  )
}

/// `replaceNoteRecord(commit, recordId, replacement, cwd, { refUpdates })`:
/// the one record `record_id` names on `commit` replaced, every other record
/// untouched (ADR-0030's `replace-local`).
pub fn replace_note_record(commit: &str, record_id: &str, replacement: &Value, cwd: &str, ref_updates: &[String]) -> GitResult<Object> {
  rewrite_note(
    commit,
    |mut records| {
      let mut found = None;
      for (index, record) in records.iter().enumerate() {
        if matches!(record, Value::Null) {
          return Err(GitError::uncoded("Cannot read properties of null (reading 'id')"));
        }
        if matches!(get(Some(record), "id"), Some(Value::String(units)) if lossy(units) == record_id) {
          found = Some(index);
          break;
        }
      }
      let Some(index) = found else {
        return Err(GitError::new(
          "not-found",
          format!("The note on '{commit}' holds no record '{record_id}'."),
        ));
      };
      records[index] = replacement.clone();
      Ok(records)
    },
    std::slice::from_ref(replacement),
    cwd,
    ref_updates,
  )
}

/// The container a rewrite of the note on `commit` that holds `text` makes,
/// its records what `transform` makes of the note's, or why cst refuses to
/// rewrite that note: it is JSON but no container, or it is over a container
/// bound, before the rewrite or after it. A native repository asks it too,
/// so that a fact is recorded only where the record could be written into
/// the commit's note (facts.md §4.4), and a report joins the two only where
/// they fit (§5.6). `foreign` is what a refusal of a note that is no
/// container adds.
pub(crate) fn rewritten_note(
  commit: &str,
  text: &NoteText,
  transform: impl FnOnce(Vec<Value>) -> GitResult<Vec<Value>>,
  foreign: impl FnOnce() -> String,
) -> GitResult<Object> {
  let (mut note, kind) = classify_note_text(text);
  match kind {
    NoteKind::Foreign => {
      return Err(
        GitError::new(
          "wrong-record-family",
          format!("The note on '{commit}' is not a {NOTE_SCHEMA} container."),
        )
        .details(foreign()),
      );
    }
    NoteKind::Oversize => {
      return Err(
        GitError::new(
          "resource-bound-exceeded",
          format!("The note on '{commit}' exceeds a published note-container resource bound."),
        )
        .details(format!(
          "Notes are limited to {} bytes and {} records; see docs/schemas/compatibility.md.",
          bound("noteContainerBytes"),
          bound("noteContainerRecords")
        )),
      );
    }
    NoteKind::Empty | NoteKind::Legacy | NoteKind::Accept => {}
  }
  let records = match note.get("records") {
    Some(Value::Array(records)) => records.clone(),
    _ => Vec::new(),
  };
  let records = transform(records)?;
  let count = records.len();
  note.set("records", Value::Array(records));
  if !within_bound("noteContainerRecords", count as u64) {
    return Err(GitError::new(
      "resource-bound-exceeded",
      format!(
        "The note on '{commit}' would exceed the noteContainerRecords bound of {}.",
        bound("noteContainerRecords")
      ),
    ));
  }
  let bytes = stringify_pretty(&Value::Object(note.clone())).len() + 1;
  if !within_bound("noteContainerBytes", bytes as u64) {
    return Err(GitError::new(
      "resource-bound-exceeded",
      "The resulting note exceeds the noteContainerBytes bound.",
    ));
  }
  Ok(note)
}

/// `rewriteNote(commit, transform, retain, cwd, options)`: the one path that
/// rewrites a note container, under the notes lock, failing closed on a
/// container it could not fully read.
fn rewrite_note(
  commit: &str,
  transform: impl FnOnce(Vec<Value>) -> GitResult<Vec<Value>>,
  retain: &[Value],
  cwd: &str,
  ref_updates: &[String],
) -> GitResult<Object> {
  with_notes_lock(cwd, || {
    let repository = names(cwd)?;
    let retention = ref_family("retention", cwd)?;
    let previous_notes = engine::ref_target(repository.notes_ref, cwd)?;
    let previous_retention = engine::ref_target(&retention, cwd)?;
    let note_text = engine::read_note_text(repository.notes_name, commit, cwd)?.unwrap_or_default();
    let note = rewritten_note(commit, &note_text, transform, || {
      format!(
        "causet will not overwrite a note container it cannot read. Inspect it with: git notes --ref={} show {commit}",
        repository.notes_name
      )
    })?;
    let entries: Vec<(String, Value)> = retain.iter().map(|item| (commit.to_string(), item.clone())).collect();
    let dependencies = record_dependencies(&entries, cwd, true)?;
    host::gate_point("notes:after-read");
    let next_notes = build_note_commit(&note, commit, previous_notes.as_deref(), cwd)?;
    let next_retention = build_retention_commit(
      &dependencies,
      previous_retention.as_deref(),
      cwd,
      "causet object retention",
      &[],
    )?;
    host::fault_point("retention:before-publish");
    let mut lines = vec![
      "start".to_string(),
      checked_ref_update(repository.notes_ref, &next_notes, previous_notes.as_deref()),
      checked_ref_update(&retention, &next_retention, previous_retention.as_deref()),
    ];
    lines.extend(ref_updates.iter().cloned());
    lines.extend(["prepare".to_string(), "commit".to_string(), String::new()]);
    let mut options = RunOptions::new(cwd);
    options.input = Some(lines.join("\n").into_bytes());
    run_git(&["update-ref".to_string(), "--stdin".to_string()], &options)?;
    host::fault_point("retention:after-publish");
    Ok(note)
  })
}
