//! Undoing an operation (docs/native-history/operations.md §2.6, #425): the
//! view the current one leaves once an operation's change is reversed. Each
//! name is merged 3-way from the operation's view to the view before it, so
//! a name nothing moved since goes back and one moved since is conflicted;
//! each fact-log chain trades the operation's heads for its parents'.

use causet_history::action::{ActionActor, Time};
use causet_history::actor::Kind as ActorKind;
use causet_history::fact_log::{Entry, Scope};
use causet_history::names::{Kind, Name, Target, Value};
use causet_history::op_log;
use causet_history::operation::{Operation, View};
use causet_history::undo;
use causet_store::id::{GitAlgorithm, NativeId, Type};
use causet_store::objects::Snapshot;
use causet_store::store::{Store, StoreWriter};
use std::path::{Path, PathBuf};

fn scratch(name: &str) -> PathBuf {
  let directory = std::env::temp_dir().join(format!("causet-undo-test-{}-{name}", std::process::id()));
  let _ = std::fs::remove_dir_all(&directory);
  directory
}

fn no_refs() -> Snapshot {
  Snapshot::new(GitAlgorithm::Sha1, Vec::new()).unwrap()
}

/// An object ID that stands for a commit: undoing reads no target.
fn commit(label: &str) -> NativeId {
  NativeId::of(Type::Tree, label.as_bytes())
}

fn branch(name: &str, target: NativeId) -> Name {
  Name { kind: Kind::Branch, name: name.as_bytes().to_vec(), local: false, value: Value::Resolved(Target::Object(target)) }
}

fn names(names: Vec<Name>) -> View {
  View { shared: Vec::new(), local: Vec::new(), names }
}

/// A store whose import left `view`; the import's operation.
fn imported(root: &Path, view: View) -> NativeId {
  let mut writer = StoreWriter::create(root, GitAlgorithm::Sha1).unwrap();
  let id = writer.put_metadata(Type::Operation, &Operation::import(Vec::new(), view).encode()).unwrap();
  writer.finish_with_head(&no_refs(), &id, &[]).unwrap();
  id
}

/// Writes the operation after `parent` that leaves `view`; its ID and the
/// operation.
fn write(root: &Path, parent: NativeId, view: View, seconds: u64) -> (NativeId, Operation) {
  let operation = Operation {
    parents: vec![parent],
    actor: Some(ActionActor { actor: "Ada Lovelace <ada@example.com>".into(), kind: Some(ActorKind::Human), on_behalf_of: None }),
    time: Some(Time { seconds, offset: 0 }),
    command: vec![b"branch".to_vec()],
    view,
  };
  (op_log::write(root, &operation, &[]).unwrap(), operation)
}

/// A shared fact-log entry after `parents` that adds the fact `label` stands
/// for: the body and its ID.
fn entry(parents: &[NativeId], label: &str) -> (Vec<u8>, NativeId) {
  let entry = Entry { scope: Scope::Shared, parents: parents.to_vec(), adds: vec![NativeId::of(Type::Fact, label.as_bytes())], retires: Vec::new(), actor: None, time: None };
  let body = entry.encode();
  let id = NativeId::of(Type::FactLogEntry, &body);
  (body, id)
}

/// Writes the import-like operation after `parent` that leaves `view` and
/// holds `entries`.
fn write_with(root: &Path, parent: NativeId, view: View, entries: &[&[u8]]) -> (NativeId, Operation) {
  let operation = Operation::import(vec![parent], view);
  let others: Vec<(Type, &[u8])> = entries.iter().map(|body| (Type::FactLogEntry, *body)).collect();
  (op_log::write(root, &operation, &others).unwrap(), operation)
}

fn shared(heads: Vec<NativeId>, names: Vec<Name>) -> View {
  View { shared: heads, local: Vec::new(), names }
}

#[test]
fn undoing_a_branch_move_moves_it_back() {
  let root = scratch("move");
  let import = imported(&root, names(vec![branch("main", commit("a"))]));
  let (_, moved) = write(&root, import, names(vec![branch("main", commit("b"))]), 100);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &moved.view, &moved).unwrap().expect("an operation with a parent");
  assert_eq!(undone.view.names, vec![branch("main", commit("a"))]);
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_a_deletion_brings_the_name_back_and_undoing_a_creation_removes_it() {
  let root = scratch("delete");
  let import = imported(&root, names(vec![branch("main", commit("a")), branch("topic", commit("t"))]));
  let (deleted_id, deleted) = write(&root, import, names(vec![branch("main", commit("a"))]), 100);
  let (_, created) = write(&root, deleted_id, names(vec![branch("main", commit("a")), branch("new", commit("n"))]), 101);
  let store = Store::open(&root).unwrap();
  // Undoing the deletion from the view the creation left keeps `new`.
  let undone = undo::undone(&store, &created.view, &deleted).unwrap().unwrap();
  assert_eq!(undone.view.names, vec![branch("main", commit("a")), branch("new", commit("n")), branch("topic", commit("t"))]);
  let undone = undo::undone(&store, &created.view, &created).unwrap().unwrap();
  assert_eq!(undone.view.names, vec![branch("main", commit("a"))]);
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_a_move_of_a_name_moved_again_since_conflicts_it() {
  let root = scratch("moved-since");
  let import = imported(&root, names(vec![branch("main", commit("a")), branch("other", commit("o"))]));
  let (moved_id, moved) = write(&root, import, names(vec![branch("main", commit("b")), branch("other", commit("o"))]), 100);
  let (_, again) = write(&root, moved_id, names(vec![branch("main", commit("c")), branch("other", commit("p"))]), 101);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &again.view, &moved).unwrap().unwrap();
  // `main` names the current view's side first, then the one before the
  // move, and removes what the move left; `other`, which the undone move
  // never touched, stays where it is now.
  let main = undone.view.name(Kind::Branch, b"main").unwrap();
  assert_eq!(
    main.value,
    Value::Conflicted { adds: vec![Some(Target::Object(commit("c"))), Some(Target::Object(commit("a")))], removes: vec![Some(Target::Object(commit("b")))] }
  );
  assert_eq!(undone.view.name(Kind::Branch, b"other"), Some(&branch("other", commit("p"))));
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_a_local_mark_takes_it_off() {
  let root = scratch("mark");
  let import = imported(&root, names(vec![branch("main", commit("a"))]));
  let mut marked = branch("main", commit("a"));
  marked.local = true;
  let (_, marking) = write(&root, import, names(vec![marked]), 100);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &marking.view, &marking).unwrap().unwrap();
  assert_eq!(undone.view.names, vec![branch("main", commit("a"))]);
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn the_operation_that_made_the_store_cannot_be_undone() {
  let root = scratch("root");
  let import = imported(&root, names(vec![branch("main", commit("a"))]));
  let store = Store::open(&root).unwrap();
  let operation = Operation::read(&store, &import).unwrap();
  assert!(undo::undone(&store, &operation.view, &operation).unwrap().is_none());
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_a_fact_addition_puts_the_chain_back_at_the_heads_before_it() {
  let root = scratch("facts");
  let (first, p) = entry(&[], "first");
  let import = imported(&root, names(Vec::new()));
  let (start_id, _) = write_with(&root, import, shared(vec![p], Vec::new()), &[&first]);
  let (second, e) = entry(&[p], "second");
  let (_, added) = write_with(&root, start_id, shared(vec![e], Vec::new()), &[&second]);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &added.view, &added).unwrap().unwrap();
  assert_eq!(undone.view.shared, vec![p]);
  assert!(undone.kept.is_empty());
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_a_fact_addition_that_later_entries_build_on_keeps_them_and_says_so() {
  let root = scratch("facts-built-on");
  let (first, p) = entry(&[], "first");
  let import = imported(&root, names(Vec::new()));
  let (start_id, _) = write_with(&root, import, shared(vec![p], Vec::new()), &[&first]);
  let (second, e) = entry(&[p], "second");
  let (added_id, added) = write_with(&root, start_id, shared(vec![e], Vec::new()), &[&second]);
  let (third, f) = entry(&[e], "third");
  let (_, later) = write_with(&root, added_id, shared(vec![f], Vec::new()), &[&third]);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &later.view, &added).unwrap().unwrap();
  // The entry before the addition is an ancestor of the later one, so the
  // later one alone stays the head, and the added fact stays current.
  assert_eq!(undone.view.shared, vec![f]);
  assert_eq!(undone.kept, vec![Scope::Shared]);
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_an_undo_of_a_fact_addition_adds_the_facts_back_and_keeps_nothing() {
  let root = scratch("facts-redo");
  let (first, p) = entry(&[], "first");
  let import = imported(&root, names(Vec::new()));
  let (start_id, _) = write_with(&root, import, shared(vec![p], Vec::new()), &[&first]);
  let (second, e) = entry(&[p], "second");
  let (added_id, added) = write_with(&root, start_id, shared(vec![e], Vec::new()), &[&second]);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &added.view, &added).unwrap().unwrap();
  let (_, undoing) = write(&root, added_id, undone.view, 100);
  // The undo moved the chain back, so it added no entry: undoing it moves
  // the chain forward again, and no fact it added stays.
  let store = Store::open(&root).unwrap();
  let redone = undo::undone(&store, &undoing.view, &undoing).unwrap().unwrap();
  assert_eq!(redone.view.shared, vec![e]);
  assert!(redone.kept.is_empty());
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_an_operation_that_left_a_chain_alone_never_brings_back_facts_undone_since() {
  let root = scratch("facts-undone-since");
  let (first, p) = entry(&[], "first");
  let import = imported(&root, names(vec![branch("main", commit("a"))]));
  let (start_id, _) = write_with(&root, import, shared(vec![p], vec![branch("main", commit("a"))]), &[&first]);
  let (second, e) = entry(&[p], "second");
  let (added_id, added) = write_with(&root, start_id, shared(vec![e], vec![branch("main", commit("a"))]), &[&second]);
  let (moved_id, moved) = write(&root, added_id, shared(vec![e], vec![branch("main", commit("b"))]), 100);
  // The addition is undone after the move: the chain is back at `p`.
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &moved.view, &added).unwrap().unwrap();
  assert_eq!(undone.view.shared, vec![p]);
  let (_, undoing) = write(&root, moved_id, undone.view, 101);
  // Undoing the move, which left the chain alone, keeps it at `p`.
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &undoing.view, &moved).unwrap().unwrap();
  assert_eq!(undone.view.shared, vec![p]);
  assert_eq!(undone.view.names, vec![branch("main", commit("a"))]);
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn undoing_an_operation_that_left_a_chain_alone_leaves_it_where_it_is_now() {
  let root = scratch("facts-untouched");
  let (first, p) = entry(&[], "first");
  let import = imported(&root, names(vec![branch("main", commit("a"))]));
  let (start_id, _) = write_with(&root, import, shared(vec![p], vec![branch("main", commit("a"))]), &[&first]);
  let (moved_id, moved) = write(&root, start_id, shared(vec![p], vec![branch("main", commit("b"))]), 100);
  let (second, e) = entry(&[p], "second");
  let (_, later) = write_with(&root, moved_id, shared(vec![e], vec![branch("main", commit("b"))]), &[&second]);
  let store = Store::open(&root).unwrap();
  let undone = undo::undone(&store, &later.view, &moved).unwrap().unwrap();
  assert_eq!(undone.view.shared, vec![e]);
  assert!(undone.kept.is_empty());
  assert_eq!(undone.view.names, vec![branch("main", commit("a"))]);
  let _ = std::fs::remove_dir_all(&root);
}
