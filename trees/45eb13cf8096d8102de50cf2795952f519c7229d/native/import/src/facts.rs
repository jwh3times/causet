//! Import's fact log (docs/native-history/facts.md §5): the history of
//! `refs/notes/causet` becomes the shared chain, one entry per notes commit,
//! each adding the facts its tree gives that are not current at its parents
//! and retiring those current there that it does not give. The commits the
//! records name are roots of import's walk (§5.5), so the facts can name
//! their native commits.
//!
//! The local chain (§5.3) gets at most one entry per import, whose parents
//! are its heads, bringing what is current there to the original's local
//! facts: a parked fact for each disputed copy under
//! `refs/causet/quarantine/` and a fact for each disposition of
//! `dispositions.json`. A repository that keeps its records
//! under the legacy names (§5.1) is read under them alike.

use crate::{Importer, store_error};
use causet_engine::errors::{GitError, GitResult};
use causet_engine::locations::{CURRENT_NAMES, LEGACY_NAMES, Names};
use causet_history::fact::Fact;
use causet_history::fact_log::{Entry, Scope, State, read_entry};
use causet_history::local::{disposition_roots, dispositions, disputed, local_entry};
use causet_history::notes::{Note, combined, facts_of_notes, notes_commit_action, roots_of_notes};
use causet_store::id::{NativeId, Type};
use causet_store::objects::GitKind;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Whether a snapshot whose refs have these names keeps cst's records under
/// the legacy names (§5.1): when it holds neither `refs/notes/causet` nor a
/// ref under `refs/causet/`. A migrated repository holds both, and is read
/// under the current names.
pub fn uses_legacy_names<'a>(mut names: impl Iterator<Item = &'a [u8]>) -> bool {
  let root = format!("{}/", CURRENT_NAMES.refs_root);
  !names.any(|name| name == CURRENT_NAMES.notes_ref.as_bytes() || name.starts_with(root.as_bytes()))
}

/// The names in use (§5.1).
fn record_names(refs: &[crate::git::Listed]) -> Names {
  if uses_legacy_names(refs.iter().map(|entry| entry.name.as_slice())) { LEGACY_NAMES } else { CURRENT_NAMES }
}

/// A disputed copy (§5.3): its ref's name after the quarantine prefix, and
/// the Git ID of what the ref names.
struct Dispute {
  remainder: Vec<u8>,
  object: String,
}

/// What the local chain is built from (§5.3): the disputed copies, and the
/// `dispositions.json` registry, when there is one.
pub(crate) struct LocalSources {
  disputes: Vec<Dispute>,
  dispositions: Option<Vec<u8>>,
}

impl LocalSources {
  /// The objects the disputed copies' refs name, whose bytes the parked
  /// facts keep.
  pub(crate) fn blobs(&self) -> HashSet<String> {
    self.disputes.iter().map(|dispute| dispute.object.clone()).collect()
  }
}

/// One attachment's note in a notes tree: the Git ID of what it is attached
/// to, in lowercase hex, and the Git ID of what is at each path that spells
/// it, in byte order of path. Git combines them into one note (§5.2), and
/// most often there is one.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct NoteAt {
  attachment: String,
  blobs: Vec<String>,
}

/// One commit of the notes history.
pub(crate) struct NotesCommit {
  id: String,
  parents: Vec<String>,
  /// Its notes, one for each attachment.
  notes: Vec<NoteAt>,
  payload: Vec<u8>,
}

/// The notes history, parents before children.
pub(crate) struct NotesHistory {
  commits: Vec<NotesCommit>,
}

/// The shared chain import derived from the notes history: the entry of the
/// notes ref's commit, the facts current at it, and every entry it holds.
pub(crate) struct NotesChain {
  pub(crate) tip: NativeId,
  pub(crate) current: BTreeSet<NativeId>,
  pub(crate) entries: HashSet<NativeId>,
}

impl NotesHistory {
  /// The distinct notes of every commit: what the derivation reads.
  fn distinct(&self) -> Vec<NoteAt> {
    let mut seen = HashSet::new();
    self
      .commits
      .iter()
      .flat_map(|commit| commit.notes.iter())
      .filter(|note| seen.insert((*note).clone()))
      .cloned()
      .collect()
  }

  /// The blobs this import reads that a note is made of: their bytes are
  /// kept as they are stored.
  pub(crate) fn blobs(&self) -> HashSet<String> {
    self.distinct().into_iter().flat_map(|note| note.blobs).collect()
  }
}

/// Whether a tree entry's name is a fan-out directory: two hex digits.
fn fan_out(name: &[u8]) -> bool {
  name.len() == 2 && name.iter().all(u8::is_ascii_hexdigit)
}

impl Importer<'_> {
  /// The commits of the notes history and their notes (§5.1, §5.2), or
  /// `None` when the snapshot has no notes ref to read under the names in
  /// use.
  pub(crate) fn notes_history(&self, refs: &[crate::git::Listed]) -> GitResult<Option<NotesHistory>> {
    if crate::without_history() {
      return Ok(None);
    }
    let notes_ref = record_names(refs).notes_ref.as_bytes();
    let Some(tip) = refs
      .iter()
      .find(|entry| entry.name == notes_ref && entry.symbolic.is_none())
      .and_then(|entry| entry.id.clone())
    else {
      return Ok(None);
    };
    // Every commit the notes ref reaches through parents, parents first.
    let mut order: Vec<NotesCommit> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut stack: Vec<(String, bool)> = vec![(tip, false)];
    let mut read: HashMap<String, (Vec<String>, Vec<u8>)> = HashMap::new();
    while let Some((id, expanded)) = stack.pop() {
      if expanded {
        let (parents, payload) = read.remove(&id).expect("read when first reached");
        let notes = self.notes_of(&id, &payload)?;
        order.push(NotesCommit { id, parents, notes, payload });
        continue;
      }
      if !seen.insert(id.clone()) {
        continue;
      }
      let (parents, payload) = self.commit_parts(&id, notes_ref)?;
      stack.push((id.clone(), true));
      for parent in parents.iter().rev() {
        if !seen.contains(parent) {
          stack.push((parent.clone(), false));
        }
      }
      read.insert(id, (parents, payload));
    }
    Ok(Some(NotesHistory { commits: order }))
  }

  /// A notes commit's parents, as Git parses them, and its payload, from
  /// what this import read or what the store held already.
  fn commit_parts(&self, id: &str, notes_ref: &[u8]) -> GitResult<(Vec<String>, Vec<u8>)> {
    if self.held_at.contains_key(id) {
      let payload = self.body(id).ok_or_else(|| self.lost(id))?;
      return Ok((self.parents.get(id).cloned().unwrap_or_default(), payload));
    }
    let (_, kept) = self.held_preserved(id)?.ok_or_else(|| self.lost(id))?;
    if kept.kind != GitKind::Commit {
      return Err(GitError::new(
        "unsupported-repository-shape",
        format!("{} reaches {id}, which is not a commit", String::from_utf8_lossy(notes_ref)),
      ));
    }
    let parents = kept
      .header_ids()
      .into_iter()
      .filter(|header| !header.first)
      .map(|header| crate::hex(&header.digest))
      .collect();
    Ok((parents, kept.payload))
  }

  /// A notes commit's notes, one for each attachment (§5.2): each regular
  /// file of its tree, through fan-out directories, whose path spells a whole
  /// Git ID in either case, with the others that spell the same one (#531).
  /// A tree, a symbolic link or a commit at such a path is no note, as Git's
  /// `notes.c` reads none (#428).
  fn notes_of(&self, commit: &str, payload: &[u8]) -> GitResult<Vec<NoteAt>> {
    let tree = crate::built_on(self.algorithm, GitKind::Commit, payload).ok_or_else(|| self.lost(commit))?;
    let width = self.algorithm.length() * 2;
    let mut files: Vec<(Vec<u8>, String, String)> = Vec::new();
    let mut pending: Vec<(String, Vec<u8>, Vec<u8>)> = vec![(tree, Vec::new(), Vec::new())];
    while let Some((tree, path, name)) = pending.pop() {
      for (entry, mode, id) in self.entries(&tree).ok_or_else(|| self.lost(&tree))? {
        let spelled = [name.as_slice(), &entry].concat();
        let entry_path = if path.is_empty() { entry.clone() } else { [path.as_slice(), b"/", &entry].concat() };
        let directory = mode.is_some_and(|mode| mode & 0o170000 == 0o040000);
        let file = mode.is_some_and(|mode| mode & 0o170000 == 0o100000);
        if directory && fan_out(&entry) && spelled.len() < width {
          pending.push((id, entry_path, spelled));
        } else if file && spelled.len() == width && spelled.iter().all(u8::is_ascii_hexdigit) {
          let attachment = String::from_utf8_lossy(&spelled).to_ascii_lowercase();
          files.push((entry_path, attachment, id));
        }
      }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut notes: Vec<NoteAt> = Vec::with_capacity(files.len());
    let mut places: HashMap<String, usize> = HashMap::with_capacity(files.len());
    for (_, attachment, blob) in files {
      match places.get(&attachment) {
        Some(&place) => notes[place].blobs.push(blob),
        None => {
          places.insert(attachment.clone(), notes.len());
          notes.push(NoteAt { attachment, blobs: vec![blob] });
        }
      }
    }
    Ok(notes)
  }

  /// An attachment's note, as Git reads it (§5.2).
  fn read_note(&self, note: &NoteAt) -> GitResult<Note> {
    let parts = note.blobs.iter().map(|blob| self.note_bytes(blob)).collect::<GitResult<Vec<_>>>()?;
    Ok(Note { attachment: note.attachment.clone(), bytes: combined(parts) })
  }

  /// A blob's bytes: as this import read them, or as the store held them,
  /// or `None` when it is no blob.
  fn note_bytes(&self, blob: &str) -> GitResult<Option<Vec<u8>>> {
    if let Some(bytes) = self.note_blobs.get(blob) {
      return Ok(Some(bytes.clone()));
    }
    if self.types.contains_key(blob) {
      return Ok(None);
    }
    let (Some(store), Some(native)) = (self.store.existing(), self.held(blob)) else {
      return Ok(None);
    };
    if store.held(&native).map_err(store_error)? != Some(Type::Content) {
      return Ok(None);
    }
    Ok(Some(store.read(&native).map_err(store_error)?.body))
  }

  /// Whether this import reads an object, or the store holds it already.
  fn reads_or_holds(&self, id: &str) -> bool {
    self.types.contains_key(id) || self.held(id).is_some()
  }

  /// The commits the records import can take name (§5.5).
  pub(crate) fn fact_roots(&self, history: &NotesHistory) -> GitResult<Vec<String>> {
    let notes = history.distinct().iter().map(|note| self.read_note(note)).collect::<GitResult<Vec<_>>>()?;
    Ok(roots_of_notes(&notes, self.algorithm.name(), |id| self.reads_or_holds(id)))
  }

  /// The ID a fact names an object by (facts.md §3.2): the native commit or
  /// tag imported from a commit or tag, and otherwise the store's object.
  fn fact_name(&mut self, id: &str) -> Option<NativeId> {
    if let Some(native) = self.commits.get(id).or_else(|| self.tags.get(id)) {
      return Some(*native);
    }
    let preserved = self.native_of(id)?;
    if let Ok(Some(native)) = self.held_commit(&preserved) {
      return Some(native);
    }
    if let Ok(Some(native)) = self.held_tag(&preserved) {
      return Some(native);
    }
    Some(preserved)
  }

  /// The disputed copies and the dispositions the local chain is built from
  /// (§5.3), or `None` under `without_history`.
  pub(crate) fn local_sources(&self, refs: &[crate::git::Listed]) -> Option<LocalSources> {
    if crate::without_history() {
      return None;
    }
    let names = record_names(refs);
    let quarantine = format!("{}/quarantine/", names.refs_root);
    let disputes = refs
      .iter()
      .filter(|entry| entry.symbolic.is_none())
      .filter_map(|entry| {
        let remainder = entry.name.strip_prefix(quarantine.as_bytes())?.to_vec();
        Some(Dispute { remainder, object: entry.id.clone()? })
      })
      .collect();
    Some(LocalSources { disputes, dispositions: self.source.shared_local_file(names.runtime, "dispositions.json") })
  }

  /// The objects the dispositions import can take name (§5.5).
  pub(crate) fn local_roots(&self, sources: &LocalSources) -> Vec<String> {
    match &sources.dispositions {
      Some(file) => disposition_roots(file, self.algorithm.name(), |id| self.reads_or_holds(id)),
      None => Vec::new(),
    }
  }

  /// Writes the local chain's entry for this import (§5.3), and the facts
  /// it adds, when it changes what is current; the entry it wrote, if any.
  pub(crate) fn local_chain(&mut self, sources: &LocalSources) -> GitResult<Option<NativeId>> {
    let mut facts = Vec::new();
    for dispute in &sources.disputes {
      let bytes = self.note_bytes(&dispute.object)?.unwrap_or_default();
      facts.extend(disputed(&dispute.remainder, bytes));
    }
    if let Some(file) = &sources.dispositions {
      let format = self.algorithm.name();
      facts.extend(dispositions(file, format, |id| self.fact_name(id)));
    }
    let (heads, current) = self.held_local_chain()?;
    let Some(entry) = local_entry(&heads, &current, &facts) else {
      return Ok(None);
    };
    let bodies: BTreeMap<NativeId, Vec<u8>> = facts.iter().map(|fact| (fact.id(), fact.encode())).collect();
    for id in &entry.adds {
      self.store.put_metadata(Type::Fact, &bodies[id]).map_err(store_error)?;
    }
    Ok(Some(self.store.put_metadata(Type::FactLogEntry, &entry.encode()).map_err(store_error)?))
  }

  /// The local chain of the store this import adds to: its heads in the
  /// current view (§4.2), and the facts current at them. Both are empty for a
  /// new store.
  fn held_local_chain(&self) -> GitResult<(Vec<NativeId>, BTreeSet<NativeId>)> {
    let (Some(store), Some((_, view))) = (self.store.existing(), &self.current) else {
      return Ok((Vec::new(), BTreeSet::new()));
    };
    let heads = view.local.clone();
    let state = State::at(&heads, |id| read_entry(store, id)).map_err(store_error)?;
    Ok((heads, state.current()))
  }

  /// Writes the shared chain: each notes commit's facts, then its entry,
  /// parents first. The entry of the notes ref's own commit, the last, with
  /// the facts current at it and every entry the chain holds.
  pub(crate) fn fact_log(&mut self, history: &NotesHistory) -> GitResult<Option<NotesChain>> {
    let format = self.algorithm.name();
    // The facts of each distinct note, derived once: they depend on that note
    // alone, since a record's fact names its attachment, so only a record of
    // the same note can repeat it (§5.2, 3).
    let mut by_note: HashMap<NoteAt, Vec<Fact>> = HashMap::new();
    for at in history.distinct() {
      let note = self.read_note(&at)?;
      let facts = facts_of_notes(&[note], format, |id| self.fact_name(id));
      by_note.insert(at, facts);
    }
    let mut children: HashMap<&str, usize> = HashMap::new();
    for commit in &history.commits {
      for parent in &commit.parents {
        *children.entry(parent.as_str()).or_default() += 1;
      }
    }
    let mut entries: HashMap<String, NativeId> = HashMap::new();
    let mut states: HashMap<String, State> = HashMap::new();
    // Written once the chain is derived, in the store's order for them
    // (storage.md §3.2): every fact in byte order of ID, then the entries in
    // the order the walk leaves their notes commits.
    let mut facts: BTreeMap<NativeId, Vec<u8>> = BTreeMap::new();
    let mut bodies: Vec<Vec<u8>> = Vec::with_capacity(history.commits.len());
    for commit in &history.commits {
      let joined = State::join(commit.parents.iter().filter_map(|parent| states.get(parent)));
      let mut given: HashMap<NativeId, &Fact> = HashMap::new();
      for note in &commit.notes {
        for fact in &by_note[note] {
          given.entry(fact.id()).or_insert(fact);
        }
      }
      let current = joined.current();
      let mut adds: Vec<NativeId> = given.keys().filter(|id| !current.contains(id)).copied().collect();
      let mut retires: Vec<NativeId> = current.iter().filter(|id| !given.contains_key(id)).copied().collect();
      adds.sort();
      retires.sort();
      for id in &adds {
        facts.entry(*id).or_insert_with(|| given[id].encode());
      }
      let mut parents: Vec<NativeId> = commit.parents.iter().filter_map(|parent| entries.get(parent).copied()).collect();
      parents.sort();
      parents.dedup();
      let (actor, time) = notes_commit_action(&commit.payload);
      let entry = Entry { scope: Scope::Shared, parents, adds, retires, actor, time };
      let id = entry.id();
      bodies.push(entry.encode());
      entries.insert(commit.id.clone(), id);
      states.insert(commit.id.clone(), joined.apply(id, &entry));
      for parent in &commit.parents {
        if let Some(count) = children.get_mut(parent.as_str()) {
          *count -= 1;
          if *count == 0 {
            states.remove(parent);
          }
        }
      }
    }
    for body in facts.values() {
      self.store.put_metadata(Type::Fact, body).map_err(store_error)?;
    }
    let mut tip = None;
    for body in &bodies {
      let id = self.store.put_metadata(Type::FactLogEntry, body).map_err(store_error)?;
      tip = Some(id);
    }
    // The tip's commit is the walk's last, and no commit names it as a
    // parent, so its state is kept.
    let current = history.commits.last().and_then(|commit| states.get(&commit.id)).map(State::current).unwrap_or_default();
    Ok(tip.map(|tip| NotesChain { tip, current, entries: entries.into_values().collect() }))
  }

  /// The entry that carries the facts recorded natively onto the notes
  /// ref's (operations.md §4.2): the facts current at the view's shared
  /// heads that carry an actor, which only a fact recorded natively does
  /// (facts.md §3.2), less those current at `notes`. It has the notes ref's
  /// entry as its parent, adds them, and has no actor or time, as an entry
  /// import writes; `None` when there are none, or no view before.
  ///
  /// A view whose shared heads are all entries the notes chain holds, as
  /// after an import that wrote nothing natively since, holds no fact
  /// recorded natively, so its chain is not read; otherwise only the facts
  /// current there and not at `notes` are.
  pub(crate) fn carried(&self, notes: Option<&NotesChain>) -> GitResult<Option<Entry>> {
    let (Some(store), Some((_, view))) = (self.store.existing(), &self.current) else {
      return Ok(None);
    };
    if view.shared.iter().all(|head| notes.is_some_and(|chain| chain.entries.contains(head))) {
      return Ok(None);
    }
    let state = State::at(&view.shared, |id| read_entry(store, id)).map_err(store_error)?;
    let mut adds = Vec::new();
    for id in state.current() {
      if notes.is_some_and(|chain| chain.current.contains(&id)) {
        continue;
      }
      if let Fact::Record { actor: Some(_), .. } = Fact::read(store, &id).map_err(store_error)? {
        adds.push(id);
      }
    }
    if adds.is_empty() {
      return Ok(None);
    }
    Ok(Some(Entry {
      scope: Scope::Shared,
      parents: notes.map(|chain| chain.tip).into_iter().collect(),
      adds,
      retires: Vec::new(),
      actor: None,
      time: None,
    }))
  }
}
