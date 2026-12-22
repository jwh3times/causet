//! How a notes tree's notes become facts (facts.md §5.2): each record a fact
//! when import can take it, with its object IDs translated to native ones,
//! and a parked fact for a note it cannot read, a container with no record, a
//! record it cannot take, and a repeated copy.

use causet_history::fact::{Cause, Fact, Reason};
use causet_history::notes::{Note, facts_of_notes};
use causet_model::json::{self, Value};
use causet_store::id::NativeId;
use std::path::PathBuf;

fn vectors() -> Value {
  let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    .join("../../docs/native-history/facts-vectors.json");
  json::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn unhex(text: &str) -> Vec<u8> {
  (0..text.len())
    .step_by(2)
    .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
    .collect()
}

fn member<'a>(value: &'a Value, name: &str) -> &'a Value {
  match value {
    Value::Object(object) => object.get(name).unwrap_or_else(|| panic!("no member {name}")),
    _ => panic!("not an object"),
  }
}

fn text(value: &Value) -> String {
  match value {
    Value::String(units) => json::lossy(units),
    _ => panic!("not a string"),
  }
}

fn items(value: &Value) -> &[Value] {
  match value {
    Value::Array(items) => items,
    _ => panic!("not an array"),
  }
}

/// The vector of this name's ID.
fn vector_id(name: &str) -> NativeId {
  let vector = items(member(&vectors(), "vectors"))
    .iter()
    .find(|vector| text(member(vector, "name")) == name)
    .unwrap_or_else(|| panic!("no vector {name}"))
    .clone();
  NativeId::from_hex(&text(member(&vector, "id"))).unwrap()
}

/// The note on the example commit at the given notes commit (1 or 2).
fn vector_note(commit: f64) -> (String, Vec<u8>) {
  let note = items(member(&vectors(), "notes"))
    .iter()
    .find(|note| matches!(member(note, "commit"), Value::Number(n) if *n == commit))
    .unwrap()
    .clone();
  (text(member(&note, "attachment")), unhex(&text(member(&note, "blob"))))
}

const EXAMPLE_GIT: &str = "2425d53ec1283e808c60bcaea110ba01aca5a887";
const EXAMPLE_NATIVE: &str = "d3c30235e65ae09ed09eb0c36e8b171e33b5b318c346beaa8adbdd49e1296565";

/// The store of the example: its commit, and nothing else.
fn held(git: &str) -> Option<NativeId> {
  (git == EXAMPLE_GIT).then(|| NativeId::from_hex(EXAMPLE_NATIVE).unwrap())
}

fn ids(facts: &[Fact]) -> Vec<NativeId> {
  let mut ids: Vec<NativeId> = facts.iter().map(Fact::id).collect();
  ids.sort();
  ids
}

fn sorted(mut ids: Vec<NativeId>) -> Vec<NativeId> {
  ids.sort();
  ids
}

#[test]
fn the_vectors_notes_give_the_vectors_facts() {
  let (attachment, first) = vector_note(1.0);
  let facts = facts_of_notes(&[Note { attachment: attachment.clone(), bytes: Some(first) }], "sha1", held);
  assert_eq!(
    ids(&facts),
    sorted(vec![vector_id("a provenance record"), vector_id("parked: a record of an unknown version")])
  );
  let (_, second) = vector_note(2.0);
  let facts = facts_of_notes(&[Note { attachment, bytes: Some(second) }], "sha1", held);
  assert_eq!(
    ids(&facts),
    sorted(vec![vector_id("the provenance record, replaced"), vector_id("parked: a record of an unknown version")])
  );
}

fn container(records: &str) -> Vec<u8> {
  format!("{{\"schema\":\"causet.note/v1\",\"records\":[{records}]}}").into_bytes()
}

fn provenance(id: &str, commit: &str) -> String {
  format!(
    r#"{{"schema":"causet.provenance/v1","type":"provenance","id":"{id}","commit":"{commit}","changeId":null,"actors":[{{"role":"authored","actor":"A U Thor <author@example.com>"}}],"origin":"declared","carriedFrom":[],"createdAt":"2005-04-07T22:13:13.000Z"}}"#
  )
}

fn parked(facts: &[Fact]) -> Vec<(Reason, Vec<u8>, Option<Vec<u8>>, Vec<u8>)> {
  facts
    .iter()
    .filter_map(|fact| match fact {
      Fact::Parked { reason, place, id, bytes } => Some((*reason, place.clone(), id.clone(), bytes.clone())),
      Fact::Record { .. } => None,
    })
    .collect()
}

#[test]
fn a_note_import_cannot_read_is_one_parked_fact_holding_it_whole() {
  let place = EXAMPLE_GIT.as_bytes().to_vec();
  for bytes in [&b"not json at all"[..], b"{\"schema\":\"causet.other/v1\",\"records\":[]}", b"[1,2]", b""] {
    let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(bytes.to_vec()) }], "sha1", held);
    assert_eq!(parked(&facts), vec![(Reason::Unreadable, place.clone(), None, bytes.to_vec())], "{}", String::from_utf8_lossy(bytes));
    assert_eq!(facts.len(), 1);
  }
}

#[test]
fn a_container_with_no_record_is_one_parked_fact_holding_the_note_whole() {
  let place = EXAMPLE_GIT.as_bytes().to_vec();
  for bytes in [
    &br#"{"schema":"causet.note/v1","records":[]}"#[..],
    b" {\"schema\":\"vcs-lab.note/v1\",\"records\":[ ]}\n",
    br#"{"records":[],"extra":{"kept":1.5},"schema":"causet.note/v1"}"#,
  ] {
    let note = |attachment: &str| Note { attachment: attachment.into(), bytes: Some(bytes.to_vec()) };
    let facts = facts_of_notes(&[note(EXAMPLE_GIT)], "sha1", held);
    assert_eq!(parked(&facts), vec![(Reason::Empty, place.clone(), None, bytes.to_vec())], "{}", String::from_utf8_lossy(bytes));
    assert_eq!(facts.len(), 1);
    // An attachment the store does not hold gives the same fact at its own
    // place: the reader checks it, not import.
    let unheld = "0123456789abcdef0123456789abcdef01234567";
    assert_eq!(parked(&facts_of_notes(&[note(unheld)], "sha1", held)), vec![(Reason::Empty, unheld.as_bytes().to_vec(), None, bytes.to_vec())]);
  }
  // A container with a record gives that record's fact alone.
  let one = container(&provenance("prov_x", EXAMPLE_GIT));
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(one) }], "sha1", held);
  assert_eq!((facts.len(), parked(&facts)), (1, vec![]));
}

#[test]
fn a_note_that_is_not_content_gives_no_fact_as_the_git_backed_reader_reads_none() {
  // A tree or a commit as a note: the Git-backed reader reads only blob
  // notes, so it reports nothing for one, and the copy must report what the
  // original reports (§5.2). An empty blob note is still parked, so the two
  // never meet as one fact.
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: None }], "sha1", held);
  assert!(facts.is_empty(), "{facts:?}");
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(Vec::new()) }], "sha1", held);
  assert_eq!(parked(&facts), vec![(Reason::Unreadable, EXAMPLE_GIT.as_bytes().to_vec(), None, Vec::new())]);
}

#[test]
fn a_record_import_cannot_take_is_parked_with_its_text_as_the_note_holds_it() {
  let missing = "0123456789abcdef0123456789abcdef01234567";
  let unheld = carried_from("prov_unheld", missing);
  let invalid = r#"{ "schema" : "causet.provenance/v1", "type": "provenance", "id": "prov_invalid" }"#;
  let invalid_fraction = r#"{"schema":"causet.provenance/v1","id":"prov_invalid_fraction","n":1.5}"#;
  let note = container(&format!("{unheld}, {invalid},{invalid_fraction}"));
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(note) }], "sha1", held);
  let place = EXAMPLE_GIT.as_bytes().to_vec();
  assert_eq!(
    parked(&facts),
    vec![
      (Reason::Untaken(Cause::MissingObject), place.clone(), Some(b"prov_unheld".to_vec()), unheld.into_bytes()),
      (Reason::Untaken(Cause::Invalid), place.clone(), Some(b"prov_invalid".to_vec()), invalid.as_bytes().to_vec()),
      (Reason::Untaken(Cause::Invalid), place, Some(b"prov_invalid_fraction".to_vec()), invalid_fraction.as_bytes().to_vec()),
    ]
  );
  assert_eq!(facts.len(), 3);
}

/// A provenance record of the example commit carried from `from`.
fn carried_from(id: &str, from: &str) -> String {
  provenance(id, EXAMPLE_GIT)
    .replace(r#""origin":"declared","carriedFrom":[]"#, &format!(r#""origin":"carried","carriedFrom":["{from}"]"#))
}

/// A provenance record valid by its schema, with one more member.
fn provenance_with(id: &str, commit: &str, extra: &str) -> String {
  let record = provenance(id, commit);
  format!("{},{extra}}}", &record[..record.len() - 1])
}

/// The cause of the one parked fact the record gives on a note attached to
/// `attachment`.
fn cause_of(attachment: &str, record: &str) -> Cause {
  let facts = facts_of_notes(&[Note { attachment: attachment.into(), bytes: Some(container(record)) }], "sha1", held);
  match parked(&facts).as_slice() {
    [(Reason::Untaken(cause), ..)] => *cause,
    other => panic!("{record}: {other:?}"),
  }
}

#[test]
fn a_parked_record_names_the_first_check_it_fails_as_its_cause() {
  let missing = "0123456789abcdef0123456789abcdef01234567";
  // Check 1: the validators refuse it, here a version this build does not know.
  let unknown = provenance("prov_unknown", EXAMPLE_GIT).replace("provenance/v1", "provenance/v9");
  assert_eq!(cause_of(EXAMPLE_GIT, &unknown), Cause::Invalid);
  // Check 2: outside the canonical profile, though the validators accept it.
  for number in ["0.5", "9007199254740993", "-0"] {
    let record = provenance_with("prov_number", EXAMPLE_GIT, &format!(r#""weight":{number}"#));
    assert_eq!(cause_of(EXAMPLE_GIT, &record), Cause::NonCanonical, "{number}");
  }
  // Check 3: an object ID, or the attachment, names what the store does not hold.
  assert_eq!(cause_of(EXAMPLE_GIT, &carried_from("prov_unheld", missing)), Cause::MissingObject);
  assert_eq!(cause_of(missing, &provenance("prov_detached", missing)), Cause::MissingObject);
  // A record that fails two checks has the earlier one's cause.
  let unknown_fraction = provenance_with("prov_both", EXAMPLE_GIT, r#""weight":0.5"#).replace("provenance/v1", "provenance/v9");
  assert_eq!(cause_of(EXAMPLE_GIT, &unknown_fraction), Cause::Invalid);
  let unheld_fraction = carried_from("prov_both", missing).replace(r#""origin""#, r#""weight":0.5,"origin""#);
  assert_eq!(cause_of(EXAMPLE_GIT, &unheld_fraction), Cause::NonCanonical);
}

#[test]
fn a_record_that_repeats_an_earlier_ones_fact_also_gives_a_parked_copy() {
  let record = provenance("prov_twice", EXAMPLE_GIT);
  // The same record again, in other text: its members reordered and spaced.
  let again = r#"{ "id": "prov_twice", "schema": "causet.provenance/v1", "type": "provenance", "commit": "2425d53ec1283e808c60bcaea110ba01aca5a887", "changeId": null, "actors": [{"actor": "A U Thor <author@example.com>", "role": "authored"}], "origin": "declared", "carriedFrom": [], "createdAt": "2005-04-07T22:13:13.000Z" }"#;
  let note = container(&format!("{record},{again}"));
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(note) }], "sha1", held);
  assert_eq!(
    parked(&facts),
    vec![(Reason::Repeated, EXAMPLE_GIT.as_bytes().to_vec(), Some(b"prov_twice".to_vec()), again.as_bytes().to_vec())]
  );
  assert_eq!(facts.len(), 2);
}

#[test]
fn an_attachments_notes_are_combined_as_git_combines_them() {
  // Each row's parts, in byte order of path, `None` for one that is not
  // content, and the note Git reads.
  for (parts, whole) in [
    (vec![Some("one\n")], Some("one\n")),
    (vec![None], None),
    (vec![Some("one\n"), Some("two\n")], Some("one\n\ntwo\n")),
    (vec![Some("one"), Some("two")], Some("one\n\ntwo")),
    // One trailing newline is dropped, and no more.
    (vec![Some("one\n\n"), Some("two")], Some("one\n\n\ntwo")),
    (vec![Some("\n"), Some("two")], Some("\n\ntwo")),
    // A part is compared with the whole text so far, not with each part.
    (vec![Some("one\n"), Some("one\n")], Some("one\n")),
    (vec![Some("one\n"), Some("two\n"), Some("one\n\ntwo\n")], Some("one\n\ntwo\n")),
    (vec![Some("one\n"), Some("two\n"), Some("one\n")], Some("one\n\ntwo\n\none\n")),
    (vec![Some("one\n"), Some("")], Some("one\n")),
    (vec![Some(""), Some("one\n")], Some("one\n")),
    (vec![Some(""), Some("")], Some("")),
    (vec![Some("one\n"), None], Some("one\n")),
    (vec![None, Some("one\n")], Some("one\n")),
    (vec![None, Some("")], None),
  ] {
    let given = parts.iter().map(|part| part.map(|text| text.as_bytes().to_vec()));
    assert_eq!(causet_history::notes::combined(given), whole.map(|text| text.as_bytes().to_vec()), "{parts:?}");
  }
}

#[test]
fn a_records_object_ids_become_native_ids_and_its_names() {
  let note = container(&provenance("prov_x", EXAMPLE_GIT));
  let facts = facts_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(note) }], "sha1", held);
  let [Fact::Record { schema, actor, subject, names, record }] = facts.as_slice() else {
    panic!("one record fact");
  };
  let native = NativeId::from_hex(EXAMPLE_NATIVE).unwrap();
  assert_eq!(schema, b"causet.provenance/v1");
  assert_eq!(*actor, None);
  assert_eq!(*subject, Some(native));
  assert_eq!(*names, vec![native]);
  assert_eq!(
    String::from_utf8(record.clone()).unwrap(),
    format!(
      r#"{{"actors":[{{"actor":"A U Thor <author@example.com>","role":"authored"}}],"carriedFrom":[],"changeId":null,"commit":"{EXAMPLE_NATIVE}","createdAt":"2005-04-07T22:13:13.000Z","id":"prov_x","origin":"declared","schema":"causet.provenance/v1","type":"provenance"}}"#
    )
  );
}

#[test]
fn the_commits_taken_records_name_are_roots_but_a_resolutions_carrier_is_not() {
  let base = "1111111111111111111111111111111111111111";
  let carrier = "2222222222222222222222222222222222222222";
  let blob = "3333333333333333333333333333333333333333";
  let unheld = "4444444444444444444444444444444444444444";
  let held = |id: &str| [EXAMPLE_GIT, base, carrier, blob].contains(&id);
  let carried = format!(
    r#"{{"schema":"causet.provenance/v1","type":"provenance","id":"prov_carried","commit":"{EXAMPLE_GIT}","changeId":null,"actors":[{{"role":"authored","actor":"A U Thor <author@example.com>"}}],"origin":"carried","carriedFrom":["{base}"],"createdAt":"2005-04-07T22:13:13.000Z"}}"#
  );
  let unheld_record = provenance("prov_unheld", unheld);
  let note = container(&format!("{carried},{unheld_record}"));
  let mut roots = causet_history::notes::roots_of_notes(&[Note { attachment: EXAMPLE_GIT.into(), bytes: Some(note) }], "sha1", held);
  roots.sort();
  assert_eq!(roots, vec![base.to_string(), EXAMPLE_GIT.to_string()]);
  let sig = "ab".repeat(32);
  let stage = format!(r#"{{"path":"f","mode":"100644","blob":"{blob}"}}"#);
  let resolution = format!(
    r#"{{"schema":"causet.resolution/v1","type":"resolution","id":"res_x","path":"f","algorithm":"ordered-three-way-blobs/v1","signature":"rsig_{sig}","base":{stage},"ours":{stage},"theirs":{stage},"resultBlob":"{blob}","resolutionCommit":"{carrier}","ref":"refs/causet/resolutions/x","createdAt":"2005-04-07T22:13:13.000Z"}}"#
  );
  let notes = [Note { attachment: carrier.into(), bytes: Some(container(&resolution)) }];
  // The record is one import takes, so no root is missing for want of that.
  let facts = facts_of_notes(&notes, "sha1", |id: &str| held(id).then(|| NativeId::of(causet_store::id::Type::Content, id.as_bytes())));
  assert!(matches!(facts.as_slice(), [Fact::Record { .. }]), "{facts:?}");
  // Its blobs are roots too, which import leaves out as no commits; its
  // carrier commit is not.
  let roots = causet_history::notes::roots_of_notes(&notes, "sha1", held);
  assert!(!roots.is_empty() && roots.iter().all(|root| root == blob), "{roots:?}");
}

#[test]
fn a_notes_commits_entry_takes_its_committer_as_its_actor_and_time() {
  // facts.md §4.3: the second notes commit, committed at 1112912200 -0700.
  let payload = b"tree 0000000000000000000000000000000000000000\nauthor A U Thor <author@example.com> 1112912100 -0700\ncommitter C O Mitter <committer@example.com> 1112912200 -0700\n\nNotes added by 'git notes add'\n";
  let (actor, time) = causet_history::notes::notes_commit_action(payload);
  let actor = actor.unwrap();
  assert_eq!((actor.actor.as_str(), actor.kind, actor.on_behalf_of), ("C O Mitter <committer@example.com>", None, None));
  let time = time.unwrap();
  assert_eq!((time.seconds, time.offset), (1112912200, -420));
  // A line not in form 00 gives the actor and no time; no line gives neither.
  let (actor, time) = causet_history::notes::notes_commit_action(b"tree 0\ncommitter C O Mitter <committer@example.com> soon\n\nx\n");
  assert_eq!((actor.map(|actor| actor.actor), time), (Some("C O Mitter <committer@example.com>".to_string()), None));
  assert_eq!(causet_history::notes::notes_commit_action(b"tree 0\n\nx\n"), (None, None));
}

#[test]
fn a_records_object_ids_are_every_field_its_published_schema_marks() {
  // facts.md §3.2: the schema decides, nested arrays of objects included.
  let record = json::parse(
    r#"{"schema":"causet.reconciliation/v6","id":"reconcile_x","sourceHead":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","forkedSourceCommits":["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],"applied":[{"sourceCommit":"cccccccccccccccccccccccccccccccccccccccc","appliedCommit":"dddddddddddddddddddddddddddddddddddddddd","note":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"}],"sourceRef":"ffffffffffffffffffffffffffffffffffffffff"}"#,
  )
  .unwrap();
  let mut ids = causet_history::notes::object_ids(&record);
  ids.sort();
  let pair = |field: &str, byte: char| (field.to_string(), byte.to_string().repeat(40));
  assert_eq!(
    ids,
    vec![
      pair("applied.appliedCommit", 'd'),
      pair("applied.sourceCommit", 'c'),
      pair("forkedSourceCommits", 'b'),
      pair("sourceHead", 'a'),
    ]
  );
}
