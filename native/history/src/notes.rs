//! How a notes tree's notes become facts (facts.md §5.2), as the Git-backed
//! reader reads them: the notes one attachment has under several spellings
//! of its path are one note; a note that is not content gives no fact; a note
//! that is no readable container, or one that holds no record, is one parked
//! fact; each record is a fact when import can take it, its object IDs the
//! native IDs of what they name, but for one the store does not hold and the
//! validators do not look for, which stays a Git ID (#532); a record import
//! cannot take is parked; and a record that gives what an earlier one gave, a
//! fact or a parked one, is parked as a numbered copy, so every copy is
//! counted and its logical ID stays conflicted (#568).

use crate::action::{ActionActor, Time};
use crate::commit::{claimed, last_line, split};
use crate::fact::{Cause, Fact, Reason, SECOND_COPY};
use crate::signature::Signature;
use causet_model::canonical::canonical_json;
use causet_model::json::{self, Object, Value};
use causet_model::note::NoteText;
use causet_model::schemas::{canonical_schema, object_id_fields, referenced_objects, validate_note_record, within_bound};
use causet_store::id::NativeId;
use std::collections::{HashMap, HashSet};

/// The container schema a note holds.
const NOTE_SCHEMA: &str = "causet.note/v1";

/// One note of a notes tree.
#[derive(Clone, Debug)]
pub struct Note {
  /// The Git ID of the object it is attached to, in lowercase hex.
  pub attachment: String,
  /// Its bytes, or `None` when it is not content.
  pub bytes: Option<Vec<u8>>,
}

/// The one note Git makes of those one attachment has in a notes tree, under
/// several spellings of its path (§5.2), as `combine_notes_concatenate` in
/// its `notes.c` does: each part is a note's bytes, or `None` when it is not
/// content, in byte order of path. A part that repeats the text so far, or
/// is empty or no content, adds nothing; any other replaces a text so far
/// that is empty or no content, and otherwise is appended to it: the text
/// loses one trailing line feed, if it has one, and two line feeds and the
/// part follow.
pub fn combined(parts: impl IntoIterator<Item = Option<Vec<u8>>>) -> Option<Vec<u8>> {
  let mut parts = parts.into_iter();
  let mut text = parts.next()?;
  for part in parts {
    let Some(part) = part.filter(|part| !part.is_empty()) else { continue };
    match &mut text {
      Some(text) if *text == part => {}
      Some(text) if !text.is_empty() => {
        text.pop_if(|last| *last == b'\n');
        text.extend_from_slice(b"\n\n");
        text.extend_from_slice(&part);
      }
      _ => text = Some(part),
    }
  }
  text
}

/// The facts the notes give, in order. Each attachment has one note, the one
/// `combined` gives, and a fact names its attachment, so only a record that
/// repeats an earlier one of its note gives a fact again: it gives a parked
/// copy instead, numbered so that each copy is a fact of its own. `format`
/// is the Git algorithm's name the validators judge object IDs in, and
/// `native` the native ID of the object a Git ID names, when the store holds
/// one: a commit's or tag's native form where import derived one.
pub fn facts_of_notes(
  notes: &[Note],
  format: &str,
  mut native: impl FnMut(&str) -> Option<NativeId>,
) -> Vec<Fact> {
  let mut facts: Vec<Fact> = Vec::new();
  for note in notes {
    // A note that is not content, such as a tree, gives no fact: the
    // Git-backed reader reads only blob notes (§5.2).
    let Some(bytes) = note.bytes.as_deref() else { continue };
    let place = note.attachment.as_bytes().to_vec();
    let Some(container) = read_container(bytes) else {
      facts.push(Fact::Parked { reason: Reason::Unreadable, place, id: None, bytes: bytes.to_vec() });
      continue;
    };
    // Keep the container in the same view as its records. A write after
    // undo or restore must see that view's members beside records (§5.2, 4).
    if let Some(bytes) = container.empty {
      facts.push(Fact::Parked { reason: Reason::Empty, place: place.clone(), id: None, bytes });
    }
    // How many of the note's records have given each fact, parked ones too.
    let mut given: HashMap<NativeId, u64> = HashMap::new();
    for (record, text) in container.records {
      let parked = |reason, bytes| Fact::Parked {
        reason,
        place: place.clone(),
        id: member_text(&record, "id").map(String::into_bytes),
        bytes,
      };
      let fact = fact_of_record(&record, &note.attachment, format, &mut native)
        .unwrap_or_else(|cause| parked(Reason::Untaken(cause), text.clone()));
      let copy = given.entry(fact.id()).and_modify(|copies| *copies += 1).or_insert(1);
      // One given before is a repeated copy (§5.2, 3).
      facts.push(if *copy < SECOND_COPY { fact } else { parked(Reason::Repeated(*copy), text) });
    }
  }
  facts
}

struct Container {
  /// Each record with its JSON text as the note holds it.
  records: Vec<(Value, Vec<u8>)>,
  /// The stored note without its records, when the records alone do not
  /// account for the note (§5.2, 4).
  empty: Option<Vec<u8>>,
}

/// A readable note container, or `None` for a note over the container
/// bounds, not JSON, or not a `causet.note/v1` container (§5.2, 1).
fn read_container(bytes: &[u8]) -> Option<Container> {
  let NoteText::Text(text) = NoteText::of(bytes) else {
    return None;
  };
  let parsed = json::parse(&text).ok()?;
  let schema = member_text(&parsed, "schema")?;
  let Value::Object(note) = parsed else { return None };
  let Some(Value::Array(records)) = note.get("records") else {
    return None;
  };
  if canonical_schema(&schema) != NOTE_SCHEMA || !within_bound("noteContainerRecords", records.len() as u64) {
    return None;
  }
  // Remove the elements from the stored bytes, before UTF-8 replacement
  // can make the empty container longer than the stored note (#563).
  let spans = record_spans(bytes)?;
  if spans.len() != records.len() {
    return None;
  }
  let empty = if records.is_empty() {
    Some(bytes.to_vec())
  } else if note.len() > 2 || schema != NOTE_SCHEMA {
    Some([&bytes[..spans.first()?.0], &bytes[spans.last()?.1..]].concat())
  } else {
    None
  };
  let texts = spans.into_iter().map(|(start, end)| String::from_utf8_lossy(&bytes[start..end]).into_owned().into_bytes());
  Some(Container { records: records.iter().cloned().zip(texts).collect(), empty })
}

/// A record's member, when it is a string.
fn member_text(record: &Value, name: &str) -> Option<String> {
  match causet_model::js::get(Some(record), name) {
    Some(Value::String(units)) => Some(json::lossy(units)),
    _ => None,
  }
}

/// The object IDs a record holds (§3.2), each with the field it is at and in
/// lowercase: every string at one of its family's object-ID fields.
pub fn object_ids(record: &Value) -> Vec<(String, String)> {
  let fields: HashSet<&str> = member_text(record, "schema")
    .map(|schema| object_id_fields(&schema).iter().copied().collect())
    .unwrap_or_default();
  let mut found = Vec::new();
  collect_ids(record, "", &fields, &mut found);
  found
}

fn collect_ids(value: &Value, path: &str, fields: &HashSet<&str>, found: &mut Vec<(String, String)>) {
  match value {
    Value::String(units) if fields.contains(path) => {
      found.push((path.to_string(), json::lossy(units).to_ascii_lowercase()));
    }
    Value::Array(items) => {
      for item in items {
        collect_ids(item, path, fields, found);
      }
    }
    Value::Object(object) => {
      for key in object.keys() {
        let name = json::lossy(key);
        let child = if path.is_empty() { name } else { format!("{path}.{name}") };
        collect_ids(object.get_units(key).expect("a key it lists"), &child, fields, found);
      }
    }
    _ => {}
  }
}

/// The object-ID fields of a record whose objects must be held (§3.2): those
/// the validators look for, and a disposition's one, `attachment`, which is
/// no object-ID field of a note record.
pub(crate) fn required_fields(record: &Value) -> HashSet<String> {
  referenced_objects(Some(record)).into_iter().map(|object| object.field).chain(["attachment".to_string()]).collect()
}

/// The native ID a text at an object-ID field of a fact's record is, when
/// the fact's `names` list it; any other text there is a Git ID kept as the
/// original held it (§3.2). A SHA-256 Git ID is as long as a native ID, so
/// only the names tell them apart.
pub fn native_id_in(text: &str, names: &[NativeId]) -> Option<NativeId> {
  NativeId::from_hex(text).filter(|id| names.contains(id))
}

/// The object IDs of a record import can take (§5.2, 2) that name an object
/// `held` says the store holds, or why it cannot (§3.3), the first of these
/// checks it fails: of a note-record family in a version this build knows
/// and valid by its schema with its attachment; inside the canonical
/// profile; and with its attachment and each object the validators look for
/// held. The fact derivation and the roots both ask this, so every record
/// that becomes a fact has given its roots.
fn acceptance(
  record: &Value,
  attachment: &str,
  format: &str,
  held: &mut impl FnMut(&str) -> bool,
) -> Result<Vec<(String, String)>, Cause> {
  let Value::Object(members) = record else {
    return Err(Cause::Invalid);
  };
  let mut attached = members.clone();
  attached.set("attachedTo", json::string(attachment));
  if !validate_note_record(Some(&Value::Object(attached)), format).is_empty() {
    return Err(Cause::Invalid);
  }
  if canonical_json(record).is_err() {
    return Err(Cause::NonCanonical);
  }
  if !held(attachment) {
    return Err(Cause::MissingObject);
  }
  let required = required_fields(record);
  let mut ids = Vec::new();
  for (field, id) in object_ids(record) {
    if held(&id) {
      ids.push((field, id));
    } else if required.contains(&field) {
      return Err(Cause::MissingObject);
    }
  }
  Ok(ids)
}

/// The fact a record gives when import can take it, its object IDs the
/// native IDs of what they name (§3.2), or why it cannot: `acceptance`'s
/// reasons, or an unheld ID a reader would take for a native one.
fn fact_of_record(
  record: &Value,
  attachment: &str,
  format: &str,
  native: &mut impl FnMut(&str) -> Option<NativeId>,
) -> Result<Fact, Cause> {
  let mut natives: HashMap<String, NativeId> = HashMap::new();
  let mut lookup = |id: &str| {
    if natives.contains_key(id) {
      return true;
    }
    match native(id) {
      Some(found) => {
        natives.insert(id.to_string(), found);
        true
      }
      None => false,
    }
  };
  let ids = acceptance(record, attachment, format, &mut lookup)?;
  let subject = natives[attachment];
  let mut names: Vec<NativeId> = ids.iter().map(|(_, id)| natives[id]).collect();
  names.push(subject);
  names.sort();
  names.dedup();
  if object_ids(record).iter().any(|(_, id)| !natives.contains_key(id) && native_id_in(id, &names).is_some()) {
    return Err(Cause::MissingObject);
  }
  let fields: HashSet<String> = ids.into_iter().map(|(field, _)| field).collect();
  let translated = translate(record, "", &fields, &natives);
  // Translating swaps one ID string for another, and a valid record has a
  // string schema, so neither can fail where acceptance passed.
  let canonical = canonical_json(&translated).expect("a record inside the profile stays inside it translated");
  let schema = member_text(record, "schema").expect("a valid record has a string schema").into_bytes();
  Ok(Fact::Record { schema, actor: None, subject: Some(subject), names, record: canonical.into_bytes() })
}

/// A record with the object ID at each of `fields` (dotted paths, arrays
/// not counted) replaced by the text form of the native ID of what it names,
/// or left as it is when `natives` has none.
pub(crate) fn translate(value: &Value, path: &str, fields: &HashSet<String>, natives: &HashMap<String, NativeId>) -> Value {
  match value {
    Value::String(units) if fields.contains(path) => {
      natives.get(&json::lossy(units).to_ascii_lowercase()).map_or_else(|| value.clone(), |id| json::string(&id.hex()))
    }
    Value::Array(items) => Value::Array(items.iter().map(|item| translate(item, path, fields, natives)).collect()),
    Value::Object(object) => {
      let mut copy = Object::new();
      for key in object.keys() {
        let name = json::lossy(key);
        let child = if path.is_empty() { name } else { format!("{path}.{name}") };
        copy.insert(key.clone(), translate(object.get_units(key).expect("a key it lists"), &child, fields, natives));
      }
      Value::Object(copy)
    }
    other => other.clone(),
  }
}

/// The family whose `resolutionCommit` is a carrier, and no root (§5.5).
const RESOLUTION_SCHEMA: &str = "causet.resolution/v1";

/// The held objects named by the records that pass `acceptance` (§5.5), as
/// Git IDs in lowercase hex: each commit or Git tag among them is a root of
/// import's walk, so it gets a native commit or tag, and import leaves out
/// the rest. A resolution's `resolutionCommit`, also its subject, is a
/// carrier and is no root. A record `fact_of_record` then parks, since an unheld ID of it
/// spells a native one, has given its roots all the same: that is known only
/// once the native IDs are. `held` says whether the store holds an object.
pub fn roots_of_notes(notes: &[Note], format: &str, held: impl Fn(&str) -> bool) -> Vec<String> {
  let mut roots = Vec::new();
  for note in notes {
    let Some(container) = note.bytes.as_deref().and_then(read_container) else {
      continue;
    };
    for (record, _) in container.records {
      let Ok(ids) = acceptance(&record, &note.attachment, format, &mut |id| held(id)) else {
        continue;
      };
      let resolution = member_text(&record, "schema").is_some_and(|schema| canonical_schema(&schema) == RESOLUTION_SCHEMA);
      for (field, id) in ids {
        if !(resolution && field == "resolutionCommit") {
          roots.push(id);
        }
      }
    }
  }
  roots
}

/// The actor and time of the entry import writes for a notes commit (§5.1),
/// from its committer line as an author's actor is derived: no kind, and none
/// when the line is empty or missing; the time only when the line is in
/// form `00`.
pub fn notes_commit_action(payload: &[u8]) -> (Option<ActionActor>, Option<Time>) {
  let (header, _) = split(payload);
  let Some(line) = last_line(header, b"committer ") else {
    return (None, None);
  };
  let actor = claimed(&line).map(|actor| ActionActor { actor, kind: None, on_behalf_of: None });
  let time = match Signature::from_line(&line) {
    Signature::Fields { time, offset, .. } => Some(Time { seconds: time, offset }),
    _ => None,
  };
  (actor, time)
}

/// The byte span of each element of a container's `records` array, from its
/// first byte to its last, in a text already parsed as JSON: of its last
/// `records` member, whose value `JSON.parse` keeps.
fn record_spans(text: &[u8]) -> Option<Vec<(usize, usize)>> {
  // The decoded, trimmed text parsed as an object. Its opening brace
  // follows any leading ECMAScript whitespace, including a BOM.
  let mut at = skip_space(text, text.iter().position(|&byte| byte == b'{')? + 1);
  let mut found = None;
  while text.get(at) != Some(&b'}') {
    let key_end = value_end(text, at)?;
    let key = json::parse(&String::from_utf8_lossy(&text[at..key_end])).ok()?;
    at = skip_space(text, key_end);
    if text.get(at) != Some(&b':') {
      return None;
    }
    at = skip_space(text, at + 1);
    let end = value_end(text, at)?;
    if matches!(&key, Value::String(units) if json::lossy(units) == "records") && text[at] == b'[' {
      found = Some(elements(text, at)?);
    }
    at = skip_space(text, end);
    if text.get(at) == Some(&b',') {
      at = skip_space(text, at + 1);
    }
  }
  found
}

/// The spans of an array's elements, the array starting at `at`.
fn elements(text: &[u8], at: usize) -> Option<Vec<(usize, usize)>> {
  let mut spans = Vec::new();
  let mut at = skip_space(text, at + 1);
  while text.get(at) != Some(&b']') {
    let end = value_end(text, at)?;
    spans.push((at, end));
    at = skip_space(text, end);
    if text.get(at) == Some(&b',') {
      at = skip_space(text, at + 1);
    }
  }
  Some(spans)
}

/// JSON's whitespace.
fn skip_space(text: &[u8], mut at: usize) -> usize {
  while matches!(text.get(at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
    at += 1;
  }
  at
}

/// Where the JSON value starting at `at` ends, one past its last byte.
fn value_end(text: &[u8], at: usize) -> Option<usize> {
  match text.get(at)? {
    b'"' => {
      let mut at = at + 1;
      loop {
        match text.get(at)? {
          b'\\' => at += 2,
          b'"' => return Some(at + 1),
          _ => at += 1,
        }
      }
    }
    b'{' | b'[' => {
      let mut depth = 0usize;
      let mut at = at;
      loop {
        match text.get(at)? {
          b'"' => {
            at = value_end(text, at)?;
            continue;
          }
          b'{' | b'[' => depth += 1,
          b'}' | b']' => {
            depth -= 1;
            if depth == 0 {
              return Some(at + 1);
            }
          }
          _ => {}
        }
        at += 1;
      }
    }
    _ => {
      let mut at = at;
      while !matches!(text.get(at), None | Some(b',' | b']' | b'}' | b' ' | b'\t' | b'\n' | b'\r')) {
        at += 1;
      }
      Some(at)
    }
  }
}
