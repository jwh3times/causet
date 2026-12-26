//! `cst metadata status` and `cst metadata validate` in a native repository
//! (#420; ADR-0047 decision 12; docs/native-history/facts.md §4.2, §6). The
//! report is the Git-backed one, made by the same validators over the same
//! records: each current fact crosses the bridge as its Git record (§6), a
//! parked fact as its bytes at its place, and the reads the inventory makes
//! are answered from the store, the ref snapshot and the fact log. Its Git
//! IDs are then shown as the native IDs of what they name, as `cst
//! provenance` shows them, and no Git process runs.
//!
//! What a native repository does not have is reported empty: tracked
//! specification manifests and worktree-private state wait for N3's working
//! copy, and `workspaces.json` is not imported (facts.md §5.4). Its records
//! are reported under the current names, legacy ones included: a native
//! repository has no migration window.

use crate::metadata::{Diagnostics, Inventory, metadata_with, report_of, snapshot_of};
use crate::native::{print, report};
use crate::native_facts::current;
use crate::native_revision::{Object as Kind, Repository};
use crate::notes::blob_text;
use crate::notes_write::{Disposition, classify_note_text};
use crate::record_source::{Container, RecordSource};
use causet_engine::errors::{GitError, GitResult};
use causet_engine::locations::{CURRENT_NAMES, LEGACY_NAMES, Names};
use causet_engine::types::{ObjectRecord, RefEntry};
use causet_history::fact::{Fact, Reason};
use causet_history::fact_log::Scope;
use causet_history::notes::native_id_in;
use causet_import::store_error;
use causet_model::canonical::record_digest;
use causet_model::js::{get, locale_compare};
use causet_model::json::{self, Object, Value, string};
use causet_model::schemas::object_id_fields;
use causet_store::id::NativeId;
use causet_store::objects::RefTarget;
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::OsString;
use std::path::Path;

/// The schema of a disposition registry, which the local chain's
/// dispositions are reported as.
const DISPOSITIONS_SCHEMA: &str = "causet.dispositions/v1";

/// A native repository's reads, and the records its fact log hands over.
pub struct NativeInventory<'a> {
  repository: &'a Repository,
  root: String,
  format: &'static str,
  /// Whether the snapshot keeps the records under the legacy names
  /// (facts.md §5.1).
  legacy: bool,
  /// The note containers the shared chain's current facts give, as Git
  /// holds them.
  containers: Vec<Container>,
  /// The disputed copies the local chain holds.
  disputes: Vec<Dispute>,
  /// The local chain's dispositions, as Git records.
  dispositions: Vec<Value>,
  /// The digests of the parked records the containers hold, with why each
  /// is parked.
  unused: HashMap<String, Reason>,
  /// Git ID → the ID the report shows it as, once looked up.
  shown: RefCell<HashMap<String, String>>,
}

/// A disputed copy the local chain holds (facts.md §5.3).
struct Dispute {
  /// Its ref's name after the quarantine prefix: the source lineage, `/`,
  /// and the record ID.
  place: String,
  record: String,
  fact: NativeId,
  /// The content its ref named, or nothing when it named no content.
  bytes: Vec<u8>,
}

/// The record source of a native report: the containers the inventory made.
struct Bridge<'a>(&'a [Container]);

impl RecordSource for Bridge<'_> {
  fn containers(&self) -> GitResult<Vec<Container>> {
    Ok(self.0.to_vec())
  }
}

fn lossy(bytes: &[u8]) -> String {
  String::from_utf8_lossy(bytes).into_owned()
}

/// The stages of a resolution, whose members its signature hashes in order.
const STAGES: [&str; 3] = ["base", "ours", "theirs"];

/// The order cst writes a stage's members in (`compact_stage` in
/// `resolve.rs`).
const STAGE_ORDER: [&str; 2] = ["mode", "blob"];

/// `record` with a resolution's stages in the order cst writes their
/// members, `mode` then `blob`, then any other member as it is held. A
/// resolution's signature hashes its stages in the order they are written,
/// outside the canonical profile (`ordered-three-way-blobs/v1`), and a fact
/// holds its record in the profile, which sorts them (facts.md §6). Any
/// other record is as it is.
fn in_writer_order(record: Value) -> Value {
  let Value::Object(mut object) = record else {
    return record;
  };
  if !matches!(object.get("type"), Some(Value::String(units)) if json::lossy(units) == "resolution") {
    return Value::Object(object);
  }
  for name in STAGES {
    let Some(Value::Object(stage)) = object.get(name) else {
      continue;
    };
    let mut ordered = Object::new();
    for member in STAGE_ORDER {
      if let Some(value) = stage.get(member) {
        ordered.set(member, value.clone());
      }
    }
    for key in stage.keys() {
      if !STAGE_ORDER.contains(&json::lossy(key).as_str()) {
        ordered.insert(key.clone(), stage.get_units(key).expect("a key it lists").clone());
      }
    }
    object.set(name, Value::Object(ordered));
  }
  Value::Object(object)
}

impl<'a> NativeInventory<'a> {
  pub fn open(repository: &'a Repository, root: &Path) -> GitResult<NativeInventory<'a>> {
    let legacy = causet_import::uses_legacy_names(repository.snapshot.refs.iter().map(|entry| entry.name.as_slice()));
    let mut inventory = NativeInventory {
      repository,
      root: root.to_string_lossy().into_owned(),
      format: repository.snapshot.algorithm.name(),
      legacy,
      containers: Vec::new(),
      disputes: Vec::new(),
      dispositions: Vec::new(),
      unused: HashMap::new(),
      shown: RefCell::new(HashMap::new()),
    };
    inventory.read_shared()?;
    inventory.read_local()?;
    Ok(inventory)
  }

  /// The shared chain's current facts as note containers (facts.md §6): one
  /// for each attachment, holding its records' Git records and its parked
  /// records' bytes, and, where its attachment has no record, a note import
  /// could not read and an empty container, each as its note held it. A fact
  /// recorded natively since joins that note, as it would in Git
  /// (`joined`).
  fn read_shared(&mut self) -> GitResult<()> {
    let mut records: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut empty: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut unreadable: Vec<(String, NativeId, Vec<u8>)> = Vec::new();
    for (id, fact) in current(self.repository, Scope::Shared)? {
      match fact {
        Fact::Record { subject: Some(subject), record, names, .. } => {
          let attachment = self.repository.git_id(&subject)?;
          let git = self.git_record(&record, &names)?;
          records.entry(attachment).or_default().push(json::stringify(&git));
        }
        // A record no note held is not in a note container.
        Fact::Record { subject: None, .. } => {}
        Fact::Parked { reason: Reason::Unreadable, place, bytes, .. } => {
          unreadable.push((lossy(&place), id, bytes));
        }
        Fact::Parked { reason: Reason::Empty, place, bytes, .. } => {
          empty.insert(lossy(&place), bytes);
        }
        Fact::Parked { reason, place, bytes, .. } => {
          let place = lossy(&place);
          if let Ok(raw) = json::parse(&lossy(&bytes)) {
            self.unused.insert(record_digest(&place, &raw), reason);
          }
          records.entry(place).or_default().push(lossy(&bytes));
        }
      }
    }
    for (attachment, id, bytes) in unreadable {
      match records.get_mut(&attachment).and_then(|texts| Some((texts, joined(&bytes)?))) {
        Some((texts, held)) => {
          texts.splice(0..0, held);
        }
        None => self.containers.push(Container { target: attachment, id: id.hex(), bytes: Some(bytes) }),
      }
    }
    for (attachment, bytes) in empty {
      if !records.contains_key(&attachment) {
        self.containers.push(Container { id: attachment.clone(), target: attachment, bytes: Some(bytes) });
      }
    }
    for (attachment, texts) in records {
      let note = format!("{{\"schema\":\"causet.note/v1\",\"records\":[{}]}}", texts.join(","));
      self.containers.push(Container { id: attachment.clone(), target: attachment, bytes: Some(note.into_bytes()) });
    }
    Ok(())
  }

  /// The local chain's current facts: the disputed copies, and the
  /// dispositions as Git records, in order of `decidedAt`, then of ID.
  fn read_local(&mut self) -> GitResult<()> {
    for (id, fact) in current(self.repository, Scope::Local)? {
      match fact {
        Fact::Parked { reason: Reason::Disputed, place, id: record, bytes } => {
          self.disputes.push(Dispute { place: lossy(&place), record: lossy(&record.unwrap_or_default()), fact: id, bytes });
        }
        Fact::Record { record, names, .. } => self.dispositions.push(self.git_record(&record, &names)?),
        Fact::Parked { .. } => {}
      }
    }
    let key = |value: &Value| {
      let member = |name: &str| match get(Some(value), name) {
        Some(Value::String(units)) => json::lossy(units),
        _ => String::new(),
      };
      (member("decidedAt"), member("id"))
    };
    self.dispositions.sort_by_key(|value| key(value));
    Ok(())
  }

  /// A fact's record as its Git record (facts.md §6): each native ID, which
  /// the fact's `names` list, the Git ID of what it names, a Git ID import
  /// kept as it is, and a resolution's stages in the order cst writes them.
  fn git_record(&self, record: &[u8], names: &[NativeId]) -> GitResult<Value> {
    let value = json::parse(&lossy(record))
      .map_err(|why| crate::native_repository::corrupt(format!("a fact's record is not JSON: {why}")))?;
    let schema = match get(Some(&value), "schema") {
      Some(Value::String(units)) => json::lossy(units),
      _ => String::new(),
    };
    let fields: HashSet<&str> = object_id_fields(&schema).iter().copied().collect();
    Ok(in_writer_order(self.to_git(&value, "", &fields, names)?))
  }

  fn to_git(&self, value: &Value, path: &str, fields: &HashSet<&str>, names: &[NativeId]) -> GitResult<Value> {
    Ok(match value {
      Value::String(units) if fields.contains(path) => {
        match native_id_in(&json::lossy(units), names) {
          Some(native) => string(&self.repository.git_id(&native)?),
          None => value.clone(),
        }
      }
      Value::Array(items) => Value::Array(items.iter().map(|item| self.to_git(item, path, fields, names)).collect::<GitResult<_>>()?),
      Value::Object(object) => {
        let mut copy = Object::new();
        for key in object.keys() {
          let name = json::lossy(key);
          let child = if path.is_empty() { name } else { format!("{path}.{name}") };
          copy.insert(key.clone(), self.to_git(object.get_units(key).expect("a key it lists"), &child, fields, names)?);
        }
        Value::Object(copy)
      }
      other => other.clone(),
    })
  }

  /// What an expression names, as `git cat-file --batch` reads it: its Git
  /// ID, type and content. A name the store does not hold does not exist.
  fn lookup(&self, expression: &str) -> GitResult<ObjectRecord> {
    let missing = ObjectRecord {
      expression: expression.to_string(),
      exists: false,
      oid: None,
      kind: None,
      size: 0,
      content: None,
    };
    let Ok(id) = self.repository.resolve(expression.as_bytes()) else {
      return Ok(missing);
    };
    let kind = match self.repository.object(&id)? {
      Some(kind @ (Kind::Blob | Kind::Tree | Kind::Commit | Kind::Tag)) => kind,
      _ => return Ok(missing),
    };
    let Ok(oid) = self.repository.git_id(&id) else {
      return Ok(missing);
    };
    let content = if kind == Kind::Blob {
      Some(self.repository.store.read(&id).map_err(store_error)?.body)
    } else {
      None
    };
    Ok(ObjectRecord {
      expression: expression.to_string(),
      exists: true,
      oid: Some(oid),
      kind: Some(kind.name().to_string()),
      size: content.as_ref().map_or(0, |bytes| bytes.len() as u64),
      content,
    })
  }

  /// The ref names under `<refs root>/<family>/` in the names in use, each
  /// under the current names, with the Git ID of what it names.
  fn refs_under(&self, family: &str) -> GitResult<Vec<RefEntry>> {
    let names = if self.legacy { LEGACY_NAMES } else { CURRENT_NAMES };
    let prefix = format!("{}/{family}/", names.refs_root);
    let mut refs = Vec::new();
    for entry in &self.repository.snapshot.refs {
      let (Some(rest), RefTarget::Direct(id)) = (entry.name.strip_prefix(prefix.as_bytes()), &entry.target) else {
        continue;
      };
      refs.push(RefEntry {
        name: format!("{}/{family}/{}", CURRENT_NAMES.refs_root, lossy(rest)),
        oid: self.repository.git_id(id)?,
      });
    }
    refs.sort_by(|left, right| locale_compare(&left.name, &right.name));
    Ok(refs)
  }

  /// The ID the report shows a Git ID as: the native ID of what it names,
  /// or the Git ID itself when the store has no such object.
  fn shown(&self, git: &str) -> GitResult<String> {
    if let Some(found) = self.shown.borrow().get(git) {
      return Ok(found.clone());
    }
    let shown = match self.repository.git_named(git)? {
      Some(id) => id.hex(),
      None => git.to_string(),
    };
    self.shown.borrow_mut().insert(git.to_string(), shown.clone());
    Ok(shown)
  }

  /// A text with each whole Git ID shown as a native one: a run of
  /// lowercase hex of a Git ID's length, with no letter, digit or `_` on
  /// either side.
  fn translated(&self, text: &str) -> GitResult<String> {
    let width = causet_model::schemas::oid_length(self.format);
    let bytes = text.as_bytes();
    let word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
      if !word(bytes[at]) {
        out.push(bytes[at]);
        at += 1;
        continue;
      }
      let start = at;
      while at < bytes.len() && word(bytes[at]) {
        at += 1;
      }
      let run = &text[start..at];
      if run.len() == width && run.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
        out.extend_from_slice(self.shown(run)?.as_bytes());
      } else {
        out.extend_from_slice(run.as_bytes());
      }
    }
    Ok(String::from_utf8(out).expect("only ASCII runs were replaced"))
  }

  fn translate(&self, value: Value) -> GitResult<Value> {
    Ok(match value {
      Value::String(units) => string(&self.translated(&json::lossy(&units))?),
      Value::Array(items) => Value::Array(items.into_iter().map(|item| self.translate(item)).collect::<GitResult<_>>()?),
      Value::Object(object) => {
        let mut copy = Object::new();
        for key in object.keys() {
          copy.insert(key.clone(), self.translate(object.get_units(key).expect("a key it lists").clone())?);
        }
        Value::Object(copy)
      }
      other => other,
    })
  }
}

/// The JSON text of each record a note import could not read gives the note a
/// record is written into, as the Git-backed rewrite makes them (facts.md
/// §5.6): a `legacy-note` holding text that is not JSON, and none for text
/// that is only whitespace. `None` for a note Git-backed cst refuses to
/// write into, which no record joins.
fn joined(note: &[u8]) -> Option<Vec<String>> {
  let (container, disposition) = classify_note_text(&blob_text(note));
  match (disposition, container.get("records")) {
    (Disposition::Empty | Disposition::Legacy, Some(Value::Array(records))) => Some(records.iter().map(json::stringify).collect()),
    _ => None,
  }
}

fn object_of(members: &[(&str, Value)]) -> Value {
  let mut object = Object::new();
  for (name, value) in members {
    object.set(name, value.clone());
  }
  Value::Object(object)
}

fn zero() -> Value {
  Value::Number(0.0)
}

impl Inventory for NativeInventory<'_> {
  fn root(&self) -> &str {
    &self.root
  }

  fn object_format(&self) -> &str {
    self.format
  }

  fn names(&self) -> GitResult<Names> {
    Ok(CURRENT_NAMES)
  }

  fn objects(&self, expressions: Vec<String>) -> GitResult<HashMap<String, ObjectRecord>> {
    let unique: BTreeSet<String> = expressions.into_iter().filter(|item| !item.is_empty()).collect();
    unique.into_iter().map(|expression| Ok((expression.clone(), self.lookup(&expression)?))).collect()
  }

  /// A disputed copy is read from its fact, by the ID `quarantine_refs`
  /// gives it.
  fn read_objects(&self, ids: &[String]) -> GitResult<Vec<ObjectRecord>> {
    ids
      .iter()
      .map(|id| {
        match self.disputes.iter().find(|dispute| dispute.fact.hex() == *id) {
          // Its bytes are empty when its ref named no content (§5.3).
          Some(Dispute { bytes, .. }) => Ok(ObjectRecord {
            expression: id.clone(),
            exists: !bytes.is_empty(),
            oid: Some(id.clone()),
            kind: (!bytes.is_empty()).then(|| "blob".to_string()),
            size: bytes.len() as u64,
            content: Some(bytes.clone()),
          }),
          None => self.lookup(id),
        }
      })
      .collect()
  }

  fn family_refs(&self, family: &str) -> GitResult<Vec<RefEntry>> {
    self.refs_under(family)
  }

  fn peeled_commits(&self, refs: &[RefEntry]) -> GitResult<HashMap<String, Option<String>>> {
    let mut peeled = HashMap::new();
    for entry in refs {
      let commit = self.lookup(&format!("{}^{{commit}}", entry.oid))?;
      let commit = (commit.exists && commit.kind.as_deref() == Some("commit")).then_some(commit.oid).flatten();
      peeled.insert(entry.name.clone(), commit);
    }
    Ok(peeled)
  }

  fn parked_ids(&self) -> GitResult<BTreeSet<String>> {
    Ok(self.disputes.iter().map(|dispute| dispute.record.clone()).collect())
  }

  fn quarantine_refs(&self) -> GitResult<Vec<RefEntry>> {
    Ok(
      self
        .disputes
        .iter()
        .map(|dispute| RefEntry { name: format!("{}/quarantine/{}", CURRENT_NAMES.refs_root, dispute.place), oid: dispute.fact.hex() })
        .collect(),
    )
  }

  /// `localRef(ref)`: a ref a record names, under the current names.
  fn local_ref(&self, name: &str) -> GitResult<String> {
    if name == CURRENT_NAMES.notes_ref || name == LEGACY_NAMES.notes_ref {
      return Ok(CURRENT_NAMES.notes_ref.to_string());
    }
    for set in [CURRENT_NAMES, LEGACY_NAMES] {
      if let Some(rest) = name.strip_prefix(&format!("{}/", set.refs_root)) {
        return Ok(format!("{}/{rest}", CURRENT_NAMES.refs_root));
      }
    }
    Ok(name.to_string())
  }

  fn dispositions(&self) -> GitResult<Value> {
    Ok(object_of(&[
      ("schema", string(DISPOSITIONS_SCHEMA)),
      ("dispositions", Value::Array(self.dispositions.clone())),
    ]))
  }

  fn dispositions_path(&self) -> GitResult<String> {
    Ok(format!("the fact log of {}", self.root))
  }

  fn tracked(&self, _: &mut Diagnostics) -> GitResult<Value> {
    Ok(object_of(&[
      ("manifestCount", zero()),
      ("bySchema", Value::Object(Object::new())),
      ("consistentCount", zero()),
      ("manifests", Value::Array(Vec::new())),
    ]))
  }

  fn workspace_registry(&self, _: &mut Diagnostics) -> GitResult<Value> {
    Ok(object_of(&[
      ("present", Value::Bool(false)),
      ("schema", Value::Null),
      ("count", zero()),
      ("workspaces", Value::Array(Vec::new())),
    ]))
  }

  fn private_state(&self, _: &mut Diagnostics) -> GitResult<Value> {
    Ok(object_of(&[
      ("worktreeCount", zero()),
      ("pendingOperationCount", zero()),
      ("forecastCount", zero()),
      ("worktrees", Value::Array(Vec::new())),
    ]))
  }

  fn migration(&self, _: &mut Diagnostics) -> GitResult<()> {
    Ok(())
  }

  /// `repositoryLineage`: the root commits the branches, tags and
  /// remote-tracking names reach, by their Git IDs, so the lineage is the
  /// original's.
  fn lineage(&self) -> GitResult<Value> {
    let repository = self.repository;
    let mut pending = Vec::new();
    for entry in &repository.snapshot.refs {
      let named = [&b"refs/heads/"[..], b"refs/tags/", b"refs/remotes/"].iter().any(|prefix| entry.name.starts_with(prefix));
      if let (true, RefTarget::Direct(id)) = (named, &entry.target)
        && let Some(commit) = repository.commit_of(repository.named(*id)?)?
      {
        pending.push(commit);
      }
    }
    let mut seen = HashSet::new();
    let mut roots = Vec::new();
    while let Some(commit) = pending.pop() {
      if !seen.insert(commit) {
        continue;
      }
      let parents = repository.parents(&commit)?;
      if parents.is_empty() {
        roots.push(repository.git_id(&commit)?);
      }
      pending.extend(parents);
    }
    causet_engine::text::sort(&mut roots);
    roots.dedup();
    let mut identity = Object::new();
    identity.set("algorithm", string(causet_model::registry::METADATA_LINEAGE_ALGORITHM));
    identity.set("objectFormat", string(self.format));
    identity.set("rootCommits", Value::Array(roots.iter().map(|root| string(root)).collect()));
    let id = crate::lineage::lineage_identity_id(&Value::Object(identity.clone()))?;
    identity.set("id", string(&id));
    Ok(Value::Object(identity))
  }

  fn unused(&self) -> HashMap<String, Reason> {
    self.unused.clone()
  }

  fn present(&self, report: Value) -> GitResult<Value> {
    self.translate(report)
  }
}

/// `cst metadata status` and `cst metadata validate [--strict]` in a native
/// repository, their arguments parsed as the front end parses them in a
/// Git-backed one. The other `cst metadata` commands are refused.
pub fn metadata_command(args: &[OsString], root: &Path) -> GitResult<i32> {
  let mut words = vec!["metadata".to_string()];
  words.extend(args.iter().map(|arg| arg.to_string_lossy().into_owned()));
  let json = crate::native_log::wants_json(args);
  let parsed = match crate::front::decide(&words, &|_| None, &|_| false, "") {
    crate::front::Outcome::Native { parsed, .. } => parsed,
    crate::front::Outcome::Fail { failure, json } => {
      return Ok(report(&GitError::new(failure.code, failure.message), json));
    }
    _ => {
      let refused = GitError::new(
        "usage-unknown-option",
        "cst metadata takes no such arguments in a native repository; cst --help there lists what it takes",
      );
      return Ok(report(&refused, json));
    }
  };
  let subcommand = parsed.positionals.first().map(String::as_str).unwrap_or_default();
  if !matches!(subcommand, "status" | "validate") {
    let refused = crate::native_revision::unsupported(format!("cst metadata {subcommand}"));
    return Ok(report(&refused, json));
  }
  let answered = Repository::open(root).and_then(|repository| {
    let inventory = NativeInventory::open(&repository, root)?;
    let source = Bridge(&inventory.containers);
    metadata_with(subcommand, parsed.truthy("strict"), parsed.truthy("json"), &|schema| {
      report_of(&inventory, snapshot_of(&inventory, &source)?, schema)
    })
  });
  match answered {
    Ok((value, code)) => {
      print(&value);
      Ok(code)
    }
    Err(error) => Ok(report(&error, json)),
  }
}

#[cfg(test)]
mod tests {
  use super::in_writer_order;
  use causet_model::json::{parse, stringify};

  #[test]
  fn a_resolutions_stages_are_put_back_in_the_order_cst_writes_them_keeping_every_other_member() {
    let sorted = parse(
      r#"{"base":{"blob":"b","mode":"m","path":"p"},"ours":{"blob":"o"},"theirs":null,"type":"resolution"}"#,
    )
    .unwrap();
    assert_eq!(
      stringify(&in_writer_order(sorted)),
      r#"{"base":{"mode":"m","blob":"b","path":"p"},"ours":{"blob":"o"},"theirs":null,"type":"resolution"}"#
    );
    // A stage that is null, as an add/add conflict's base is, stops nothing.
    let added = parse(r#"{"base":null,"ours":{"blob":"o","mode":"m"},"theirs":{"blob":"t","mode":"n"},"type":"resolution"}"#).unwrap();
    assert_eq!(
      stringify(&in_writer_order(added)),
      r#"{"base":null,"ours":{"mode":"m","blob":"o"},"theirs":{"mode":"n","blob":"t"},"type":"resolution"}"#
    );
    // Any other record is as it is.
    let other = r#"{"base":{"blob":"b","mode":"m"},"type":"landing"}"#;
    assert_eq!(stringify(&in_writer_order(parse(other).unwrap())), other);
  }
}
