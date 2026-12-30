//! What a remote's notes hold that this clone's do not (#578; ADR-0040's
//! amendment of 2026-12-27). A push that fast-forwards the remote's notes
//! replaces their whole tree, so whatever this clone's lack is gone from it.
//! `sync` asks here before it makes the remote's notes a parent of this
//! clone's, and before it pushes over them.
//!
//! The two are compared by content, whatever the ancestry says: each side's
//! notes tree is walked as Git loads it, a subtree or a note both hold is
//! skipped, and only the notes that differ are read. A record is here when
//! this clone's note for the same commit has it with the same content, or
//! when a disposition rejected it for the copy this clone holds.

use crate::import::{is_rejected, rejected_digests};
use crate::metadata::{Findings, findings};
use crate::notes_write::{NoteKind, classify_note_text};
use crate::record_source::{Container, Contents, RecordSource};
use crate::records::short;
use causet_engine::engine::{self, NoteTreeEntry, parse_note_tree};
use causet_engine::errors::{GitError, GitResult};
use causet_engine::session::with_object_session;
use causet_model::canonical::{legacy_canonical_json, record_digest};
use causet_model::js::{get, nullish, text as js_text};
use causet_model::json::{Object, Value, lossy, parse, string};
use causet_model::note::NoteText;
use causet_model::trailer::trim;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// How many of the things left out a line for a person names.
pub const NAMED: usize = 3;

/// The most fan-out directories and notes one side's notes tree is walked to.
/// Git's own fan-out needs no more than 65,793 directories for the notes an
/// envelope can carry; a few small trees that name each other can stand for
/// far more.
const MOST_DIRECTORIES: usize = 1 << 18;
const MOST_NOTES: usize = 1_000_000;

/// One thing of the remote's that this clone lacks: a whole note, one record
/// of it, or what its container holds beside the records.
pub struct LeftOut {
  pub commit: String,
  /// The record's identifier, or null where no one record is meant.
  pub record: Value,
  /// The record's digest, as an import names it.
  pub digest: Option<String>,
  /// A diagnostic code of the metadata inventory, or one of this module's:
  /// `unknown-member`, `changed-here` and `absent-here`.
  pub reason: String,
  /// The reason for a person, once `explain` has given it.
  pub message: String,
}

impl LeftOut {
  pub fn to_value(&self) -> Value {
    let mut object = Object::new();
    object.set("commit", string(&self.commit));
    object.set("kind", string(if self.digest.is_some() { "record" } else { "note" }));
    object.set("record", self.record.clone());
    object.set("reason", string(&self.reason));
    object.set("message", string(&self.message));
    Value::Object(object)
  }
}

/// The first few of the reported `items`, and how many more there are.
pub fn describe(items: &[Value]) -> String {
  let member = |item: &Value, name: &str| js_text(get(Some(item), name));
  let mut named: Vec<String> = items
    .iter()
    .take(NAMED)
    .map(|item| {
      let what = match get(Some(item), "record") {
        _ if member(item, "kind") == "note" => "the note".to_string(),
        id if nullish(id) => "a record".to_string(),
        id => format!("record {}", printable(&js_text(id))),
      };
      format!("{what} on {} ({})", short(get(Some(item), "commit")), member(item, "message"))
    })
    .collect();
  if items.len() > NAMED {
    named.push(format!("and {} more", items.len() - NAMED));
  }
  named.join("; ")
}

/// A remote's text as one short word of plain letters: nothing a terminal
/// obeys, and nothing that reads as part of the sentence around it. Every
/// identifier cst writes is shown as it is.
fn printable(text: &str) -> String {
  let mut shown: String = text
    .chars()
    .take(80)
    .map(|letter| if letter.is_ascii_graphic() && letter != '\'' { letter } else { '\u{fffd}' })
    .collect();
  if text.chars().count() > 80 {
    shown.push('…');
  }
  shown
}

/// Refuse a notes tree walked to more `directories` or `notes` than any real
/// one has.
fn within(directories: usize, notes: usize) -> GitResult<()> {
  if directories > MOST_DIRECTORIES || notes > MOST_NOTES {
    return Err(GitError::new(
      "resource-bound-exceeded",
      format!("A notes tree has more than {MOST_DIRECTORIES} directories or {MOST_NOTES} notes."),
    ));
  }
  Ok(())
}

/// One side's notes: the blobs Git would show for each commit.
type Attached = BTreeMap<String, BTreeSet<String>>;

/// The notes of each notes commit that the other does not have on the same
/// commit.
fn differing(commits: [Option<&str>; 2], cwd: &str) -> GitResult<[Attached; 2]> {
  let mut found = [Attached::new(), Attached::new()];
  let (mut directories, mut notes) = ([0; 2], [0; 2]);
  let mut level: Vec<(usize, String, String)> = commits
    .iter()
    .enumerate()
    .filter_map(|(side, commit)| commit.map(|commit| (side, format!("{commit}^{{tree}}"), String::new())))
    .collect();
  while !level.is_empty() {
    let expressions: Vec<String> =
      level.iter().map(|(_, expression, _)| expression.clone()).collect::<BTreeSet<_>>().into_iter().collect();
    let read = engine::read_git_objects(&expressions, cwd)?.records;
    let trees: HashMap<&str, _> = expressions.iter().map(String::as_str).zip(&read).collect();
    if let [(_, theirs, at), (_, ours, other)] = level.as_slice()
      && at == other
      && trees[theirs.as_str()].oid.is_some()
      && trees[theirs.as_str()].oid == trees[ours.as_str()].oid
    {
      break;
    }
    let mut next = [BTreeSet::new(), BTreeSet::new()];
    for (side, expression, prefix) in &level {
      let tree = trees[expression.as_str()];
      let entries = (tree.exists && tree.kind.as_deref() == Some("tree"))
        .then(|| {
          let width = tree.oid.as_ref().map_or(0, |oid| oid.len() / 2);
          parse_note_tree(tree.content.as_deref().unwrap_or_default(), width, prefix)
        })
        .flatten()
        .ok_or_else(|| GitError::new("malformed-input", "A notes tree is missing or malformed."))?;
      for entry in entries {
        match entry {
          NoteTreeEntry::Note { target, note } => {
            notes[*side] += 1;
            found[*side].entry(target).or_default().insert(note);
          }
          NoteTreeEntry::Fanout { tree, prefix } => {
            directories[*side] += 1;
            next[*side].insert((tree, prefix));
          }
        }
      }
      within(directories[*side], notes[*side])?;
    }
    let [theirs, ours] = &next;
    level = theirs
      .difference(ours)
      .map(|entry| (0, entry))
      .chain(ours.difference(theirs).map(|entry| (1, entry)))
      .map(|(side, (tree, prefix))| (side, tree.clone(), prefix.clone()))
      .collect();
  }
  let [theirs, ours] = &mut found;
  theirs.retain(|commit, notes| {
    let same = ours.get(commit) == Some(notes);
    if same {
      ours.remove(commit);
    }
    !same
  });
  Ok(found)
}

/// The content of each blob of `notes` that exists.
fn contents<'a>(notes: impl Iterator<Item = &'a String>, cwd: &str) -> GitResult<HashMap<String, Vec<u8>>> {
  let unique: Vec<String> = notes.collect::<BTreeSet<_>>().into_iter().cloned().collect();
  if unique.is_empty() {
    return Ok(HashMap::new());
  }
  let objects = engine::read_git_objects(&unique, cwd)?.records;
  Ok(
    unique
      .into_iter()
      .zip(objects)
      .filter(|(_, object)| object.exists && object.kind.as_deref() == Some("blob"))
      .map(|(note, object)| (note, object.content.unwrap_or_default()))
      .collect(),
  )
}

/// What a note holds: the records of its container and the members beside
/// them and its schema, or, for `text` that is no JSON, the one record a
/// rewrite of the note keeps the text in.
struct Held {
  text: bool,
  records: Vec<Value>,
  members: Vec<(String, Value)>,
}

impl Held {
  fn of(note: &Object) -> Held {
    Held {
      text: false,
      records: match note.get("records") {
        Some(Value::Array(records)) => records.clone(),
        _ => Vec::new(),
      },
      members: note
        .keys()
        .into_iter()
        .map(|name| (lossy(name), note.get_units(name).cloned().unwrap_or(Value::Null)))
        .filter(|(name, _)| name != "schema" && name != "records")
        .collect(),
    }
  }

  /// What a remote's note holds as this build reads it. `Err` when it reads
  /// nothing of it, or not all of it, which only the same bytes hold: with
  /// why, where the inventory does not say.
  fn of_theirs(bytes: &[u8]) -> Result<Held, &'static str> {
    let (note, kind) = classify_note_text(&NoteText::of(bytes));
    match kind {
      NoteKind::Oversize | NoteKind::Foreign => Err(""),
      _ if std::str::from_utf8(bytes).is_err() => Err("its text is not UTF-8"),
      NoteKind::Legacy => Ok(Held { text: true, ..Held::of(&note) }),
      NoteKind::Empty | NoteKind::Accept => Ok(Held::of(&note)),
    }
  }

  /// What this clone's own note holds: also where the note is over a bound
  /// or of another version, since a push would carry it as it is.
  fn of_ours(bytes: &[u8]) -> Held {
    let (note, kind) = classify_note_text(&NoteText::of(bytes));
    match kind {
      NoteKind::Oversize | NoteKind::Foreign => match parse(trim(&String::from_utf8_lossy(bytes))) {
        Ok(Value::Object(note)) => Held::of(&note),
        _ => Held::of(&Object::new()),
      },
      NoteKind::Empty | NoteKind::Legacy | NoteKind::Accept => Held::of(&note),
    }
  }
}

/// The names of the members of `theirs` that no note of `here` has with the
/// same value.
fn beside<'a>(theirs: &'a Held, here: &[Held]) -> Vec<&'a str> {
  theirs
    .members
    .iter()
    .filter(|(name, value)| {
      !here
        .iter()
        .flat_map(|note| &note.members)
        .any(|(other, kept)| other == name && legacy_canonical_json(kept) == legacy_canonical_json(value))
    })
    .map(|(name, _)| name.as_str())
    .collect()
}

/// The identifiers of every record in the notes commit `ours`.
fn every_id(ours: Option<&str>, cwd: &str) -> GitResult<HashSet<String>> {
  let [notes, _] = differing([ours, None], cwd)?;
  let blobs = contents(notes.values().flatten(), cwd)?;
  Ok(
    blobs
      .values()
      .flat_map(|bytes| Held::of_ours(bytes).records)
      .filter_map(|record| get(Some(&record), "id").map(legacy_canonical_json))
      .collect(),
  )
}

/// What the notes commit `theirs` holds that the notes commit `ours` does not,
/// in the order of the commits the notes are on. Both commits are in this
/// clone's object store. `explain` says why.
pub fn left_out(theirs: &str, ours: Option<&str>, cwd: &str) -> GitResult<Vec<LeftOut>> {
  if ours == Some(theirs) {
    return Ok(Vec::new());
  }
  with_object_session(cwd, || {
    let [theirs_notes, ours_notes] = differing([Some(theirs), ours], cwd)?;
    if theirs_notes.is_empty() {
      return Ok(Vec::new());
    }
    let blobs = contents(
      theirs_notes
        .iter()
        .flat_map(|(commit, notes)| notes.iter().chain(ours_notes.get(commit).into_iter().flatten())),
      cwd,
    )?;
    let rejected = rejected_digests(cwd)?;
    let mut all_ids: Option<HashSet<String>> = None;
    let mut missing = Vec::new();
    for (commit, notes) in &theirs_notes {
      let item = |record: Value, digest: Option<String>, reason: &str, message: String| LeftOut {
        commit: commit.clone(),
        record,
        digest,
        reason: reason.to_string(),
        message,
      };
      // Git shows two spellings of one note path as one text, which is no
      // container; a push that kept both blobs would have been the same note.
      let read = match notes.iter().collect::<Vec<_>>().as_slice() {
        [note] => blobs.get(*note).map_or(Err(""), |bytes| Held::of_theirs(bytes)),
        _ => Err(""),
      };
      let held = match read {
        Ok(held) => held,
        Err(why) => {
          missing.push(item(Value::Null, None, if why.is_empty() { "" } else { "malformed-record" }, why.to_string()));
          continue;
        }
      };
      let here: Vec<Held> = ours_notes
        .get(commit)
        .into_iter()
        .flatten()
        .filter_map(|note| blobs.get(note))
        .map(|bytes| Held::of_ours(bytes))
        .collect();
      let mut known: HashSet<String> =
        here.iter().flat_map(|note| &note.records).map(|record| record_digest(commit, record)).collect();
      let ids: HashSet<String> = here
        .iter()
        .flat_map(|note| &note.records)
        .filter_map(|record| get(Some(record), "id").map(legacy_canonical_json))
        .collect();
      for record in &held.records {
        let digest = record_digest(commit, record);
        let id = get(Some(record), "id");
        if known.contains(&digest) {
          continue;
        }
        let named = id.map(legacy_canonical_json).unwrap_or_default();
        // A rejection chose this clone's copy, so it says nothing once that
        // copy is gone. The copy can be on another commit.
        if is_rejected(&rejected, id, &digest) {
          if all_ids.is_none() && !ids.contains(&named) {
            all_ids = Some(every_id(ours, cwd)?);
          }
          if ids.contains(&named) || all_ids.as_ref().is_some_and(|all| all.contains(&named)) {
            continue;
          }
        }
        if held.text {
          missing.push(item(Value::Null, None, "", String::new()));
          continue;
        }
        let reason = if !nullish(id) && ids.contains(&named) { "changed-here" } else { "absent-here" };
        missing.push(item(id.cloned().unwrap_or(Value::Null), Some(digest.clone()), reason, String::new()));
        known.insert(digest);
      }
      let others: Vec<String> = beside(&held, &here).into_iter().map(|name| format!("'{}'", printable(name))).collect();
      if !others.is_empty() {
        let message = format!("its container also holds {}, which this build does not carry", others.join(", "));
        missing.push(item(Value::Null, None, "unknown-member", message));
      }
    }
    Ok(missing)
  })
}

/// Say why each of `left`, from the notes commit `theirs`, is not here. That
/// takes the inventory of all its notes, so it is asked only for what is
/// reported, and never under the notes lock.
pub fn explain(left: &mut [LeftOut], theirs: &str, cwd: &str) -> GitResult<()> {
  if left.is_empty() {
    return Ok(());
  }
  let context = engine::repo_context(cwd)?;
  let found = with_object_session(cwd, || findings(&context, &NotesOf { commit: theirs, cwd }))?;
  for entry in left.iter_mut().filter(|entry| entry.message.is_empty()) {
    give_reason(entry, &found);
  }
  Ok(())
}

/// What the inventory finds wrong with `entry`, or that it finds nothing and
/// this clone's notes just do not have it.
fn give_reason(entry: &mut LeftOut, found: &Findings) {
  let code = match &entry.digest {
    None => Some(found.of_note(&entry.commit).unwrap_or("malformed-record")),
    Some(_) => found.of_record(&entry.commit, &entry.record),
  };
  if let Some(code) = code {
    entry.reason = code.to_string();
  }
  entry.message = match (entry.reason.as_str(), entry.digest.is_some()) {
    ("oversize-record", _) => "over a resource bound",
    ("missing-note-object", _) => "its text is not in this clone",
    ("unknown-schema", _) => "of a version this build does not read",
    ("malformed-record", false) => "not a record container",
    ("malformed-record", true) => "not a valid record",
    ("missing-attachment", _) => "waiting for its commit, which is not in this clone",
    ("missing-referenced-object" | "missing-resolution-blob", _) => {
      "waiting for an object it names, which is not in this clone"
    }
    ("missing-resolution-ref", _) => "its resolution ref is missing here or names another commit",
    ("resolution-signature-mismatch", _) => "its resolution does not match its signature",
    ("record-id-conflict", _) => "its identifier names two different records",
    ("changed-here", _) => "this clone's copy says something else",
    _ => "not in this clone's notes",
  }
  .to_string();
}

/// Every note of one notes commit, for the inventory to judge.
struct NotesOf<'a> {
  commit: &'a str,
  cwd: &'a str,
}

impl RecordSource for NotesOf<'_> {
  fn containers(&self) -> GitResult<Vec<Container>> {
    let [attached, _] = differing([Some(self.commit), None], self.cwd)?;
    let blobs = contents(attached.values().flatten(), self.cwd)?;
    Ok(
      attached
        .into_iter()
        .map(|(target, notes)| {
          let texts: Vec<&Vec<u8>> = notes.iter().filter_map(|note| blobs.get(note)).collect();
          Container {
            target,
            id: notes.iter().next().cloned().unwrap_or_default(),
            contents: match texts.as_slice() {
              [] => None,
              [text] => Some(NoteText::of(text)),
              several => Some(NoteText::of(&several.iter().map(|text| text.as_slice()).collect::<Vec<_>>().join(&b"\n\n"[..]))),
            }
            .map(Contents::Stored),
          }
        })
        .collect(),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use causet_model::schemas::within_bound;

  fn held(text: &str) -> Held {
    Held::of_ours(text.as_bytes())
  }

  fn left(id: &str) -> Value {
    LeftOut {
      commit: "0123456789abcdef".into(),
      record: string(id),
      digest: Some("d".into()),
      reason: "absent-here".into(),
      message: "moved".into(),
    }
    .to_value()
  }

  #[test]
  fn a_line_names_three_things_and_counts_only_what_it_leaves_out() {
    let items: Vec<Value> = ["a", "b", "c", "d"].map(left).into();
    assert_eq!(
      describe(&items[..3]),
      "record a on 0123456789ab (moved); record b on 0123456789ab (moved); record c on 0123456789ab (moved)"
    );
    assert!(describe(&items).ends_with("record c on 0123456789ab (moved); and 1 more"));
  }

  #[test]
  fn a_remotes_text_is_shown_as_one_bounded_word() {
    assert_eq!(printable("prov_1"), "prov_1");
    assert_eq!(printable("a' b\u{1b}é"), "a\u{fffd}\u{fffd}b\u{fffd}\u{fffd}");
    assert_eq!(printable(&"x".repeat(80)), "x".repeat(80));
    assert_eq!(printable(&"x".repeat(81)), format!("{}…", "x".repeat(80)));
  }

  #[test]
  fn a_notes_tree_is_bounded_in_directories_and_in_notes() {
    assert!(within(MOST_DIRECTORIES, MOST_NOTES).is_ok());
    assert!(within(MOST_DIRECTORIES + 1, 0).is_err());
    assert!(within(0, MOST_NOTES + 1).is_err());
  }

  #[test]
  fn a_member_beside_the_records_is_here_only_with_the_same_value() {
    let theirs = held(r#"{"schema":"causet.note/v1","records":[],"other":"kept","more":{"b":1,"a":2}}"#);
    assert_eq!(beside(&theirs, &[]), ["other", "more"]);
    assert_eq!(
      beside(&theirs, &[held(r#"{"schema":"causet.note/v1","records":[{}],"other":"changed","more":{"a":2,"b":1}}"#)]),
      ["other"]
    );
    assert!(beside(&theirs, &[held(r#"{"records":[],"more":{"a":2,"b":1},"other":"kept"}"#)]).is_empty());
  }

  #[test]
  fn this_clones_own_note_holds_its_records_over_a_bound_and_its_text() {
    let over = (1..).find(|count| !within_bound("noteContainerRecords", *count as u64)).unwrap_or_default();
    let many = format!(r#"{{"schema":"causet.note/v1","records":[{}]}}"#, vec!["{}"; over].join(","));
    assert!(Held::of_theirs(many.as_bytes()).is_err());
    assert_eq!(held(&many).records.len(), over);
    let theirs = Held::of_theirs(b"written by hand\n\n").ok().expect("text is read");
    assert!(theirs.text);
    let digests = |note: &Held| note.records.iter().map(|record| record_digest("c", record)).collect::<Vec<_>>();
    assert_eq!(digests(&theirs), digests(&held("written by hand\n")));
    assert_eq!(theirs.records.len(), 1);
  }
}
