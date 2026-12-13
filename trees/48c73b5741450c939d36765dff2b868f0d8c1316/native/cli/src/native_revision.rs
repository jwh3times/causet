//! Revisions in a native repository (N1, #304): the names `cst cat-file`,
//! `cst ls-tree` and `cst rev-parse` take, resolved as Git's `get_oid`
//! resolves them, from the store alone: its current view's names, and its
//! ref snapshot for every ref that is no name, such as `HEAD` (#423). A
//! name is a ref
//! (by Git's rules for short names), `HEAD` or `@`, a native ID or a unique
//! prefix of one, or a Git ID, followed by any of `~<n>`, `^<n>` and
//! `^{<type>}`, and optionally `:<path>`. What needs a reflog, an index or a
//! search is refused.
//!
//! A commit is named by its native commit where import derived one, and a
//! tag by its native tag, and the preserved commit or tag it derives from is
//! named by nothing (commits.md §6): what a name resolves to, and every ID
//! this hands out, is the native object.

use crate::native_repository::{Listed, alias, corrupt, listing};
use causet_engine::errors::{GitError, GitResult};
use causet_history::commit::{Commit, Commits};
use causet_history::names::{self, Kind, Name, Value as NameValue};
use causet_history::operation::View;
use causet_history::tag::{Tag, Tags};
use causet_import::store_error;
use causet_store::StoreError;
use causet_store::id::{NativeId, Type};
use causet_store::objects::{GitKind, Preserved, Ref, RefTarget, Snapshot};
use causet_store::store::{Object as Stored, Store};
use std::cell::OnceCell;
use std::path::Path;

/// Git's `ref_rev_parse_rules`: the full names a short name is tried as, in
/// order, each as the text before and after it.
pub const RULES: [(&str, &str); 6] = [
  ("", ""),
  ("refs/", ""),
  ("refs/tags/", ""),
  ("refs/heads/", ""),
  ("refs/remotes/", ""),
  ("refs/remotes/", "/HEAD"),
];

/// Git's `SYMREF_MAXDEPTH`: the most refs one resolution reads.
pub(crate) const SYMREF_MAXDEPTH: usize = 5;

/// An object's Git type, or the native type no Git object has. A native
/// commit is a commit (commits.md §6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Object {
  Blob,
  Tree,
  Commit,
  Tag,
  Snapshot,
  Annotation,
  /// A fact (docs/native-history/facts.md §3).
  Fact,
  /// A fact-log entry (facts.md §4).
  FactLogEntry,
  /// An operation (docs/native-history/operations.md §3).
  Operation,
}

impl Object {
  pub fn name(self) -> &'static str {
    match self {
      Object::Blob => "blob",
      Object::Tree => "tree",
      Object::Commit => "commit",
      Object::Tag => "tag",
      Object::Snapshot => "snapshot",
      Object::Annotation => "annotation",
      Object::Fact => "fact",
      Object::FactLogEntry => "fact-log-entry",
      Object::Operation => "operation",
    }
  }
}

/// The type of object a context expects of a name, as Git's
/// `GET_OID_COMMITTISH` and `GET_OID_TREEISH` say.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hint {
  Any,
  Commit,
  Committish,
  Treeish,
}

/// A native repository opened for reading: its store, its ref snapshot, and
/// its current heads, whose view, or their merge, holds the names and the
/// fact log's heads (docs/native-history/operations.md §3.2).
pub struct Repository {
  pub store: Store,
  pub snapshot: Snapshot,
  /// The current heads, in byte order: one operation, or several that two
  /// writers left, which the next operation names as its parents.
  pub heads: Vec<NativeId>,
  /// The current view: the one head's, or the merge of several (§3.3).
  pub view: View,
  /// The refs revisions resolve through: the view's names as full refs,
  /// and the snapshot's refs that became no name (`names::refs_of`).
  pub refs: Vec<Ref>,
  /// Every native commit, read only when one is not where import places it
  /// (`native_of`).
  commits: OnceCell<Commits>,
  /// Every native tag, read the same way.
  tags: OnceCell<Tags>,
}

/// What a write would make name an object (`Repository::nameable`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Namer {
  /// A branch or tag.
  Name,
  /// A fact.
  Fact,
}

pub fn unsupported(what: impl std::fmt::Display) -> GitError {
  GitError::new(
    "unsupported-feature",
    format!("{what} is not implemented in a native repository yet."),
  )
}

/// The refusal of a read that needs the one target of a conflicted name
/// (operations.md §2.1): it names every side, and nothing guesses one. A
/// branch `HEAD` names cannot be deleted (§2.4), so deleting is offered only
/// when `deletable`.
fn conflicted(name: &Name, deletable: bool) -> GitError {
  let shown = String::from_utf8_lossy(&name.name);
  let NameValue::Conflicted { adds, .. } = &name.value else {
    unreachable!("only a conflicted name is refused as one")
  };
  let sides: Vec<String> =
    adds.iter().map(|add| add.as_ref().map_or("nothing (deleted)".to_string(), crate::native_operations::shown_target)).collect();
  let names = match sides.as_slice() {
    [one, other] => format!("{one} on one side and {other} on the other"),
    _ => format!("{} on its {} sides", sides.join(", "), sides.len()),
  };
  let choose = match name.kind {
    Kind::Branch if deletable => {
      format!("Choose a side with cst branch -f {shown} <commit>, or delete it with cst branch -d {shown}.")
    }
    Kind::Branch => format!("Choose a side with cst branch -f {shown} <commit>."),
    Kind::Tag | Kind::RemoteTracking => "Importing the original again sets it.".to_string(),
  };
  GitError::new("ambiguous-match", format!("The {} {shown} is conflicted: it names {names}. {choose}", name.kind.word()))
}

/// What a ref's resolution reaches (`Repository::reach_ref`).
enum Reached<'a> {
  /// The name it ends at, and the object the snapshot records there.
  Object(Vec<u8>, NativeId),
  /// A conflicted name of the view, which names no one object.
  Conflicted(&'a Name),
  /// Nothing: no such ref, or a symbolic one to no ref.
  Nothing,
}

impl Repository {
  pub fn open(root: &Path) -> GitResult<Repository> {
    let store = Store::open(root).map_err(store_error)?;
    let snapshot = store.refs().map_err(store_error)?;
    let (heads, view) = causet_import::current_view(&store)?;
    let refs = names::refs_of(&snapshot, &view.names);
    Ok(Repository {
      store,
      snapshot,
      heads,
      view,
      refs,
      commits: OnceCell::new(),
      tags: OnceCell::new(),
    })
  }

  /// Every native commit the store holds, read once.
  pub fn commits(&self) -> Result<&Commits, StoreError> {
    if let Some(commits) = self.commits.get() {
      return Ok(commits);
    }
    let read = Commits::read(&self.store)?;
    Ok(self.commits.get_or_init(|| read))
  }

  /// Every native tag the store holds, read once.
  pub fn tags(&self) -> Result<&Tags, StoreError> {
    if let Some(tags) = self.tags.get() {
      return Ok(tags);
    }
    let read = Tags::read(&self.store)?;
    Ok(self.tags.get_or_init(|| read))
  }

  /// A native commit the store holds, decoded.
  fn native_commit(&self, id: &NativeId) -> Result<Commit, StoreError> {
    decoded(id, &self.store.read_known(id)?.body)
  }

  /// A native tag the store holds, decoded.
  pub fn native_tag(&self, id: &NativeId) -> Result<Tag, StoreError> {
    Tag::decode(&self.store.read_known(id)?.body)
      .map_err(|why| StoreError::Corrupt(format!("the native tag {id}: {why}")))
  }

  /// The native commit or tag import derived from a preserved commit or tag
  /// of kind `kind`, if any: the object stored straight after it, where
  /// import puts it (storage.md §3.2), when that names it; otherwise
  /// whichever native object names it, found by reading every one.
  fn native_of(&self, preserved: &NativeId, kind: GitKind) -> Result<Option<NativeId>, StoreError> {
    match (kind, self.store.following(preserved)?) {
      (GitKind::Commit, Some((next, Type::NativeCommit)))
        if self.native_commit(&next)?.preserved == Some(*preserved) =>
      {
        return Ok(Some(next));
      }
      (GitKind::Tag, Some((next, Type::NativeTag)))
        if self.native_tag(&next)?.preserved == Some(*preserved) =>
      {
        return Ok(Some(next));
      }
      _ => {}
    }
    Ok(match kind {
      GitKind::Commit => self.commits()?.by_preserved.get(preserved).copied(),
      GitKind::Tag => self.tags()?.by_preserved.get(preserved).copied(),
      GitKind::Tree => None,
    })
  }

  /// The kind of a preserved Git commit or tag `id` is, `None` for anything
  /// else.
  fn preserved_history(&self, id: &NativeId) -> Result<Option<GitKind>, StoreError> {
    if self.store.held(id)? != Some(Type::Preserved) {
      return Ok(None);
    }
    let read = self.store.read_known(id)?;
    let kind = Preserved::decode(&read.body).map_err(StoreError::Corrupt)?.kind;
    Ok((kind != GitKind::Tree).then_some(kind))
  }

  /// The native commit or tag a preserved commit or tag derives into, if it
  /// is one and import derived one.
  fn native_form(&self, id: &NativeId) -> Result<Option<NativeId>, StoreError> {
    match self.preserved_history(id)? {
      Some(kind) => self.native_of(id, kind),
      None => Ok(None),
    }
  }

  /// Whether no command names `id`: a preserved commit or tag a native
  /// commit or tag derives from (commits.md §6).
  fn hidden(&self, id: &NativeId) -> Result<bool, StoreError> {
    Ok(self.native_form(id)?.is_some())
  }

  /// The ID a command names an object by (commits.md §6): a preserved
  /// commit's native commit and a preserved tag's native tag, where import
  /// derived one, and otherwise the object's own. A commit or tag with none,
  /// such as a carrier, keeps its preserved object's.
  pub fn named(&self, id: NativeId) -> GitResult<NativeId> {
    Ok(self.native_form(&id).map_err(store_error)?.unwrap_or(id))
  }

  /// An object as the commands show it: a native commit as the preserved
  /// Git commit it derives from, whose payload is the commit's Git encoding
  /// (commits.md §7), and a preserved commit a native commit derives from as
  /// no object at all.
  pub fn presented(&self, id: &NativeId) -> Result<Stored, StoreError> {
    let read = self.store.read(id)?;
    match read.kind {
      Type::NativeCommit => {
        match decoded(id, &read.body)?.preserved {
          Some(preserved) => self.store.read_known(&preserved),
          None => Err(StoreError::Unsupported(format!(
            "{id} is a commit made natively, and showing one is not implemented yet"
          ))),
        }
      }
      Type::NativeTag => match self.native_tag(id)?.preserved {
        Some(preserved) => self.store.read_known(&preserved),
        None => Err(StoreError::Unsupported(format!(
          "{id} is a tag made natively, and showing one is not implemented yet"
        ))),
      },
      Type::Preserved if self.hidden(id)? => Err(StoreError::NotFound(format!(
        "{id} is not an object this store names"
      ))),
      _ => Ok(read),
    }
  }

  /// The Git ID of an object a command names, in hex (ADR-0046, decision
  /// 5): its alias row's, a native commit's that of the preserved commit it
  /// derives from. An object with none, such as a ref snapshot or a commit
  /// made natively, is refused.
  pub fn git_id(&self, id: &NativeId) -> GitResult<String> {
    let mut object = *id;
    let preserved = match self.store.held(id).map_err(store_error)? {
      Some(Type::NativeCommit) => self.native_commit(id).map_err(store_error)?.preserved,
      Some(Type::NativeTag) => self.native_tag(id).map_err(store_error)?.preserved,
      _ => None,
    };
    if let Some(preserved) = preserved {
      object = preserved;
    }
    for algorithm in self.store.algorithms() {
      if let Some(digest) = self.store.git(algorithm, &object).map_err(store_error)? {
        return Ok(causet_store::id::hex(&digest));
      }
    }
    Err(GitError::new(
      "not-found",
      format!("{id} has no Git ID: it is no object imported from Git"),
    ))
  }

  /// The object a whole Git ID names here, through the alias map, a commit
  /// as its preserved commit (commits.md §6). `None` when the store has no
  /// alias row for it.
  fn git_object(&self, hex: &str) -> GitResult<Option<NativeId>> {
    let Some(digest) = digest_of(hex) else {
      return Ok(None);
    };
    for algorithm in self.store.algorithms() {
      if let Some(id) = alias(&self.store, algorithm, &digest)? {
        return Ok(Some(id));
      }
    }
    Ok(None)
  }

  /// The ID a command names the object a whole Git ID names by (commits.md
  /// §6), or `None` when the store has no alias row for it.
  pub fn git_named(&self, hex: &str) -> GitResult<Option<NativeId>> {
    match self.git_object(&hex.to_ascii_lowercase())? {
      Some(id) => Ok(Some(self.named(id)?)),
      None => Ok(None),
    }
  }

  /// The objects a prefix of an ID may name, of at least 4 lowercase hex
  /// digits: every object the store holds present but ref snapshots,
  /// annotations and the preserved commits no command names. Native commits
  /// are among them (commits.md §6).
  pub fn candidates(&self, prefix: &str) -> GitResult<Vec<NativeId>> {
    let found = self
      .store
      .matching(prefix, |kind| !matches!(kind, Type::Snapshot | Type::Annotation))
      .map_err(store_error)?;
    let mut kept = Vec::with_capacity(found.len());
    for id in found {
      if !self.hidden(&id).map_err(store_error)? {
        kept.push(id);
      }
    }
    Ok(kept)
  }

  /// A ref by its full name, followed through symbolic refs as Git's
  /// `resolve_ref` follows them: the name it ends at, and the object the
  /// snapshot records there, a commit as its preserved commit (`named` gives
  /// the ID a command shows). A symbolic ref to a ref the snapshot does not
  /// hold resolves to nothing.
  pub fn resolve_ref(&self, name: &[u8]) -> Option<(Vec<u8>, NativeId)> {
    match self.reach_ref(name) {
      Reached::Object(name, id) => Some((name, id)),
      Reached::Conflicted(_) | Reached::Nothing => None,
    }
  }

  /// The branches the snapshot's `HEAD` names, following its symbolic refs as
  /// `resolve_ref` does: the ones Git's `git branch -d` refuses to delete while
  /// they are checked out, a conflicted one included.
  pub fn head_branches(&self) -> Vec<Vec<u8>> {
    let mut branches = Vec::new();
    let mut name = b"HEAD".to_vec();
    for _ in 0..SYMREF_MAXDEPTH {
      let Ok(at) = self.refs.binary_search_by(|entry| entry.name.as_slice().cmp(&name)) else {
        break;
      };
      let RefTarget::Symbolic(target) = &self.refs[at].target else {
        break;
      };
      if let Some(branch) = target.strip_prefix(b"refs/heads/") {
        branches.push(branch.to_vec());
      }
      name = target.clone();
    }
    branches
  }

  /// `resolve_ref`, telling a conflicted name of the view, which is no ref,
  /// from no ref at all: it is a name that exists and names no one object.
  fn reach_ref(&self, name: &[u8]) -> Reached<'_> {
    let mut name = name.to_vec();
    for _ in 0..SYMREF_MAXDEPTH {
      let Ok(at) = self.refs.binary_search_by(|entry| entry.name.as_slice().cmp(&name)) else {
        return match Kind::of_reference(&name).and_then(|(kind, short)| self.view.name(kind, short)) {
          Some(held) if held.resolved().is_none() => Reached::Conflicted(held),
          _ => Reached::Nothing,
        };
      };
      match &self.refs[at].target {
        RefTarget::Direct(id) => return Reached::Object(name, *id),
        RefTarget::Symbolic(target) => name = target.clone(),
      }
    }
    Reached::Nothing
  }

  /// Git's `dwim_ref` for a revision: the object of the first ref a short
  /// name means by `RULES`, refused when that is a conflicted name, which
  /// shadows the later rules as a ref would.
  fn dwim_object(&self, short: &[u8]) -> GitResult<Option<NativeId>> {
    for (before, after) in RULES {
      match self.reach_ref(&[before.as_bytes(), short, after.as_bytes()].concat()) {
        Reached::Object(_, id) => return Ok(Some(id)),
        Reached::Conflicted(name) => {
          let deletable = name.kind != Kind::Branch || !self.head_branches().contains(&name.name);
          return Err(conflicted(name, deletable));
        }
        Reached::Nothing => {}
      }
    }
    Ok(None)
  }

  /// Git's `dwim_ref`: every ref a short name means by `RULES`, in their
  /// order, each as the name it resolves to and its object. The first is the
  /// one it names.
  pub fn dwim(&self, short: &[u8]) -> Vec<(Vec<u8>, NativeId)> {
    RULES
      .iter()
      .filter_map(|(before, after)| {
        self.resolve_ref(&[before.as_bytes(), short, after.as_bytes()].concat())
      })
      .collect()
  }

  /// Git's `shorten_unambiguous_ref`: the shortest name by `RULES` that no
  /// earlier rule (every other rule, when `strict`) resolves to another ref.
  pub fn shorten(&self, full: &[u8], strict: bool) -> Vec<u8> {
    for rule in (1..RULES.len()).rev() {
      let (before, after) = RULES[rule];
      let Some(short) = full
        .strip_prefix(before.as_bytes())
        .and_then(|rest| rest.strip_suffix(after.as_bytes()))
      else {
        continue;
      };
      let checked = if strict { RULES.len() } else { rule };
      let ambiguous = (0..checked).filter(|other| *other != rule).any(|other| {
        let (before, after) = RULES[other];
        self
          .resolve_ref(&[before.as_bytes(), short, after.as_bytes()].concat())
          .is_some()
      });
      if !ambiguous {
        return short.to_vec();
      }
    }
    full.to_vec()
  }

  /// An object's type, as `object` gives it, refused when it is one no name
  /// or fact may name (operations.md §7): an operation, which only its
  /// children and the heads directory name, so that nothing an exchange
  /// sends reaches the operation log; a fact or a fact-log entry, which the
  /// fact log alone names; and a snapshot or an annotation, which no command
  /// names. `shown` is how the command was given it.
  pub fn nameable(&self, id: &NativeId, shown: &[u8], by: Namer) -> GitResult<Option<Object>> {
    let kind = self.object(id)?;
    let refused = match kind {
      Some(Object::Operation) => "an operation",
      Some(Object::Fact) => "a fact",
      Some(Object::FactLogEntry) => "a fact-log entry",
      Some(Object::Snapshot) => "a ref snapshot",
      Some(Object::Annotation) => "an annotation",
      _ => return Ok(kind),
    };
    let by = match by {
      Namer::Name => "name",
      Namer::Fact => "fact",
    };
    Err(GitError::new(
      "invalid-identifier",
      format!(
        "'{}' is {refused}, which no {by} may name (docs/native-history/operations.md §7).",
        String::from_utf8_lossy(shown)
      ),
    ))
  }

  /// An object's type, or `None` when the store does not hold it, or holds
  /// it as a preserved commit no command names.
  pub fn object(&self, id: &NativeId) -> GitResult<Option<Object>> {
    let kind = self.kind(id)?;
    if matches!(kind, Some(Object::Commit | Object::Tag)) && self.hidden(id).map_err(store_error)? {
      return Ok(None);
    }
    Ok(kind)
  }

  /// An object's type, a preserved commit's included, or `None` when the
  /// store does not hold it.
  fn kind(&self, id: &NativeId) -> GitResult<Option<Object>> {
    Ok(Some(match self.store.held(id).map_err(store_error)? {
      None => return Ok(None),
      Some(Type::Content) => Object::Blob,
      Some(Type::Tree) => Object::Tree,
      Some(Type::Snapshot) => Object::Snapshot,
      Some(Type::Annotation) => Object::Annotation,
      Some(Type::NativeCommit) => Object::Commit,
      Some(Type::NativeTag) => Object::Tag,
      Some(Type::Fact) => Object::Fact,
      Some(Type::FactLogEntry) => Object::FactLogEntry,
      Some(Type::Operation) => Object::Operation,
      Some(Type::Preserved) => match self.preserved(id)?.kind {
        GitKind::Commit => Object::Commit,
        GitKind::Tag => Object::Tag,
        GitKind::Tree => Object::Tree,
      },
    }))
  }

  fn preserved(&self, id: &NativeId) -> GitResult<Preserved> {
    let read = self.store.read_known(id).map_err(store_error)?;
    Preserved::decode(&read.body).map_err(corrupt)
  }

  /// What a commit or tag is built on: a native commit's tree, or what the
  /// first header line of one kept in Git's encoding names through the alias
  /// map, a commit's tree or a tag's object, a commit as its preserved commit
  /// (`named` gives the ID a command shows).
  fn built_on(&self, id: &NativeId) -> GitResult<NativeId> {
    match self.store.held(id).map_err(store_error)? {
      Some(Type::NativeCommit) => return Ok(self.native_commit(id).map_err(store_error)?.tree),
      Some(Type::NativeTag) => return Ok(self.native_tag(id).map_err(store_error)?.target),
      _ => {}
    }
    let preserved = self.preserved(id)?;
    let first = preserved.header_ids().into_iter().find(|header| header.first);
    let built_on = match first {
      Some(header) => alias(&self.store, preserved.algorithm, &header.digest)?,
      None => None,
    };
    built_on.ok_or_else(|| {
      GitError::new(
        "not-found",
        format!(
          "the {} {id} names no imported object to build on",
          preserved.kind.name()
        ),
      )
    })
  }

  /// What a tag names, from its first line, as a command names it.
  pub fn tagged(&self, tag: &NativeId) -> GitResult<NativeId> {
    self.named(self.built_on(tag)?)
  }

  /// A commit's parents, in order, as a command names them: a native
  /// commit's own, or those one kept in Git's encoding names, through the
  /// alias map.
  pub fn parents(&self, commit: &NativeId) -> GitResult<Vec<NativeId>> {
    if self.store.held(commit).map_err(store_error)? == Some(Type::NativeCommit) {
      return Ok(self.native_commit(commit).map_err(store_error)?.parents);
    }
    let preserved = self.preserved(commit)?;
    preserved
      .header_ids()
      .into_iter()
      .filter(|header| !header.first)
      .map(|header| {
        let parent = alias(&self.store, preserved.algorithm, &header.digest)?
          .ok_or_else(|| corrupt(format!("the commit {commit} names a parent that was not imported")))?;
        self.named(parent)
      })
      .collect()
  }

  /// Follows tags, guarding against a cycle only a damaged alias map makes,
  /// to an object as a command names it. A commit passed through on the way,
  /// as a tag's on the way to its tree, is not named, which would cost a
  /// lookup of its native commit.
  fn peeling(&self, id: NativeId, step: impl Fn(Object) -> bool) -> GitResult<(NativeId, Option<Object>)> {
    let mut id = id;
    let mut seen = std::collections::HashSet::new();
    let mut kind = self.kind(&id)?;
    loop {
      match kind {
        Some(found) if step(found) => {
          if !seen.insert(id) {
            return Err(corrupt(format!("{id} names itself through the alias map")));
          }
          id = self.built_on(&id)?;
          kind = self.kind(&id)?;
        }
        Some(Object::Commit | Object::Tag) => return Ok((self.named(id)?, kind)),
        _ => return Ok((id, kind)),
      }
    }
  }

  /// Git's `deref_tag`: through tags to what they name.
  pub fn deref_tags(&self, id: NativeId) -> GitResult<(NativeId, Option<Object>)> {
    self.peeling(id, |kind| kind == Object::Tag)
  }

  /// Git's `lookup_commit_reference`: the commit a name peels to through
  /// tags, if it is one.
  pub fn commit_of(&self, id: NativeId) -> GitResult<Option<NativeId>> {
    Ok(match self.deref_tags(id)? {
      (commit, Some(Object::Commit)) => Some(commit),
      _ => None,
    })
  }

  /// Git's `read_object_with_reference` for a tree: through tags and a
  /// commit's tree to a tree.
  pub fn tree_of(&self, id: NativeId) -> GitResult<NativeId> {
    match self.peeling(id, |kind| matches!(kind, Object::Tag | Object::Commit))? {
      (tree, Some(Object::Tree)) => Ok(tree),
      _ => Err(GitError::new("not-found", "not a tree object")),
    }
  }

  /// Git's `peel_to_type`: through tags, and a commit to its tree, to an
  /// object of type `want`.
  fn peel_to(&self, id: NativeId, want: Object) -> GitResult<Option<NativeId>> {
    let (id, kind) = self.peeling(id, |kind| {
      kind != want && (kind == Object::Tag || (kind == Object::Commit && want != Object::Commit))
    })?;
    Ok((kind == Some(want)).then_some(id))
  }

  /// The object a name means, or a `not-found` naming it as Git does.
  pub fn resolve(&self, name: &[u8]) -> GitResult<NativeId> {
    self.resolve_as(name, Hint::Any)
  }

  /// `resolve`, with the type a context expects, which chooses among
  /// objects a short ID is a prefix of. What it resolves to is named as a
  /// command names it; on the way, a ref's commit is its preserved commit,
  /// which costs no lookup of its native commit when a tree is what is
  /// sought.
  pub fn resolve_as(&self, name: &[u8], hint: Hint) -> GitResult<NativeId> {
    self.named(self.resolve_raw(name, hint)?)
  }

  /// The tree a tree-ish names (`tree_of`), resolved without naming the
  /// commit on the way, whose native commit takes every index to find.
  pub fn resolve_tree(&self, name: &[u8]) -> GitResult<NativeId> {
    self.tree_of(self.resolve_raw(name, Hint::Any)?)
  }

  fn resolve_raw(&self, name: &[u8], hint: Hint) -> GitResult<NativeId> {
    let shown = String::from_utf8_lossy(name).into_owned();
    let not_valid = || GitError::new("not-found", format!("Not a valid object name {shown}"));
    if name.first() == Some(&b':') {
      return Err(unsupported(format!(
        "'{shown}': a path in the index, or a commit found by its message,"
      )));
    }
    let mut depth = 0;
    let colon = name.iter().position(|&byte| {
      match byte {
        b'{' => depth += 1,
        b'}' if depth > 0 => depth -= 1,
        b':' if depth == 0 => return true,
        _ => {}
      }
      false
    });
    let Some(colon) = colon else {
      return self.get_as(name, hint)?.ok_or_else(not_valid);
    };
    let (revision, path) = (&name[..colon], &name[colon + 1..]);
    let tree = self.get_as(revision, Hint::Treeish)?.ok_or_else(not_valid)?;
    let tree = self.tree_of(tree)?;
    self.lookup(tree, path, revision)
  }

  /// Git's `get_oid_1`: a name without `:<path>`, or `None` when it names
  /// nothing.
  fn get_as(&self, name: &[u8], hint: Hint) -> GitResult<Option<NativeId>> {
    // `<rev>~<n>` and `<rev>^<n>`; a bare `~` or `^` is 1.
    let digits = name.iter().rev().take_while(|byte| byte.is_ascii_digit()).count();
    let before = name.len() - digits;
    if before > 0 && matches!(name[before - 1], b'~' | b'^') {
      let suffix = name[before - 1];
      let number = match digits {
        0 => 1,
        _ => match std::str::from_utf8(&name[before..])
          .ok()
          .and_then(|text| text.parse::<u32>().ok())
          .filter(|number| *number <= i32::MAX as u32)
        {
          Some(number) => number as usize,
          None => return Ok(None),
        },
      };
      let Some(base) = self.get_as(&name[..before - 1], Hint::Committish)? else {
        return Ok(None);
      };
      let Some(commit) = self.commit_of(base)? else {
        return Ok(None);
      };
      if suffix == b'^' {
        return Ok(match number {
          0 => Some(commit),
          _ => self.parents(&commit)?.get(number - 1).copied(),
        });
      }
      let mut at = commit;
      for _ in 0..number {
        match self.parents(&at)?.first() {
          Some(parent) => at = *parent,
          None => return Ok(None),
        }
      }
      return Ok(Some(at));
    }
    // `<rev>^{<type>}` and `<rev>^{}`. Git's `peel_onion` takes the type as a
    // prefix of what follows the last `^{`, up to its own `}`.
    if name.len() >= 4
      && name.ends_with(b"}")
      && let Some(open) = (1..name.len()).rev().find(|&at| name[at] == b'{' && name[at - 1] == b'^')
    {
      let rest = &name[open + 1..];
      let (want, word): (Option<Object>, &[u8]) = if rest.starts_with(b"commit}") {
        (Some(Object::Commit), b"commit")
      } else if rest.starts_with(b"tag}") {
        (Some(Object::Tag), b"tag")
      } else if rest.starts_with(b"tree}") {
        (Some(Object::Tree), b"tree")
      } else if rest.starts_with(b"blob}") {
        (Some(Object::Blob), b"blob")
      } else if rest.starts_with(b"object}") {
        (None, b"object")
      } else if rest.starts_with(b"}") {
        (None, b"")
      } else if rest.starts_with(b"/") {
        return Err(unsupported(format!(
          "'{}': finding a commit by its message",
          String::from_utf8_lossy(name)
        )));
      } else {
        return Ok(None);
      };
      let inner = match want {
        Some(Object::Commit) => Hint::Committish,
        Some(Object::Tree) => Hint::Treeish,
        _ => Hint::Any,
      };
      let Some(base) = self.get_as(&name[..open - 1], inner)? else {
        return Ok(None);
      };
      if self.kind(&base)?.is_none() {
        return Ok(None);
      }
      return match (want, word) {
        (Some(want), _) => self.peel_to(base, want),
        (None, b"object") => Ok(Some(base)),
        (None, _) => Ok(Some(self.deref_tags(base)?.0)),
      };
    }
    let text = std::str::from_utf8(name).ok();
    let hex = text.filter(|text| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if let Some(hex) = hex {
      let lower = hex.to_ascii_lowercase();
      let native = (hex.len() == 64).then(|| NativeId::from_hex(&lower)).flatten();
      if let Some(id) = native
        && self.store.held(&id).map_err(store_error)?.is_some()
      {
        // A preserved commit a native commit derives from is named by
        // nothing (commits.md §6).
        if self.hidden(&id).map_err(store_error)? {
          return Ok(None);
        }
        return Ok(Some(id));
      }
      // A whole Git ID names what import made of its object (commits.md §6).
      if let Some(id) = self.git_object(&lower)? {
        return Ok(Some(id));
      }
      // A whole native ID names itself, held or not, as a whole Git ID does.
      if native.is_some() {
        return Ok(native);
      }
    }
    if name.windows(2).any(|pair| pair == b"@{") {
      return Err(unsupported(format!(
        "'{}': a reflog entry or an upstream",
        String::from_utf8_lossy(name)
      )));
    }
    let short: &[u8] = if name == b"@" { b"HEAD" } else { name };
    if let Some(id) = self.dwim_object(short)? {
      return Ok(Some(id));
    }
    // Git's `get_describe_name`: `<tag>-<n>-g<hex>`, as `git describe`
    // prints it, names the commit its hex is a prefix of.
    let described = |before: &[u8]| {
      let digits = before.iter().rev().take_while(|byte| byte.is_ascii_digit()).count();
      digits > 0 && before.len() > digits + 1 && before[before.len() - digits - 1] == b'-'
    };
    for at in (2..name.len()).rev() {
      if !name[at].is_ascii_hexdigit() {
        if name[at] == b'g' && name[at - 1] == b'-' && described(&name[..at - 1]) {
          let prefix = String::from_utf8_lossy(&name[at + 1..]).into_owned();
          if let Some(id) = self.short(&prefix, Hint::Commit)? {
            return Ok(Some(id));
          }
          break;
        }
      }
    }
    match hex {
      Some(prefix) => self.short(prefix, hint),
      None => Ok(None),
    }
  }

  /// Git's `get_short_oid`: the object a prefix of at least 4 hex digits
  /// names, of the `candidates`. Of several, the one alone of the type
  /// `hint` asks for.
  fn short(&self, prefix: &str, hint: Hint) -> GitResult<Option<NativeId>> {
    if prefix.len() < 4 || !prefix.bytes().all(|byte| byte.is_ascii_hexdigit()) {
      return Ok(None);
    }
    let found = self.candidates(&prefix.to_ascii_lowercase())?;
    let ambiguous = || {
      GitError::new(
        "ambiguous-match",
        format!("short object ID {prefix} is ambiguous"),
      )
    };
    match found.as_slice() {
      [] => return Ok(None),
      [id] => return Ok(Some(*id)),
      _ if hint == Hint::Any => return Err(ambiguous()),
      _ => {}
    }
    let mut fitting = Vec::new();
    for id in &found {
      if self.fits(id, hint)? {
        fitting.push(*id);
      }
    }
    match fitting.as_slice() {
      [id] => Ok(Some(*id)),
      _ => Err(ambiguous()),
    }
  }

  /// Git's `disambiguate_*_only`: whether an object is of the type a hint
  /// asks for, a tag counting as what it peels to.
  fn fits(&self, id: &NativeId, hint: Hint) -> GitResult<bool> {
    let kind = self.object(id)?;
    Ok(match hint {
      Hint::Any => true,
      Hint::Commit => kind == Some(Object::Commit),
      Hint::Committish | Hint::Treeish => {
        let peeled = match kind {
          Some(Object::Tag) => self.deref_tags(*id)?.1,
          other => other,
        };
        peeled == Some(Object::Commit) || (hint == Hint::Treeish && peeled == Some(Object::Tree))
      }
    })
  }

  /// A path looked up through trees from `tree`, as Git's `get_tree_entry`
  /// does; an empty path is the tree itself.
  fn lookup(&self, tree: NativeId, path: &[u8], revision: &[u8]) -> GitResult<NativeId> {
    let missing = || {
      GitError::new(
        "not-found",
        format!(
          "path '{}' does not exist in '{}'",
          String::from_utf8_lossy(path),
          String::from_utf8_lossy(revision)
        ),
      )
    };
    let (mut tree, mut rest) = (tree, path);
    loop {
      if rest.is_empty() {
        return Ok(tree);
      }
      let read = self.store.read_known(&tree).map_err(store_error)?;
      let entries = listing(self, &read.kind, &read.body)?.ok_or_else(missing)?;
      // Git's `find_tree_entry`: entries are taken to be in Git's order, so the
      // search ends at the first name past the one sought.
      let mut next = None;
      for entry in &entries {
        let length = entry.name.len();
        if length > rest.len() {
          continue;
        }
        match rest[..length].cmp(&entry.name) {
          std::cmp::Ordering::Greater => continue,
          std::cmp::Ordering::Less => break,
          std::cmp::Ordering::Equal => {}
        }
        if length == rest.len() {
          return found(entry);
        }
        if rest[length] != b'/' {
          continue;
        }
        if entry.mode & 0o170000 != 0o040000 {
          break;
        }
        if length + 1 == rest.len() {
          return found(entry);
        }
        next = Some((entry.target, &rest[length + 1..]));
        break;
      }
      let (target, remaining) = next.ok_or_else(missing)?;
      tree = target.ok_or_else(missing)?;
      rest = remaining;
    }
  }
}

fn found(entry: &Listed) -> GitResult<NativeId> {
  entry.target.ok_or_else(|| {
    unsupported(format!(
      "Naming {}, a submodule link to the commit {} of another repository,",
      String::from_utf8_lossy(&entry.name),
      entry.shown
    ))
  })
}

/// A native commit's body decoded; one that does not decode is corrupt.
fn decoded(id: &NativeId, body: &[u8]) -> Result<Commit, StoreError> {
  Commit::decode(body).map_err(|why| StoreError::Corrupt(format!("the native commit {id}: {why}")))
}

/// The bytes an even number of hex digits spell.
fn digest_of(hex: &str) -> Option<Vec<u8>> {
  if hex.len() % 2 != 0 {
    return None;
  }
  (0..hex.len())
    .step_by(2)
    .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).ok())
    .collect()
}
