//! Undoing an operation (docs/native-history/operations.md §2.6, ADR-0047
//! decision 12, #425): the view the current one leaves once an operation's
//! change is reversed, which `cst op undo` writes as an operation of its own.
//!
//! An operation records only the view it leaves, so its change is the step
//! from the view before it, its parents' merge, to its own. Undoing merges
//! each name 3-way from the operation's view (§3.3), with the current view
//! and the view before it as the two sides: a name nothing moved since goes
//! back, and one moved since is conflicted, as a concurrent move would be.
//!
//! Facts are never merged 3-way: their log is joined by union. Each chain's
//! heads are instead the current heads, less the operation's, with the heads
//! before it, less any that is an ancestor of another; a chain the operation
//! left alone stays as it is now. When nothing has
//! built on the entries the operation added, its facts go back; when later
//! entries have, they and the facts the operation added stay, and the chain
//! is reported as kept. Undoing writes no entry: native fact writes only add
//! (facts.md §4.4), and whether undo should retire the facts later entries
//! keep is #526's.

use crate::fact_log::{self, Scope};
use crate::merge;
use crate::op_log;
use crate::operation::{Operation, View};
use causet_store::StoreError;
use causet_store::id::NativeId;
use causet_store::store::Store;
use std::collections::HashSet;

/// What undoing an operation leaves.
#[derive(Debug)]
pub struct Undone {
  /// The current view with the operation's change reversed.
  pub view: View,
  /// The chains, shared before local, where entries written since build on
  /// those the operation added, so the facts it added stay current.
  pub kept: Vec<Scope>,
}

/// The view `current` leaves once `operation`'s change is reversed; `None`
/// for an operation with no parent, import's into a new store, whose undoing
/// would leave no name at all.
pub fn undone(store: &Store, current: &View, operation: &Operation) -> Result<Option<Undone>, StoreError> {
  if operation.parents.is_empty() {
    return Ok(None);
  }
  let before = op_log::merged(store, &operation.parents)?;
  // The chains' heads the merge would join are replaced below.
  let mut view = merge::views(&operation.view, &[current, &before], Ok::<_, StoreError>)?;
  let mut kept = Vec::new();
  let (shared, kept_shared) = chain(store, &current.shared, &operation.view.shared, &before.shared)?;
  let (local, kept_local) = chain(store, &current.local, &operation.view.local, &before.local)?;
  for (scope, was_kept) in [(Scope::Shared, kept_shared), (Scope::Local, kept_local)] {
    if was_kept {
      kept.push(scope);
    }
  }
  view.shared = shared;
  view.local = local;
  Ok(Some(Undone { view, kept }))
}

/// One chain's heads once the operation's change to them is reversed:
/// `current` less the operation's heads `undone`, with the heads `before`
/// it, less any that is an ancestor of another, or `current` as it is when
/// the operation left the chain alone; and whether the heads left still
/// reach an entry the operation added.
fn chain(store: &Store, current: &[NativeId], undone: &[NativeId], before: &[NativeId]) -> Result<(Vec<NativeId>, bool), StoreError> {
  if undone == before {
    return Ok((current.to_vec(), false));
  }
  let mut heads: Vec<NativeId> = current.iter().filter(|head| !undone.contains(head)).copied().collect();
  heads.extend(before.iter().copied());
  let heads = fact_log::without_ancestors(store, &heads)?;
  // The entries the operation added are those its heads reach and the heads
  // before it do not: none when it moved the chain back, as an undo does.
  let earlier = reached(store, before)?;
  let added: HashSet<NativeId> = reached(store, undone)?.difference(&earlier).copied().collect();
  let kept = !added.is_empty() && !reached(store, &heads)?.is_disjoint(&added);
  Ok((heads, kept))
}

/// The entries `from` reach, themselves included.
fn reached(store: &Store, from: &[NativeId]) -> Result<HashSet<NativeId>, StoreError> {
  let mut seen: HashSet<NativeId> = HashSet::new();
  let mut stack: Vec<NativeId> = from.to_vec();
  while let Some(id) = stack.pop() {
    if seen.insert(id) {
      stack.extend(fact_log::read_entry(store, &id)?.parents);
    }
  }
  Ok(seen)
}
