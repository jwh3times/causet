//! `cst provenance`: the declared provenance of commits, read from their
//! notes and never derived (FR-TRUST-04), as `src/cli.js` and
//! `src/provenance.js` answer it; and `cst provenance declare`, which declares
//! it for a commit that already exists (#246).

use crate::commit::{Actor, declared_actors, normalize_actors, provenance_record};
use crate::notes::read_notes;
use crate::notes_write::{append_note, with_notes_lock};
use crate::parsed::Parsed;
use crate::record_source::{Notes, RecordSource};
use crate::records::not_callable;
use causet_engine::engine;
use causet_engine::errors::{GitError, GitResult};
use causet_engine::text::extract_trailer;
use causet_model::js::{get, join, nullish, text, to_js_string};
use causet_model::json::{Object, Value, js, lossy, string};
use causet_model::schemas::canonical_schema;

pub const PROVENANCE_SCHEMA: &str = "causet.provenance/v1";
const AGENT_ENV: &str = "CAUSET_AGENT";

/// What `cst provenance` reads of the commits it inspects, besides their
/// records: through Git in a Git-backed repository, and from native history
/// in a native one (#419).
pub trait CommitReads {
  /// The commit a revision names, as `resolveRevision` resolves it.
  fn resolve(&self, revision: &str) -> GitResult<String>;
  /// `git rev-list <revision>`: the commits it reaches, in Git's order.
  fn reachable(&self, revision: &str) -> GitResult<Vec<String>>;
  /// A commit's subject.
  fn subject(&self, commit: &str) -> GitResult<String>;
}

/// A Git-backed repository's commits, read through the engine seam.
pub struct GitCommits<'a>(pub &'a str);

impl CommitReads for GitCommits<'_> {
  fn resolve(&self, revision: &str) -> GitResult<String> {
    engine::resolve_revision(revision, self.0)
  }

  fn reachable(&self, revision: &str) -> GitResult<Vec<String>> {
    engine::reachable_commits(revision, self.0)
  }

  fn subject(&self, commit: &str) -> GitResult<String> {
    engine::commit_subject(commit, self.0)
  }
}

/// `provenanceFor(commits)`: every provenance record the source attaches to
/// each commit.
fn provenance_for(commits: &[String], source: &dyn RecordSource) -> GitResult<Vec<(String, Vec<Value>)>> {
  let mut unique: Vec<String> = Vec::new();
  for commit in commits {
    if !commit.is_empty() && !unique.contains(commit) {
      unique.push(commit.clone());
    }
  }
  if unique.is_empty() {
    return Ok(Vec::new());
  }
  let notes = read_notes(&unique, source)?;
  let mut found = Vec::new();
  for commit in unique {
    let records: Vec<Value> = notes
      .get(&commit)
      .map(|records| {
        records
          .iter()
          .filter(|record| match get(Some(record), "schema") {
            Some(Value::String(units)) => canonical_schema(&lossy(units)) == PROVENANCE_SCHEMA,
            _ => false,
          })
          .cloned()
          .collect()
      })
      .unwrap_or_default();
    if !records.is_empty() {
      found.push((commit, records));
    }
  }
  Ok(found)
}

fn or_value(value: Option<&Value>, fallback: Value) -> Value {
  if nullish(value) {
    fallback
  } else {
    value.cloned().unwrap_or(fallback)
  }
}

/// The entries `cst provenance` reports, in commit order: the source's
/// records, with each commit's subject.
fn entries(commits: &[String], source: &dyn RecordSource, reads: &dyn CommitReads) -> GitResult<Vec<Value>> {
  let found = provenance_for(commits, source)?;
  let mut entries = Vec::new();
  for commit in commits {
    let Some((_, records)) = found.iter().find(|(candidate, _)| candidate == commit) else {
      continue;
    };
    let subject = string(&reads.subject(commit)?);
    for record in records {
      let member = |name: &str| get(Some(record), name);
      let mut entry = Object::new();
      entry.set("commit", string(commit));
      entry.set("subject", subject.clone());
      if let Some(id) = member("id") {
        entry.set("id", id.clone());
      }
      entry.set("changeId", or_value(member("changeId"), Value::Null));
      entry.set(
        "actors",
        or_value(member("actors"), Value::Array(Vec::new())),
      );
      if let Some(origin) = member("origin") {
        entry.set("origin", origin.clone());
      }
      entry.set(
        "carriedFrom",
        or_value(member("carriedFrom"), Value::Array(Vec::new())),
      );
      entry.set("createdAt", or_value(member("createdAt"), Value::Null));
      entries.push(Value::Object(entry));
    }
  }
  Ok(entries)
}

fn pad_end(text: &[u16], width: usize) -> String {
  let mut padded = String::from_utf16_lossy(text);
  padded.push_str(&" ".repeat(width.saturating_sub(text.len())));
  padded
}

/// An actor's stated kind, and whom an agent acts for, after its name:
/// ` (human)`, ` (agent)` or ` (agent for <actor>)`. Nothing when the kind
/// is unstated, so an actor without one reads as it always has.
fn kind_suffix(actor: &Value) -> String {
  let kind = match get(Some(actor), "kind") {
    Some(Value::String(units)) if !units.is_empty() => lossy(units),
    _ => return String::new(),
  };
  match get(Some(actor), "for") {
    Some(Value::String(units)) if !units.is_empty() => format!(" ({kind} for {})", lossy(units)),
    _ => format!(" ({kind})"),
  }
}

/// `formatProvenance(entries)`.
fn format_provenance(entries: &[Value]) -> GitResult<String> {
  if entries.is_empty() {
    return Ok(format!(
      "No provenance has been declared for the commits inspected.\n\nProvenance is declared, never inferred: causet records only what an actor stated with --authored-by, --generated-by, --reviewed-by, or the {AGENT_ENV} environment variable."
    ));
  }
  let mut lines = vec!["Declared provenance (unverified claims, not detection)".to_string()];
  for entry in entries {
    let member = |name: &str| get(Some(entry), name);
    let origin = if matches!(member("origin"), Some(Value::String(units)) if lossy(units) == "carried")
    {
      let sources = match member("carriedFrom") {
        Some(Value::Array(items)) => items
          .iter()
          .map(|source| match source {
            Value::String(units) => Ok(Value::String(units[..units.len().min(12)].to_vec())),
            Value::Array(items) => Ok(Value::Array(items[..items.len().min(12)].to_vec())),
            other => Err(not_callable("c", "slice", Some(other))),
          })
          .collect::<GitResult<Vec<_>>>()?,
        other => return Err(not_callable("entry.carriedFrom", "map", other)),
      };
      format!(
        "carried from {}",
        String::from_utf16_lossy(&join(&sources, &js(", ")))
      )
    } else {
      "declared".to_string()
    };
    let commit = text(member("commit"));
    lines.push(format!(
      "{}  {}",
      String::from_utf16_lossy(&commit.encode_utf16().take(12).collect::<Vec<_>>()),
      text(member("subject"))
    ));
    lines.push(format!("  {}  {origin}", text(member("id"))));
    let actors: Vec<Value> = match member("actors") {
      Some(Value::Array(items)) => items.clone(),
      Some(Value::String(units)) => String::from_utf16_lossy(units)
        .chars()
        .map(|c| string(&c.to_string()))
        .collect(),
      _ => return Err(GitError::uncoded("entry.actors is not iterable")),
    };
    for actor in &actors {
      let role = match actor {
        Value::Null => {
          return Err(GitError::uncoded(
            "Cannot read properties of null (reading 'role')",
          ));
        }
        other => get(Some(other), "role"),
      };
      let role = match role {
        Some(Value::String(units)) => pad_end(units, 9),
        other => return Err(not_callable("actor.role", "padEnd", other)),
      };
      lines.push(format!(
        "    {role} {}{}",
        String::from_utf16_lossy(&to_js_string(get(Some(actor), "actor"))),
        kind_suffix(actor)
      ));
    }
  }
  Ok(lines.join("\n"))
}

/// `cst provenance [revision] [--all] [--json]`, over the records `source`
/// holds and the commits `reads` reads.
pub fn provenance(parsed: &Parsed, source: &dyn RecordSource, reads: &dyn CommitReads) -> GitResult<Value> {
  // `positionals[0] ?? "HEAD"`: an empty argument stays empty.
  let revision = parsed
    .positionals
    .first()
    .cloned()
    .unwrap_or_else(|| "HEAD".into());
  let commits = if parsed.truthy("all") {
    // A revision that names no commit, an unborn HEAD's included, is refused
    // as it is without `--all`, not as the walk's failure: the Git-backed
    // walk is `git rev-list`, whose failure says nothing a native
    // repository could say alike.
    match reads.reachable(&revision) {
      Ok(commits) => commits,
      Err(error) => {
        reads.resolve(&revision)?;
        return Err(error);
      }
    }
  } else {
    vec![reads.resolve(&revision)?]
  };
  let entries = entries(&commits, source, reads)?;
  if parsed.truthy("json") {
    let mut report = Object::new();
    report.set("revision", string(&revision));
    report.set("inspected", Value::Number(commits.len() as f64));
    report.set("entries", Value::Array(entries));
    return Ok(Value::Object(report));
  }
  Ok(string(&format_provenance(&entries)?))
}

/// `cst provenance declare <commit> [--authored-by|--generated-by|--reviewed-by <actor>]... [--kind human|agent] [--for <actor>]`:
/// the repair of docs/identity/README.md §7 for an attributed `cst commit`
/// whose note was not published, and a declaration for any other commit. The
/// record is the one `cst commit` writes: `origin: "declared"`, the change the
/// commit's `Change-Id` trailer names (null without one, as the family
/// defines it), and the actors given, `CAUSET_AGENT` included. The check for
/// existing provenance and the write share the notes lock, so a retry or a
/// concurrent declaration cannot add a second claim.
pub fn declare(parsed: &Parsed, cwd: &str) -> GitResult<Value> {
  let revision = parsed.positionals.get(1).cloned().unwrap_or_default();
  let actors = declaration_actors(parsed)?;
  let commit = engine::resolve_revision(&revision, cwd)?;
  let change_id = extract_trailer(&engine::commit_message(&commit, cwd)?, "Change-Id");
  let record = with_notes_lock(cwd, || {
    refuse_existing(&commit, &Notes::at(cwd))?;
    let record = provenance_record(&commit, change_id.as_deref(), &actors, "declared", &[])?;
    append_note(&commit, &record, cwd, &[])?;
    Ok(record)
  })?;
  let mut result = Object::new();
  result.set("commit", string(&commit));
  result.set("changeId", change_id.as_deref().map_or(Value::Null, string));
  result.set("provenance", record);
  Ok(Value::Object(result))
}

/// The provenance `commit` already has in `source`, each record as the
/// source holds it; empty when it has none.
pub(crate) fn records_of(commit: &str, source: &dyn RecordSource) -> GitResult<Vec<Value>> {
  Ok(provenance_for(&[commit.to_string()], source)?.into_iter().next().map(|(_, records)| records).unwrap_or_default())
}

/// Whether a provenance record names `reviewer` in the role `reviewed`,
/// whether a review or a declaration wrote it: either says the reviewer
/// reviewed the commit.
pub(crate) fn names_reviewer(record: &Value, reviewer: &str) -> bool {
  let Some(Value::Array(actors)) = get(Some(record), "actors") else {
    return false;
  };
  actors.iter().any(|entry| {
    let member = |name: &str| match get(Some(entry), name) {
      Some(Value::String(units)) => Some(lossy(units)),
      _ => None,
    };
    member("role").as_deref() == Some("reviewed") && member("actor").as_deref() == Some(reviewer)
  })
}

/// Refuses a declaration for a commit that has provenance already, as
/// `cst provenance declare` refuses one in either kind of repository.
pub(crate) fn refuse_existing(commit: &str, source: &dyn RecordSource) -> GitResult<()> {
  let count = records_of(commit, source)?.len();
  if count == 0 {
    return Ok(());
  }
  Err(
    GitError::new(
      "already-exists",
      format!(
        "Commit '{commit}' already has {count} provenance record{}.",
        if count == 1 { "" } else { "s" }
      ),
    )
    .details(format!(
      "Inspect it with 'cst provenance {commit}'. A declaration is never added beside an existing one: if that record disagrees with the original declaration, keep both as evidence for human review."
    )),
  )
}

/// The actors `cst provenance declare` records: those `--authored-by`,
/// `--generated-by` and `--reviewed-by` name and `CAUSET_AGENT`, with
/// `--kind` and `--for` describing the one actor when exactly one is.
pub(crate) fn declaration_actors(parsed: &Parsed) -> GitResult<Vec<crate::commit::Actor>> {
  let mut actors = declared_actors(parsed)?;
  if actors.is_empty() {
    return Err(
      GitError::new("usage-missing-argument", "Declare at least one actor for the commit.")
        .details(format!(
          "Name each with --authored-by, --generated-by or --reviewed-by, or set {AGENT_ENV}; provenance is declared, never inferred."
        )),
    );
  }
  // `front::declared_kind_check` has judged the values; a kind describes one
  // actor, so with several it could not say whose it is.
  if let Some(kind) = parsed.value("kind") {
    if actors.len() != 1 {
      let names: Vec<String> = actors.iter().map(|actor| format!("{} {}", actor.role, actor.actor)).collect();
      let agent_set = causet_engine::environment::value("AGENT").is_some_and(|agent| !causet_engine::text::trim(&agent).is_empty());
      let agent = if agent_set {
        format!(", with {AGENT_ENV} unset or naming that actor")
      } else {
        String::new()
      };
      return Err(
        GitError::new(
          "usage-conflicting-options",
          format!("--kind describes exactly one actor, and this declaration names {}.", actors.len()),
        )
        .details(format!(
          "It names {}. Declare one actor with --kind and --for{agent}, or declare without them.",
          names.join(", ")
        )),
      );
    }
    actors[0].kind = Some(kind.to_string());
    actors[0].on_behalf_of = parsed.value("for").map(str::to_string);
  }
  Ok(actors)
}

/// `for (const actor of record.actors ?? [])`: an array's items, nothing for a
/// missing or empty value, and a failure wherever JavaScript would throw. A
/// string's characters have no `role`, so `normalizeActors` refuses them.
fn carried_actor_entries(actors: Option<&Value>) -> GitResult<&[Value]> {
  match actors {
    None | Some(Value::Null) => Ok(&[]),
    Some(Value::Array(items)) => Ok(items),
    Some(Value::String(units)) if units.is_empty() => Ok(&[]),
    Some(_) => Err(GitError::uncoded("record.actors is not a list of actors")),
  }
}

/// `String(entry?.[name] ?? "")`.
fn member_text(entry: &Value, name: &str) -> String {
  let value = get(Some(entry), name);
  if nullish(value) { String::new() } else { text(value) }
}

/// An optional member of a source's actor: absent or null is unstated, and any
/// other value is carried as its text for `normalize_actors` to judge.
fn stated(entry: &Value, name: &str) -> Option<String> {
  let value = get(Some(entry), name);
  (!nullish(value)).then(|| text(value))
}

/// `carryProvenance(fromCommits, toCommit, changeId, cwd)`: the union of the
/// sources' declared actors, attached to `to_commit` as a `carried` record
/// naming its immediate sources, or `None` when no source declared anything.
///
/// `known` is a read of many commits' provenance a publication loop already
/// made, so the notes ref is listed once for the loop rather than once per
/// application (ADR-0013).
fn carry_provenance(
  from_commits: &[String],
  to_commit: &str,
  change_id: Option<&str>,
  cwd: &str,
  known: Option<&[(String, Vec<Value>)]>,
) -> GitResult<Option<Value>> {
  let mut sources: Vec<String> = from_commits.iter().filter(|commit| !commit.is_empty()).cloned().collect();
  sources.sort();
  sources.dedup();
  let read;
  let existing = match known {
    Some(known) => known,
    None => {
      read = provenance_for(&sources, &Notes::at(cwd))?;
      &read
    }
  };
  if existing.is_empty() {
    return Ok(None);
  }
  let mut actors = Vec::new();
  let mut carried_from = Vec::new();
  for commit in &sources {
    let Some((_, records)) = existing.iter().find(|(candidate, _)| candidate == commit) else {
      continue;
    };
    carried_from.push(commit.clone());
    for record in records {
      for entry in carried_actor_entries(get(Some(record), "actors"))? {
        actors.push(Actor {
          role: member_text(entry, "role"),
          actor: member_text(entry, "actor"),
          kind: stated(entry, "kind"),
          on_behalf_of: stated(entry, "for"),
        });
      }
    }
  }
  let normalized = normalize_actors(&actors)?;
  if normalized.is_empty() {
    return Ok(None);
  }
  let record = provenance_record(to_commit, change_id, &normalized, "carried", &carried_from)?;
  append_note(to_commit, &record, cwd, &[])?;
  Ok(Some(record))
}

/// `carryProvenanceSafely(fromCommits, toCommit, changeId, cwd)`: a failure
/// never loses the rewrite that already happened, so it is dropped here as
/// every caller in `src/` drops the returned error.
pub fn carry_provenance_safely(from_commits: &[String], to_commit: &str, change_id: Option<&str>, cwd: &str) {
  let _ = carry_provenance(from_commits, to_commit, change_id, cwd, None);
}

/// `carryProvenanceForApplications(applications, cwd)`: provenance carried for
/// a whole publication loop from one read of the notes ref. Each application
/// names its origin, its result and the change the result bears.
pub fn carry_provenance_for_applications(applications: &[(String, String, Option<String>)], cwd: &str) -> GitResult<()> {
  if applications.is_empty() {
    return Ok(());
  }
  let origins: Vec<String> = applications
    .iter()
    .map(|(origin, ..)| origin.clone())
    .filter(|origin| !origin.is_empty())
    .collect();
  let known = provenance_for(&origins, &Notes::at(cwd))?;
  if known.is_empty() {
    return Ok(());
  }
  for (origin, applied, change_id) in applications {
    let _ = carry_provenance(std::slice::from_ref(origin), applied, change_id.as_deref(), cwd, Some(&known));
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::record_source::fake::{Containers, container};
  use causet_model::json::stringify;

  #[test]
  fn entries_read_the_subject_once_per_commit_with_provenance() {
    #[derive(Default)]
    struct Reads(std::cell::RefCell<Vec<String>>);

    impl CommitReads for Reads {
      fn resolve(&self, _: &str) -> GitResult<String> {
        unreachable!()
      }

      fn reachable(&self, _: &str) -> GitResult<Vec<String>> {
        unreachable!()
      }

      fn subject(&self, commit: &str) -> GitResult<String> {
        self.0.borrow_mut().push(commit.to_owned());
        Ok(format!("subject of {commit}"))
      }
    }

    let note = r#"{"schema":"causet.note/v1","records":[{"schema":"causet.provenance/v1","id":"a"},{"schema":"causet.provenance/v1","id":"b"}]}"#;
    let source = Containers(vec![container("c1", note), container("c3", note)]);
    let reads = Reads::default();
    let rows = entries(&["c1", "c2", "c3"].map(String::from), &source, &reads).unwrap();
    let subjects: Vec<_> = rows.iter().map(|row| text(get(Some(row), "subject"))).collect();
    assert_eq!(subjects, ["subject of c1", "subject of c1", "subject of c3", "subject of c3"]);
    assert_eq!(reads.0.into_inner(), ["c1", "c3"]);
  }

  #[test]
  fn a_commits_provenance_is_the_provenance_records_the_source_attaches_to_it() {
    let source = Containers(vec![
      container(
        "c1",
        r#"{"schema":"causet.note/v1","records":[{"schema":"causet.provenance/v1","id":"prov_1"},{"schema":"causet.landing/v1","id":"land_1"}]}"#,
      ),
      container("c2", r#"{"schema":"causet.note/v1","records":[{"schema":"causet.landing/v1","id":"land_2"}]}"#),
    ]);
    let asked = ["c2", "c1", "c1", "", "c3"].map(String::from);
    let found: Vec<(String, Vec<String>)> = provenance_for(&asked, &source)
      .unwrap()
      .into_iter()
      .map(|(commit, records)| (commit, records.iter().map(stringify).collect()))
      .collect();
    assert_eq!(
      found,
      [("c1".to_string(), vec![r#"{"schema":"causet.provenance/v1","id":"prov_1"}"#.to_string()])]
    );
  }
}
