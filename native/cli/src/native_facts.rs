//! cst's records in a native repository (#419; ADR-0047 decisions 5-8,
//! docs/native-history/facts.md): the fact log as a record source, so that
//! `cst provenance` and `cst receipts` read facts through the same readers
//! as in a Git-backed repository, and native history as the commits
//! `cst provenance` inspects; and `cst provenance declare` and
//! `cst provenance review`, which record provenance facts (#426, facts.md
//! §4.4). None starts a Git process.
//!
//! The source hands over every current fact of state `00` that a note held,
//! one container per subject, as the notes hand over every record: the
//! readers judge them as they judge a note's records. A parked fact is no
//! record, and no reader is handed one (facts.md §3.3).
//!
//! Each write is a provenance fact, one shared entry that adds it, and one
//! operation, the fact recorded by the actor `--actor` or `CAUSET_AGENT`
//! names.

use crate::commit::{Actor, provenance_record};
use crate::native::{print, report};
use crate::native_inspection::lossy;
use crate::native_log;
use crate::native_operations::{self, ActorOptions};
use crate::native_repository::{bytes_of, corrupt, listing};
use crate::native_revision::{Namer, Repository};
use crate::notes::NOTE_SCHEMA;
use crate::notes_write::rewritten_note;
use crate::parsed::Parsed;
use crate::provenance::{CommitReads, PROVENANCE_SCHEMA};
use crate::record_source::{Container, RecordSource};
use causet_engine::errors::{GitError, GitResult};
use causet_engine::locations::{CURRENT_NAMES, LEGACY_NAMES};
use causet_history::action::ActionActor;
use causet_history::catalog::Catalogs;
use causet_history::fact::{Fact, Reason};
use causet_history::fact_log::{self, Entry, Scope};
use causet_history::notes::{combined, native_id_in};
use causet_import::store_error;
use causet_model::canonical::canonical_json;
use causet_model::js::get;
use causet_model::json::{self, Object as JsonObject, Value};
use causet_model::note::NoteText;
use causet_model::schemas::object_id_fields;
use causet_store::id::{NativeId, Type};
use causet_store::objects::RefTarget;
use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;

/// The fact log of a native repository, as a record source.
pub struct FactLog<'a> {
  repository: &'a Repository,
}

impl<'a> FactLog<'a> {
  pub fn of(repository: &'a Repository) -> FactLog<'a> {
    FactLog { repository }
  }

  /// One `causet.note/v1` container per subject, in byte order of the
  /// subject's Git ID as Git lists notes, its records in order of
  /// `createdAt`, then of their bytes.
  fn containers_of(&self, by_subject: BTreeMap<NativeId, Vec<Vec<u8>>>) -> GitResult<Vec<Container>> {
    let mut containers = Vec::with_capacity(by_subject.len());
    for (subject, mut records) in by_subject {
      records.sort_by(|a, b| (created(a), a).cmp(&(created(b), b)));
      let joined: Vec<String> = records.iter().map(|record| String::from_utf8_lossy(record).into_owned()).collect();
      let text = format!("{{\"schema\":\"{NOTE_SCHEMA}\",\"records\":[{}]}}", joined.join(","));
      // Git lists notes by their attachment's Git ID; a subject with none,
      // which nothing imported writes yet, sorts by its native ID.
      let order = match self.repository.git_id(&subject) {
        Ok(id) => id,
        Err(error) if error.code == "not-found" => subject.hex(),
        Err(error) => return Err(error),
      };
      containers.push((order, Container { target: subject.hex(), id: subject.hex(), note: Some(NoteText::Text(text)) }));
    }
    containers.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(containers.into_iter().map(|(_, container)| container).collect())
  }
}

/// The facts current at a chain's heads in the current view (facts.md §4.2),
/// in byte order of ID.
pub(crate) fn current(repository: &Repository, scope: Scope) -> GitResult<Vec<(NativeId, Fact)>> {
  fact_log::current(&repository.store, repository.view.heads().of(scope)).map_err(store_error)
}

/// The JSON a fact holds as a record.
fn parsed_record(record: &[u8]) -> GitResult<Value> {
  json::parse(&lossy(record)).map_err(|why| corrupt(format!("a fact's record is not JSON: {why}")))
}

/// A fact's record with each native ID, which the fact's `names` list, the
/// Git ID of what it names, and a Git ID import kept as it is (facts.md §6).
pub(crate) fn git_form(repository: &Repository, record: &[u8], names: &[NativeId]) -> GitResult<Value> {
  let value = parsed_record(record)?;
  let schema = match get(Some(&value), "schema") {
    Some(Value::String(units)) => json::lossy(units),
    _ => String::new(),
  };
  let fields: HashSet<&str> = object_id_fields(&schema).iter().copied().collect();
  to_git(repository, &value, "", &fields, names)
}

fn to_git(repository: &Repository, value: &Value, path: &str, fields: &HashSet<&str>, names: &[NativeId]) -> GitResult<Value> {
  Ok(match value {
    Value::String(units) if fields.contains(path) => {
      match native_id_in(&json::lossy(units), names) {
        Some(native) => json::string(&repository.git_id(&native)?),
        None => value.clone(),
      }
    }
    Value::Array(items) => {
      Value::Array(items.iter().map(|item| to_git(repository, item, path, fields, names)).collect::<GitResult<_>>()?)
    }
    Value::Object(object) => {
      let mut copy = JsonObject::new();
      for key in object.keys() {
        let name = json::lossy(key);
        let child = if path.is_empty() { name } else { format!("{path}.{name}") };
        copy.insert(key.clone(), to_git(repository, object.get_units(key).expect("a key it lists"), &child, fields, names)?);
      }
      Value::Object(copy)
    }
    other => other.clone(),
  })
}

/// A record's `createdAt`, by which a container lists its records.
fn created(record: &[u8]) -> String {
  std::str::from_utf8(record)
    .ok()
    .and_then(|text| json::parse(text).ok())
    .and_then(|value| match get(Some(&value), "createdAt") {
      Some(Value::String(units)) => Some(json::lossy(units)),
      _ => None,
    })
    .unwrap_or_default()
}

impl RecordSource for FactLog<'_> {
  fn containers(&self) -> GitResult<Vec<Container>> {
    let mut by_subject: BTreeMap<NativeId, Vec<Vec<u8>>> = BTreeMap::new();
    for (_, fact) in current(self.repository, Scope::Shared)? {
      if let Fact::Record { subject: Some(subject), record, .. } = fact {
        by_subject.entry(subject).or_default().push(record);
      }
    }
    self.containers_of(by_subject)
  }

  /// The containers of these subjects alone, found through the catalog of
  /// the facts naming each object (ADR-0047 decision 14), so that reading
  /// one commit's records reads no other fact.
  fn containers_for(&self, objects: &[String]) -> GitResult<Vec<Container>> {
    let catalogs = Catalogs::of(&self.repository.store, &self.repository.view.heads());
    let mut by_subject: BTreeMap<NativeId, Vec<Vec<u8>>> = BTreeMap::new();
    for object in objects {
      let Some(wanted) = NativeId::from_hex(object).filter(|id| id.hex() == *object) else {
        continue;
      };
      if by_subject.contains_key(&wanted) {
        continue;
      }
      // The catalog lists the current facts of both chains, but a local
      // fact never has a subject (facts.md §5.3): a disposition has none,
      // and a disputed copy is parked. So these are the shared records
      // `containers` gives.
      for id in catalogs.facts_naming(&wanted).map_err(store_error)? {
        if let Fact::Record { subject: Some(subject), record, .. } = Fact::read(&self.repository.store, &id).map_err(store_error)?
          && subject == wanted
        {
          by_subject.entry(subject).or_default().push(record);
        }
      }
    }
    self.containers_of(by_subject)
  }
}

/// Native history as the commits `cst provenance` inspects.
pub struct NativeCommits<'a> {
  repository: &'a Repository,
}

impl CommitReads for NativeCommits<'_> {
  /// A revision that names no commit is refused as the Git-backed
  /// repository refuses it (`resolve_revision`), so both kinds say alike.
  fn resolve(&self, revision: &str) -> GitResult<String> {
    match native_log::commit_named(self.repository, revision) {
      Ok(id) => Ok(id.hex()),
      Err(error) if error.code == "not-found" => Err(GitError::new(
        "revision-not-resolved",
        format!("Git revision '{revision}' did not resolve to a commit."),
      )),
      Err(error) => Err(error),
    }
  }

  fn reachable(&self, revision: &str) -> GitResult<Vec<String>> {
    Ok(native_log::reachable(self.repository, revision)?.iter().map(NativeId::hex).collect())
  }

  fn subject(&self, commit: &str) -> GitResult<String> {
    let id = NativeId::from_hex(commit)
      .ok_or_else(|| GitError::new("not-found", format!("{commit} is no native ID")))?;
    native_log::subject(self.repository, &id)
  }
}

/// `cst provenance` and `cst receipts` in a native repository, their
/// arguments parsed as the front end parses them in a Git-backed one.
pub fn records_command(command: &str, args: &[OsString], root: &std::path::Path) -> GitResult<i32> {
  let json = crate::native_log::wants_json(args);
  let original = args;
  let subcommand = args.first().map(|arg| arg.to_string_lossy().into_owned());
  if command == "provenance" && subcommand.as_deref() == Some("review") {
    return Ok(match review(args, root) {
      Ok(value) => {
        print(&value);
        0
      }
      Err(error) => report(&error, json),
    });
  }
  // `--actor`, who records a declaration, is a native write's alone: the
  // rest is parsed as the front end parses it in a Git-backed repository.
  let mut actor = ActorOptions::default();
  let mut kept: Vec<OsString> = Vec::with_capacity(args.len());
  if command == "provenance" && subcommand.as_deref() == Some("declare") {
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
      let bytes = bytes_of(arg);
      if bytes == b"--" {
        // What follows is no option, so it is left as given.
        kept.push(arg.clone());
        kept.extend(rest.by_ref().cloned());
        break;
      }
      if bytes == b"--actor" || bytes.starts_with(b"--actor=") {
        if let Err(error) = actor.take(&bytes, &mut rest) {
          return Ok(report(&error, json));
        }
        continue;
      }
      kept.push(arg.clone());
    }
  } else {
    kept.extend(args.iter().cloned());
  }
  let args = kept.as_slice();
  let mut words = vec![command.to_string()];
  words.extend(args.iter().map(|arg| arg.to_string_lossy().into_owned()));
  // The front end's own parser, with no environment variable set and the
  // repository counted as migrated: a native repository has neither
  // Git-backed settings nor a migration window. Its help text is not used.
  let parsed = match crate::front::decide(&words, &|_| None, &|_| false, "") {
    crate::front::Outcome::Native { parsed, .. } => parsed,
    crate::front::Outcome::Fail { failure, json } => {
      return Ok(report(&GitError::new(failure.code, failure.message), json));
    }
    _ => {
      let refused = GitError::new(
        "usage-unknown-option",
        format!("cst {command} takes no such arguments in a native repository; cst --help there lists what it takes"),
      );
      return Ok(report(&refused, json));
    }
  };
  match answer(command, &parsed, &actor, original, root) {
    Ok(value) => {
      print(&value);
      Ok(0)
    }
    Err(error) => Ok(report(&error, json)),
  }
}

fn answer(command: &str, parsed: &Parsed, actor: &ActorOptions, given: &[OsString], root: &std::path::Path) -> GitResult<Value> {
  let repository = Repository::open(root)?;
  let source = FactLog::of(&repository);
  match command {
    "provenance" if parsed.positionals.first().map(String::as_str) == Some("declare") => {
      declare(&repository, parsed, actor, given)
    }
    "provenance" => crate::provenance::provenance(parsed, &source, &NativeCommits { repository: &repository }),
    _ => {
      let records = crate::notes::list_note_records(&source)?;
      if parsed.truthy("json") {
        Ok(Value::Array(records))
      } else {
        Ok(json::string(&crate::records::format_receipts(&records)?))
      }
    }
  }
}

const REVIEW_USAGE: &str =
  "Usage: cst provenance review <commit> [--json]; it takes --actor <name> [--kind human|agent] [--for <name>], or CAUSET_AGENT, the reviewer";

/// The native commit `revision` names, for a fact to name (facts.md §4.4):
/// never an object no fact may name, such as an operation (operations.md
/// §7), refused before anything is read further.
fn subject_commit(repository: &Repository, revision: &str) -> GitResult<NativeId> {
  let named = repository.resolve(revision.as_bytes())?;
  repository.nameable(&named, revision.as_bytes(), Namer::Fact)?;
  native_log::commit_named(repository, revision)
}

/// The change a native commit records, as its `Change-Id` trailer names
/// it, or `None`.
fn change_of(repository: &Repository, commit: &NativeId) -> GitResult<Option<String>> {
  let commits = repository.commits().map_err(store_error)?;
  Ok(commits.by_id.get(commit).and_then(|found| found.change_id.clone()))
}

/// The members beside `records` of a nonempty container survive in the
/// imported notes tree, not in any record's fact. Follow only paths spelling
/// this attachment, combining them in path order as import does (§5.2).
fn imported_note(repository: &Repository, git: &str) -> GitResult<NoteText> {
  let refs = &repository.snapshot.refs;
  let legacy = causet_import::uses_legacy_names(refs.iter().map(|entry| entry.name.as_slice()));
  let names = if legacy { LEGACY_NAMES } else { CURRENT_NAMES };
  let notes = refs.iter().find(|entry| entry.name == names.notes_ref.as_bytes());
  let Some(RefTarget::Direct(tip)) = notes.map(|entry| &entry.target) else {
    return Ok(NoteText::default());
  };
  let mut pending = vec![(repository.tree_of(*tip)?, Vec::new(), git.as_bytes())];
  let mut files = Vec::new();
  while let Some((tree, path, rest)) = pending.pop() {
    let read = repository.store.read_known(&tree).map_err(store_error)?;
    let entries = listing(repository, &read.kind, &read.body)?.ok_or_else(|| corrupt("expected a notes tree"))?;
    for entry in entries {
      let Some(id) = entry.target else { continue };
      match entry.mode & 0o170000 {
        0o040000 if rest.len() > 2 && rest[..2].eq_ignore_ascii_case(&entry.name) => {
          pending.push((id, [path.as_slice(), &entry.name, b"/"].concat(), &rest[2..]));
        }
        0o100000 if rest.eq_ignore_ascii_case(&entry.name) => {
          files.push(([path.as_slice(), &entry.name].concat(), id));
        }
        _ => {}
      }
    }
  }
  files.sort_by(|a, b| a.0.cmp(&b.0));
  let mut parts = Vec::new();
  for (_, id) in files {
    let read = repository.store.read_known(&id).map_err(store_error)?;
    parts.push((read.kind == Type::Content).then_some(read.body));
  }
  Ok(combined(parts).as_deref().map(NoteText::of).unwrap_or_default())
}

/// Refuses to record `record` on `commit` where Git-backed cst would refuse to
/// write it into the note the commit has, with the same code (facts.md §4.4,
/// #566): a note that is JSON but no note container, or one that is over a
/// container bound or that the record would take over it. What is measured is
/// what the Git-backed cst measures: the note as it was stored and the
/// rewrite with its other members and every current record of the commit,
/// those recorded here included.
fn refuse_unwritable(repository: &Repository, commit: &NativeId, record: &Value) -> GitResult<()> {
  // A note is on a Git object, so a commit with no Git ID has none.
  let git = match repository.git_id(commit) {
    Ok(id) => id,
    Err(error) if error.code == "not-found" => return Ok(()),
    Err(error) => return Err(error),
  };
  let catalogs = Catalogs::of(&repository.store, &repository.view.heads());
  let read = |id: &NativeId| Fact::read(&repository.store, id).map_err(store_error);
  let mut notes: Vec<NoteText> = Vec::new();
  let mut held: Vec<Value> = Vec::new();
  for id in catalogs.facts_parked_at(git.as_bytes()).map_err(store_error)? {
    match read(&id)? {
      Fact::Parked { reason: Reason::Unreadable | Reason::Empty, bytes, .. } => notes.push(NoteText::of(&bytes)),
      Fact::Parked { reason: Reason::Untaken(_) | Reason::Repeated(_), bytes, .. } => held.push(parsed_record(&bytes)?),
      _ => {}
    }
  }
  let mut imported = !held.is_empty();
  for id in catalogs.facts_naming(commit).map_err(store_error)? {
    if let Fact::Record { subject: Some(subject), actor, record, names, .. } = read(&id)?
      && subject == *commit
    {
      imported |= actor.is_none();
      held.push(git_form(repository, &record, &names)?);
    }
  }
  // A parked text supplies its own container (including any legacy text).
  // Otherwise the facts already account for every record of the snapshot.
  let parked = !notes.is_empty();
  if !parked {
    notes.push(if imported { imported_note(repository, &git)? } else { NoteText::default() });
  }
  // The record as Git holds it, as the others are.
  let mut added = record.clone();
  if let Value::Object(members) = &mut added {
    members.set("commit", json::string(&git));
  }
  held.push(added);
  for text in notes {
    rewritten_note(
      &commit.hex(),
      &text,
      |mut records| {
        if !parked {
          return Ok(held.clone());
        }
        records.extend(held.iter().cloned());
        Ok(records)
      },
      || {
        format!(
          "causet records nothing beside a note that is JSON but no container it can read. Inspect it with 'cst metadata validate'; to record provenance on this commit, repair the note on '{git}' in the Git repository this one was imported from, and import it again."
        )
      },
    )?;
  }
  Ok(())
}

/// Records `record`, a provenance record attached to `commit`, as a fact
/// the actor recorded (facts.md §4.4): the fact, one shared entry that adds
/// it and follows the shared heads, and one operation whose view names
/// that entry as the shared head, all in one container. What the command
/// prints: the declaration's document, as the Git-backed command prints
/// it, with the operation's ID. Where the Git-backed command would not
/// write into the commit's note, it is refused before anything is written.
fn record_fact(
  repository: &Repository,
  actor: ActionActor,
  command: Vec<Vec<u8>>,
  commit: NativeId,
  record: Value,
) -> GitResult<Value> {
  refuse_unwritable(repository, &commit, &record)?;
  let text = canonical_json(&record)
    .map_err(|error| GitError::new("internal-invariant", format!("a provenance record cst wrote is not canonical JSON: {error:?}")))?;
  let fact = Fact::Record {
    schema: PROVENANCE_SCHEMA.as_bytes().to_vec(),
    actor: Some(actor.clone()),
    subject: Some(commit),
    names: vec![commit],
    record: text.into_bytes(),
  };
  let fact_body = fact.encode();
  let mut parents = repository.view.shared.clone();
  parents.sort();
  // The entry's time is the operation's.
  let time = native_operations::now();
  let entry = Entry {
    scope: Scope::Shared,
    parents,
    adds: vec![fact.id()],
    retires: Vec::new(),
    actor: Some(actor.clone()),
    time: Some(time),
  };
  let entry_body = entry.encode();
  let mut view = repository.view.clone();
  view.shared = vec![entry.id()];
  let others: [(Type, &[u8]); 2] = [(Type::Fact, &fact_body), (Type::FactLogEntry, &entry_body)];
  let (id, _) = native_operations::write_with(repository, actor, time, command, view, &others)?;
  let change_id = get(Some(&record), "changeId").cloned().unwrap_or(Value::Null);
  let mut result = JsonObject::new();
  result.set("commit", json::string(&commit.hex()));
  result.set("changeId", change_id);
  result.set("provenance", record);
  result.set("operation", json::string(&id.hex()));
  Ok(Value::Object(result))
}

/// The operation's command: every argument after the program's name, as
/// given.
fn command_of(given: &[OsString]) -> Vec<Vec<u8>> {
  let mut command = vec![b"provenance".to_vec()];
  command.extend(given.iter().map(bytes_of));
  command
}

/// `cst provenance declare <commit> ...` in a native repository (#426):
/// the record the Git-backed command writes, its actors declared as there,
/// recorded as a fact by the actor `--actor` or `CAUSET_AGENT` names. A
/// commit with provenance already is refused, as there.
fn declare(repository: &Repository, parsed: &Parsed, actor: &ActorOptions, given: &[OsString]) -> GitResult<Value> {
  let revision = parsed.positionals.get(1).cloned().unwrap_or_default();
  let actors = crate::provenance::declaration_actors(parsed)?;
  let recorder = actor.actor("provenance declare")?;
  let commit = subject_commit(repository, &revision)?;
  crate::provenance::refuse_existing(&commit.hex(), &FactLog::of(repository))?;
  let change_id = change_of(repository, &commit)?;
  let record = provenance_record(&commit.hex(), change_id.as_deref(), &actors, "declared", &[])?;
  record_fact(repository, recorder, command_of(given), commit, record)
}

/// `cst provenance review <commit>` (#426, ADR-0047 decision 3): a review
/// arrives after the commit, so it is a provenance fact of its own beside
/// any the commit has, its one actor the reviewer, who records it. The same
/// reviewer reviewing the same commit again is refused.
fn review(args: &[OsString], root: &std::path::Path) -> GitResult<Value> {
  let mut actor = ActorOptions::default();
  let mut commits: Vec<String> = Vec::new();
  let mut rest = args[1..].iter();
  while let Some(arg) = rest.next() {
    let bytes = bytes_of(arg);
    if bytes == b"--json" || actor.take(&bytes, &mut rest)? {
      continue;
    }
    if bytes.first() == Some(&b'-') && bytes.len() > 1 {
      return Err(GitError::new(
        "usage-unknown-option",
        format!("Unknown option '{}' for 'cst provenance review'. {REVIEW_USAGE}", lossy(&bytes)),
      ));
    }
    commits.push(lossy(&bytes));
  }
  let revision = match commits.as_slice() {
    [revision] => revision.clone(),
    [] => return Err(GitError::new("usage-missing-argument", format!("Missing required argument. {REVIEW_USAGE}"))),
    _ => return Err(GitError::new("usage-conflicting-options", format!("cst provenance review takes one commit. {REVIEW_USAGE}"))),
  };
  let reviewer = actor.actor("provenance review")?;
  let repository = Repository::open(root)?;
  let commit = subject_commit(&repository, &revision)?;
  let records = crate::provenance::records_of(&commit.hex(), &FactLog::of(&repository))?;
  if records.iter().any(|record| crate::provenance::names_reviewer(record, &reviewer.actor)) {
    return Err(
      GitError::new("already-exists", format!("Commit '{}' was already reviewed by {}.", commit.hex(), reviewer.actor))
        .details(format!("Inspect it with 'cst provenance {}'.", commit.hex())),
    );
  }
  let declared = Actor {
    role: "reviewed".into(),
    actor: reviewer.actor.clone(),
    kind: reviewer.kind.map(|kind| kind.name().to_string()),
    on_behalf_of: reviewer.on_behalf_of.clone(),
  };
  let change_id = change_of(&repository, &commit)?;
  let record = provenance_record(&commit.hex(), change_id.as_deref(), &[declared], "declared", &[])?;
  record_fact(&repository, reviewer, command_of(args), commit, record)
}
