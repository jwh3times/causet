//! `cst fetch`, `cst pull`, `cst push` and `cst clone` (ADR-0040): Git's
//! commands, which also carry the shared-portable records between this clone
//! and an ordinary Git remote.
//!
//! The carried refs are named exactly: `refs/notes/causet`,
//! `refs/causet/retention` and `refs/causet/resolutions/*`. Checkpoints,
//! quarantine and every other `refs/causet/*` family stay in the clone.
//!
//! Fetching never trusts the remote. Its carried refs are fetched into a
//! staging namespace, `refs/causet-remote/<remote>/`, that nothing pushes;
//! exported as an envelope from a disposable repository that borrows this
//! clone's objects; and imported in ADR-0030 park mode, so every check an
//! envelope import makes applies unchanged. The remote's own notes and
//! retention commits then become parents of this clone's, so the next push
//! is a fast-forward. The notes only do so when this clone's hold everything
//! of theirs (`remote_notes`): a note or record the import left out is
//! reported, and looked at again by the next fetch (#578).
//!
//! Pushing never forces a carried ref. The records go first, in one atomic
//! push, and only then does `git push` run with the caller's arguments, so a
//! branch never reaches a remote before the records about it. A remote whose
//! carried refs moved since the last fetch is fetched and merged, then the
//! push is retried a bounded number of times. Nothing is sent that would
//! remove a note or record of the remote's that this clone lacks.

use crate::export::{export_metadata, temporary_directory};
use crate::import::import_metadata;
use crate::notes_write::{commit_with_parents, with_notes_lock};
use crate::remote_notes::{self, LeftOut, explain, left_out};
use causet_engine::errors::{GitError, GitResult};
use causet_engine::locations::{names, ref_family};
use causet_engine::process::{RunOptions, run_git};
use causet_engine::{engine, text};
use causet_model::js::get;
use causet_model::json::{Object, Value, string};

/// The staging namespace for a remote's carried refs.
const STAGING_ROOT: &str = "refs/causet-remote";

/// How many times a records push is attempted when the remote's carried refs
/// keep moving underneath it.
const PUSH_ATTEMPTS: usize = 3;

/// Options of Git's commands that take their value as the next argument, so
/// that value is never mistaken for the remote or the directory.
const FETCH_VALUE_OPTIONS: &[&str] = &[
  "--depth", "--deepen", "--shallow-since", "--shallow-exclude", "--upload-pack", "-o",
  "--server-option", "--negotiation-tip", "-j", "--jobs", "--refmap", "--filter",
  "--recurse-submodules-default", "--submodule-prefix",
];
const PULL_VALUE_OPTIONS: &[&str] = &["-s", "--strategy", "-X", "--strategy-option"];
const PUSH_VALUE_OPTIONS: &[&str] = &["--repo", "--receive-pack", "--exec", "-o", "--push-option", "--recurse-submodules"];
const CLONE_VALUE_OPTIONS: &[&str] = &[
  "-o", "--origin", "-b", "--branch", "-u", "--upload-pack", "--reference", "--reference-if-able",
  "--separate-git-dir", "--depth", "--shallow-since", "--shallow-exclude", "-c", "--config",
  "--server-option", "-j", "--jobs", "--template", "--filter", "--bundle-uri", "--revision",
];

fn owned(args: &[&str]) -> Vec<String> {
  args.iter().map(|item| item.to_string()).collect()
}

fn quiet(args: &[&str], cwd: &str) -> GitResult<String> {
  Ok(run_git(&owned(args), &RunOptions::new(cwd))?.stdout)
}

fn config_values(key: &str, cwd: &str) -> GitResult<Vec<String>> {
  let read = run_git(&owned(&["config", "--get-all", key]), &RunOptions::new(cwd).allow_failure())?;
  Ok(text::split_lines(&read.stdout).into_iter().filter(|line| !line.is_empty()).map(str::to_string).collect())
}

fn configured_remotes(cwd: &str) -> GitResult<Vec<String>> {
  let read = run_git(&owned(&["remote"]), &RunOptions::new(cwd).allow_failure())?;
  Ok(text::split_lines(&read.stdout).into_iter().filter(|line| !line.is_empty()).map(str::to_string).collect())
}

fn has(args: &[String], names: &[&str]) -> bool {
  args.iter().any(|item| names.contains(&item.as_str()))
}

/// The arguments that are not options or option values, in order.
fn positionals(args: &[String], value_options: &[&[&str]]) -> Vec<String> {
  let mut found = Vec::new();
  let mut index = 0;
  let mut options_ended = false;
  while index < args.len() {
    let item = &args[index];
    index += 1;
    if options_ended || !item.starts_with('-') || item == "-" {
      found.push(item.clone());
    } else if item == "--" {
      options_ended = true;
    } else if value_options.iter().any(|list| list.contains(&item.as_str())) {
      index += 1;
    }
  }
  found
}

/// The options of a sync command's Git command that take a value.
fn value_options(command: &str) -> &'static [&'static [&'static str]] {
  match command {
    "fetch" => &[FETCH_VALUE_OPTIONS],
    "pull" => &[FETCH_VALUE_OPTIONS, PULL_VALUE_OPTIONS],
    "push" => &[PUSH_VALUE_OPTIONS],
    "clone" => &[CLONE_VALUE_OPTIONS],
    _ => &[],
  }
}

/// Whether these arguments ask Git for the command's help or usage, as
/// Git's option parser reads them (#499): `--help`, `--help-all`, `-h`, or a
/// cluster of short options that reaches `h` (`-qh`). An option's value is
/// not a request (`push -o -h` and `push -oh` pass `-h` and `h` as push
/// options), and neither is anything after `--`, which is a path or a
/// refspec.
pub fn asks_for_help<S: AsRef<str>>(command: &str, args: &[S]) -> bool {
  let lists = value_options(command);
  let takes_value = |option: &str| lists.iter().any(|list| list.contains(&option));
  let mut index = 0;
  while index < args.len() {
    let item = args[index].as_ref();
    index += 1;
    if item == "--" {
      return false;
    }
    if matches!(item, "--help" | "--help-all" | "-h") {
      return true;
    }
    if takes_value(item) {
      index += 1;
    } else if item.len() > 2 && item.starts_with('-') && !item.starts_with("--") {
      // A cluster: each letter is a flag until one takes a value, which is
      // the rest of the cluster or, at its end, the next argument.
      let letters: Vec<char> = item[1..].chars().collect();
      for (position, letter) in letters.iter().enumerate() {
        if *letter == 'h' {
          return true;
        }
        if takes_value(&format!("-{letter}")) {
          if position + 1 == letters.len() {
            index += 1;
          }
          break;
        }
      }
    }
  }
  false
}

fn current_branch(cwd: &str) -> GitResult<Option<String>> {
  engine::symbolic_ref("HEAD", cwd, true)
}

/// The remote a fetch or pull with these arguments reads from: the named one
/// (each member of a remote group, or every remote with `--all`), else the
/// current branch's remote, else `origin`.
fn fetch_remotes(args: &[String], extra: &[&str], cwd: &str) -> GitResult<Vec<String>> {
  let remotes = configured_remotes(cwd)?;
  if has(args, &["--all"]) {
    return Ok(remotes);
  }
  let named = positionals(args, &[FETCH_VALUE_OPTIONS, extra]);
  let chosen: Vec<String> = if has(args, &["--multiple"]) {
    named
  } else if let Some(first) = named.into_iter().next() {
    vec![first]
  } else {
    let branch_remote = match current_branch(cwd)? {
      Some(branch) => config_values(&format!("branch.{branch}.remote"), cwd)?.pop(),
      None => None,
    };
    vec![branch_remote.unwrap_or_else(|| "origin".to_string())]
  };
  let mut expanded = Vec::new();
  for name in chosen {
    let group = if remotes.contains(&name) { Vec::new() } else { config_values(&format!("remotes.{name}"), cwd)? };
    if group.is_empty() {
      expanded.push(name);
    } else {
      for member in group {
        expanded.extend(text::split_space_runs(&member).into_iter().map(str::to_string));
      }
    }
  }
  Ok(expanded)
}

/// The remote a push with these arguments writes to, as `git push` chooses it.
fn push_remote(args: &[String], cwd: &str) -> GitResult<String> {
  if let Some(first) = positionals(args, &[PUSH_VALUE_OPTIONS]).into_iter().next() {
    return Ok(first);
  }
  if let Some(index) = args.iter().position(|item| item == "--repo") {
    if let Some(value) = args.get(index + 1) {
      return Ok(value.clone());
    }
  }
  if let Some(value) = args.iter().find_map(|item| item.strip_prefix("--repo=")) {
    return Ok(value.to_string());
  }
  let branch = current_branch(cwd)?;
  if let Some(branch) = &branch {
    if let Some(value) = config_values(&format!("branch.{branch}.pushRemote"), cwd)?.pop() {
      return Ok(value);
    }
  }
  if let Some(value) = config_values("remote.pushDefault", cwd)?.pop() {
    return Ok(value);
  }
  if let Some(branch) = &branch {
    if let Some(value) = config_values(&format!("branch.{branch}.remote"), cwd)?.pop() {
      return Ok(value);
    }
  }
  Ok("origin".to_string())
}

/// The staging prefix for a remote: its name when that makes a valid ref
/// component, otherwise a digest of the URL or path it was given as.
fn staging_prefix(remote: &str, cwd: &str) -> GitResult<String> {
  let named = configured_remotes(cwd)?.iter().any(|name| name == remote);
  if named {
    let candidate = format!("{STAGING_ROOT}/{remote}");
    let check = run_git(
      &owned(&["check-ref-format", &format!("{candidate}/notes")]),
      &RunOptions::new(cwd).allow_failure(),
    )?;
    if check.ok {
      return Ok(candidate);
    }
  }
  let digest = causet_model::sha256::hex(remote.as_bytes());
  Ok(format!("{STAGING_ROOT}/url-{}", &digest[..16]))
}

struct Carried {
  notes: Option<String>,
  retention: Option<String>,
  resolutions: Vec<(String, String)>,
}

/// The carried refs of a list of refs, with names relative to `prefix` (the
/// repository's own names, or a staging prefix).
fn carried_in(entries: &[(String, String)], notes_name: &str, retention_name: &str, resolutions_prefix: &str) -> Carried {
  let find = |name: &str| entries.iter().find(|(entry, _)| entry == name).map(|(_, oid)| oid.clone());
  Carried {
    notes: find(notes_name),
    retention: find(retention_name),
    resolutions: entries
      .iter()
      .filter_map(|(name, oid)| name.strip_prefix(resolutions_prefix).map(|rest| (rest.to_string(), oid.clone())))
      .collect(),
  }
}

struct Names {
  notes: String,
  retention: String,
  resolutions: String,
}

fn local_names(cwd: &str) -> GitResult<Names> {
  Ok(Names {
    notes: names(cwd)?.notes_ref.to_string(),
    retention: ref_family("retention", cwd)?,
    resolutions: format!("{}/", ref_family("resolutions", cwd)?),
  })
}

fn local_carried(names: &Names, cwd: &str) -> GitResult<Carried> {
  let resolutions = engine::list_refs(&names.resolutions, cwd)?
    .into_iter()
    .map(|entry| (entry.name, entry.oid))
    .collect::<Vec<_>>();
  let mut entries = resolutions;
  for name in [&names.notes, &names.retention] {
    if let Some(oid) = engine::ref_target(name, cwd)? {
      entries.push((name.clone(), oid));
    }
  }
  Ok(carried_in(&entries, &names.notes, &names.retention, &names.resolutions))
}

/// A repository records are read from: the remote as the caller names it, and
/// the address Git is given to read it by. The two differ only for a push to a
/// remote whose push URL is not its fetch URL. That address can hold
/// credentials, so messages and reports have only the name.
struct Place {
  name: String,
  address: String,
  /// Which push URL of the remote it is, where there are several.
  number: Option<usize>,
}

impl Place {
  fn named(remote: &str) -> Place {
    Place { name: remote.to_string(), address: remote.to_string(), number: None }
  }

  fn is_push_url(&self) -> bool {
    self.name != self.address
  }

  /// The place in a message.
  fn shown(&self) -> String {
    match self.number {
      _ if !self.is_push_url() => format!("'{}'", self.name),
      Some(number) => format!("push URL {number} of '{}'", self.name),
      None => format!("the push URL of '{}'", self.name),
    }
  }

  /// The command that fetches records from it.
  fn fetch_command(&self) -> String {
    if self.is_push_url() { "cst fetch <push URL>".to_string() } else { format!("cst fetch {}", self.name) }
  }
}

/// Where a push to `remote` goes: the remote itself, or each push URL that is
/// not what a fetch of it reads (`remote.<name>.pushurl`, a second `url`,
/// `url.<base>.pushInsteadOf`). What a push would replace is there, and not
/// where the remote is fetched from.
fn push_places(remote: &str, cwd: &str) -> GitResult<Vec<Place>> {
  // A remote given as a URL or a path is in no list, so it is listed under a
  // name of its own for this one command.
  let given = "causet-push-target";
  let listed = run_git(
    &owned(&["-c", &format!("remote.{given}.url={remote}"), "remote", "-v"]),
    &RunOptions::new(cwd).allow_failure(),
  )?;
  let named = text::split_lines(&listed.stdout).iter().any(|line| line.strip_prefix(remote).is_some_and(|rest| rest.starts_with('\t')));
  let listing = if named { remote } else { given };
  let mut read = None;
  let mut written: Vec<&str> = Vec::new();
  for line in text::split_lines(&listed.stdout) {
    let Some(url) = line.strip_prefix(listing).and_then(|rest| rest.strip_prefix('\t')) else {
      continue;
    };
    if let Some(url) = url.strip_suffix(" (push)") {
      if !written.contains(&url) {
        written.push(url);
      }
    } else if let Some(end) = url.rfind(" (fetch)") {
      read = Some(&url[..end]);
    }
  }
  if written.is_empty() {
    return Ok(vec![Place::named(remote)]);
  }
  let several = written.len() > 1;
  let mut places = Vec::new();
  for (index, url) in written.into_iter().enumerate() {
    if Some(url) == read {
      places.push(Place::named(remote));
      continue;
    }
    let place = Place { name: remote.to_string(), address: url.to_string(), number: several.then_some(index + 1) };
    // Git rewrites every URL it is given to read by `url.<base>.insteadOf`,
    // this one too, though a push has already settled on it.
    if quiet(&["ls-remote", "--get-url", "--", url], cwd)?.trim_end_matches(['\r', '\n']) != url {
      return Err(GitError::new(
        "not-found",
        format!(
          "Could not read {}: a 'url.<base>.insteadOf' setting sends a fetch of it to another repository, so what a push of the records would remove there is not known. Push without the records with --no-records, or change that setting.",
          place.shown()
        ),
      ));
    }
    places.push(place);
  }
  Ok(places)
}

fn remote_carried(place: &Place, names: &Names, cwd: &str) -> GitResult<Carried> {
  let Some(entries) = engine::remote_refs(&place.address, cwd)? else {
    let whose = if place.is_push_url() { place.shown() } else { format!("remote '{}'", place.name) };
    return Err(GitError::new("not-found", format!("Could not read the refs of {whose} to carry its records.")));
  };
  let entries: Vec<(String, String)> = entries.into_iter().map(|entry| (entry.name, entry.oid)).collect();
  Ok(carried_in(&entries, &names.notes, &names.retention, &names.resolutions))
}

fn contains(ancestor: &str, descendant: Option<&str>, cwd: &str) -> GitResult<bool> {
  let Some(descendant) = descendant else {
    return Ok(false);
  };
  if ancestor == descendant {
    return Ok(true);
  }
  if !engine::revision_resolves(&format!("{ancestor}^{{commit}}"), cwd)? {
    return Ok(false);
  }
  engine::is_ancestor(ancestor, descendant, cwd)
}

fn oid_or_null(value: &Option<String>) -> Value {
  value.as_deref().map(string).unwrap_or(Value::Null)
}

/// A fetch of a remote's records: its report, and what a push after it goes
/// by.
struct Fetched {
  report: Value,
  /// What the remote's notes hold that this clone's still do not, but for
  /// the records parked for a decision.
  left_out: Vec<LeftOut>,
  /// How many records were parked, or would be.
  parked: usize,
}

/// Fetch a remote's carried refs into its staging namespace, then bring the
/// records in through an envelope import in park mode. `dry_run` previews the
/// import and changes nothing but the staging refs.
fn fetch_records(place: &Place, dry_run: bool, cwd: &str) -> GitResult<Fetched> {
  let context = engine::repo_context(cwd)?;
  let root = context.root.clone();
  let names = local_names(&root)?;
  let prefix = staging_prefix(&place.address, &root)?;
  // Every command that reaches the remote runs where the caller's Git
  // command ran, so a remote named by a relative path means what it means to
  // Git (which resolves it from the top of the worktree).
  let offered = remote_carried(place, &names, cwd)?;
  let mut refspecs = Vec::new();
  if offered.notes.is_some() {
    refspecs.push(format!("+{}:{prefix}/notes", names.notes));
  }
  if offered.retention.is_some() {
    refspecs.push(format!("+{}:{prefix}/retention", names.retention));
  }
  if !offered.resolutions.is_empty() {
    refspecs.push(format!("+{}*:{prefix}/resolutions/*", names.resolutions));
  }
  // What a previous fetch staged and the remote no longer offers goes.
  for stale in engine::list_refs(&format!("{prefix}/"), &root)? {
    let suffix = &stale.name[prefix.len() + 1..];
    let kept = match suffix {
      "notes" => offered.notes.is_some(),
      "retention" => offered.retention.is_some(),
      other => other
        .strip_prefix("resolutions/")
        .is_some_and(|name| offered.resolutions.iter().any(|(offered, _)| offered == name)),
    };
    if !kept {
      quiet(&["update-ref", "-d", &stale.name, &stale.oid], &root)?;
    }
  }
  if !refspecs.is_empty() {
    // A partial clone would leave the notes' texts behind, and the repository
    // the records are exported from cannot ask the remote for them.
    let mut args = vec![
      "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-filter", &place.address,
    ];
    args.extend(refspecs.iter().map(String::as_str));
    quiet(&args, cwd).map_err(|error| {
      if place.is_push_url() {
        GitError::new("not-found", format!("Could not fetch the records at {}.", place.shown()))
      } else {
        error
      }
    })?;
  }
  let staged_entries: Vec<(String, String)> = engine::list_refs(&format!("{prefix}/"), &root)?
    .into_iter()
    .map(|entry| (entry.name, entry.oid))
    .collect();
  let staged = carried_in(
    &staged_entries,
    &format!("{prefix}/notes"),
    &format!("{prefix}/retention"),
    &format!("{prefix}/resolutions/"),
  );
  let local = local_carried(&names, &root)?;

  let mut report = Object::new();
  report.set("remote", string(&place.name));
  report.set("direction", string("fetch"));
  let mut staged_value = Object::new();
  staged_value.set("notes", oid_or_null(&staged.notes));
  staged_value.set("retention", oid_or_null(&staged.retention));
  staged_value.set("resolutions", Value::Number(staged.resolutions.len() as f64));
  report.set("staged", Value::Object(staged_value));

  let resolutions_known = staged
    .resolutions
    .iter()
    .all(|(name, oid)| local.resolutions.iter().any(|(local_name, local_oid)| local_name == name && local_oid == oid));
  // The ancestry alone does not say so: a fetch by an earlier build marked
  // the remote's notes as merged whatever it had left out.
  let notes_known = match &staged.notes {
    None => true,
    Some(oid) => {
      contains(oid, local.notes.as_deref(), &root)? && left_out(oid, local.notes.as_deref(), &root)?.is_empty()
    }
  };
  let retention_known = match &staged.retention {
    None => true,
    Some(oid) => contains(oid, local.retention.as_deref(), &root)?,
  };
  if notes_known && retention_known && resolutions_known {
    report.set("upToDate", Value::Bool(true));
    report.set("excluded", Value::Number(0.0));
    report.set("leftOut", Value::Array(Vec::new()));
    report.set("import", Value::Null);
    report.set("merged", merged_value("unchanged", "unchanged"));
    return Ok(Fetched { report: Value::Object(report), left_out: Vec::new(), parked: 0 });
  }

  let workspace = temporary_directory("causet-remote-records-")?;
  let outcome = (|| -> GitResult<Value> {
    let inspection = text::join(&workspace, "repository");
    let envelope = text::join(&workspace, "envelope");
    quiet(&["init", "-q", &format!("--object-format={}", context.object_format), &inspection], &root)?;
    let common = if std::path::Path::new(&context.common_dir).is_absolute() {
      context.common_dir.clone()
    } else {
      text::join(&root, &context.common_dir)
    };
    let alternates = text::join(&inspection, ".git/objects/info/alternates");
    std::fs::write(&alternates, format!("{}\n", text::join(&common, "objects")))
      .map_err(|error| crate::envelope::io_failure(&error, "open", &alternates))?;
    let mut commands = Vec::new();
    if let Some(oid) = &staged.notes {
      commands.push(format!("create {} {oid}", names.notes));
    }
    if let Some(oid) = &staged.retention {
      commands.push(format!("create {} {oid}", names.retention));
    }
    for (name, oid) in &staged.resolutions {
      commands.push(format!("create {}{name} {oid}", names.resolutions));
    }
    // The lineage the remote states is the one its branches carry, as this
    // clone last fetched them; a remote known only by URL is taken to share
    // this clone's.
    let tracking = engine::list_refs(&format!("refs/remotes/{}/", place.name), &root)?;
    if tracking.is_empty() {
      if let Ok(head) = engine::resolve_revision("HEAD^{commit}", &root) {
        commands.push(format!("create refs/heads/lineage {head}"));
      }
    }
    for entry in tracking {
      if engine::revision_resolves(&format!("{}^{{commit}}", entry.oid), &root)? {
        commands.push(format!("create {} {}", entry.name, entry.oid));
      }
    }
    let mut options = RunOptions::new(&inspection);
    options.input = Some(format!("{}\n", commands.join("\n")).into_bytes());
    run_git(&owned(&["update-ref", "--stdin"]), &options)?;
    export_metadata(&envelope, &inspection)?;
    import_metadata(&envelope, dry_run, !dry_run, true, &root)
  })();
  let _ = std::fs::remove_dir_all(&workspace);
  let imported = outcome?;
  let lacking = |ours: Option<&str>| match &staged.notes {
    Some(theirs) => left_out(theirs, ours, &root),
    None => Ok(Vec::new()),
  };
  let (mut left, merged) = if dry_run {
    (lacking(local.notes.as_deref())?, merged_value("unchanged", "unchanged"))
  } else {
    with_notes_lock(&root, || {
      let left = lacking(engine::ref_target(&names.notes, &root)?.as_deref())?;
      let notes = if left.is_empty() {
        adopt_parent(&names.notes, staged.notes.as_deref(), &place.name, &root)?
      } else {
        "unchanged"
      };
      let retention = adopt_parent(&names.retention, staged.retention.as_deref(), &place.name, &root)?;
      Ok((left, merged_value(notes, retention)))
    })?
  };
  // The import says of each record it accepted what became of it: a parked
  // one waits for a decision, and a preview's additions would be here.
  let records = match get(Some(&imported), "records") {
    Some(Value::Array(records)) => records.as_slice(),
    _ => &[],
  };
  let with_action = |wanted: &str| -> Vec<String> {
    records
      .iter()
      .filter(|record| causet_model::js::text(get(Some(record), "action")) == wanted)
      .map(|record| causet_model::js::text(get(Some(record), "digest")))
      .collect()
  };
  let parked = with_action("park");
  let added = with_action("add");
  left.retain(|item| {
    !item.digest.as_ref().is_some_and(|digest| parked.contains(digest) || (dry_run && added.contains(digest)))
  });
  if let Some(theirs) = &staged.notes {
    explain(&mut left, theirs, &root)?;
  }
  report.set("upToDate", Value::Bool(false));
  report.set("excluded", Value::Number(left.len() as f64));
  report.set("leftOut", Value::Array(left.iter().map(LeftOut::to_value).collect()));
  report.set("import", imported);
  report.set("merged", merged);
  Ok(Fetched { report: Value::Object(report), left_out: left, parked: parked.len() })
}

fn merged_value(notes: &str, retention: &str) -> Value {
  let mut merged = Object::new();
  merged.set("notes", string(notes));
  merged.set("retention", string(retention));
  Value::Object(merged)
}

/// Make the remote's commit an ancestor of the local ref, so the next push is
/// a fast-forward: nothing when it already is, a fast-forward when the local
/// ref is behind it with the same tree, and otherwise a commit with the local
/// tree and both parents. The tree is always the local one, which the import
/// has already brought up to date; nothing is taken from the remote unchecked.
fn adopt_parent(name: &str, remote: Option<&str>, remote_name: &str, cwd: &str) -> GitResult<&'static str> {
  let Some(remote) = remote else {
    return Ok("unchanged");
  };
  let Some(local) = engine::ref_target(name, cwd)? else {
    // Nothing of the remote's was accepted, so there is nothing to descend from.
    return Ok("unchanged");
  };
  if contains(remote, Some(&local), cwd)? {
    return Ok("unchanged");
  }
  let local_tree = engine::tree_id(&local, cwd)?;
  if engine::is_ancestor(&local, remote, cwd)? && engine::tree_id(remote, cwd)? == local_tree {
    quiet(&["update-ref", name, remote, &local], cwd)?;
    return Ok("fast-forward");
  }
  let message = format!("Merge causet records from {remote_name}");
  let merge = commit_with_parents(&local_tree, &[local.clone(), remote.to_string()], cwd, &message, &[])?;
  quiet(&["update-ref", name, &merge, &local], cwd)?;
  Ok("merge")
}

/// Why the records are not pushed: what the remote would lose, and what helps
/// for each kind of it. `cst push` prints the message alone.
fn removal_refused(place: &Place, notes: &str, left: &[LeftOut]) -> GitError {
  let waiting = ["missing-attachment", "missing-referenced-object", "missing-resolution-blob"];
  let later = ["unknown-schema", "unknown-member"];
  let by_hand = ["absent-here", "changed-here"];
  let has = |reasons: &[&str]| left.iter().any(|item| reasons.contains(&item.reason.as_str()));
  let (fetch, remote) = (place.fetch_command(), &place.name);
  let mut helps = Vec::new();
  if has(&waiting) {
    helps.push(format!("If a branch brings what is missing, fetch it, then run '{fetch}'."));
  }
  if has(&later) {
    helps.push("Use a newer cst for what a later version wrote.".to_string());
  }
  if has(&by_hand) {
    helps.push(format!(
      "Run '{fetch}' to take in what is not here; if you removed or changed it on purpose, 'cst git push {remote} {notes}' does so there too."
    ));
  }
  let mut stuck: Vec<&str> = left
    .iter()
    .filter(|item| ![&later[..], &by_hand].concat().contains(&item.reason.as_str()))
    .map(|item| item.commit.as_str())
    .collect();
  stuck.dedup();
  if !stuck.is_empty() {
    // This clone cannot do it: its notes do not descend from the remote's.
    // Git takes only a full ID for a commit it does not have.
    let rest = if stuck.len() > remote_notes::NAMED { format!(" ('{fetch} --json' lists the rest)") } else { String::new() };
    stuck.truncate(remote_notes::NAMED);
    helps.push(format!(
      "To remove a note there for everyone, make a new clone of it with plain 'git clone' and run in that 'git fetch origin {notes}:{notes}', 'git notes --ref={notes} remove {}'{rest} and 'git push origin {notes}'. To repair a note on a commit the new clone has, 'edit' it instead. Do the same in the clone that wrote it, or that clone's next push brings it back.",
      stuck.join(" ")
    ));
  }
  helps.push("Or push without the records with --no-records.".to_string());
  GitError::new(
    "conflict-blocked",
    format!(
      "The push was refused: pushing the records would remove {} note(s) or record(s) from {} that this clone's notes do not hold: {}. {}",
      left.len(),
      place.shown(),
      remote_notes::describe(&left.iter().map(LeftOut::to_value).collect::<Vec<_>>()),
      helps.join(" ")
    ),
  )
}

/// Push the carried refs to a remote in one atomic push, never forced.
/// Refuses while a conflict parked in this clone has no disposition, and when
/// it would remove a note or record of the remote's that is not here. Git
/// pushes to every push URL of the remote, so each is compared before
/// anything is sent to one.
fn push_records(remote: &str, dry_run: bool, cwd: &str) -> GitResult<Value> {
  let root = engine::repo_context(cwd)?.root;
  let names = local_names(&root)?;
  let quarantine = format!("{}/", ref_family("quarantine", &root)?);
  let refuse_parked = || -> GitResult<()> {
    let parked = engine::list_refs(&quarantine, &root)?;
    if parked.is_empty() {
      return Ok(());
    }
    Err(GitError::new(
      "conflict-blocked",
      format!(
        "{} parked record conflict(s) have no disposition, so pushing would replace the remote's copy without a decision. Dispose of each with 'cst metadata dispose <record-id> --keep-local|--replace-local' ('cst metadata status' lists them), or push without the records with --no-records.",
        parked.len()
      ),
    ))
  };
  refuse_parked()?;
  let places = push_places(remote, cwd)?;
  let behind = |remote_oid: &Option<String>, local_oid: &Option<String>| -> GitResult<bool> {
    Ok(match remote_oid {
      Some(oid) => local_oid.is_some() && !contains(oid, local_oid.as_deref(), &root)?,
      None => false,
    })
  };
  let mut fetched: Vec<Value> = Vec::new();
  let mut last_failure = String::new();
  for attempt in 1..=PUSH_ATTEMPTS {
    let fetched_before = fetched.len();
    let mut local = local_carried(&names, &root)?;
    let mut offered = Vec::new();
    for place in &places {
      let theirs = remote_carried(place, &names, cwd)?;
      let mut left = Vec::new();
      if behind(&theirs.notes, &local.notes)? || behind(&theirs.retention, &local.retention)? {
        let latest = fetch_records(place, dry_run, cwd)?;
        fetched.push(latest.report);
        refuse_parked()?;
        if latest.parked > 0 {
          return Err(GitError::new(
            "conflict-blocked",
            format!(
              "{} record(s) at {} disagree with this clone's copies, so a push would park them and stop. Run '{}', dispose of each with 'cst metadata dispose <record-id> --keep-local|--replace-local', or push without the records with --no-records.",
              latest.parked,
              place.shown(),
              place.fetch_command()
            ),
          ));
        }
        left = latest.left_out;
        local = local_carried(&names, &root)?;
      } else if let (Some(notes), Some(ours)) = (&theirs.notes, &local.notes) {
        left = left_out(notes, Some(ours), &root)?;
        explain(&mut left, notes, &root)?;
      }
      // A clone with no notes pushes none, so it removes nothing.
      if local.notes.is_some() && !left.is_empty() {
        return Err(removal_refused(place, &names.notes, &left));
      }
      offered.push(theirs);
    }
    // The records of one push URL changed the notes that were compared with
    // the one before it, so all are compared again.
    if places.len() > 1 && !dry_run && fetched.len() > fetched_before {
      continue;
    }
    let mut refspecs = Vec::new();
    let mut pushed = Vec::new();
    let notes_offered: Vec<_> = offered.iter().map(|theirs| &theirs.notes).collect();
    let retention_offered: Vec<_> = offered.iter().map(|theirs| &theirs.retention).collect();
    for (name, local_oid, remote_oids) in
      [(&names.notes, &local.notes, notes_offered), (&names.retention, &local.retention, retention_offered)]
    {
      let Some(oid) = local_oid else {
        continue;
      };
      let mut wanted = remote_oids.iter().any(|remote_oid| remote_oid.as_ref() != Some(oid));
      for remote_oid in remote_oids {
        wanted = wanted && !(dry_run && behind(remote_oid, local_oid)?);
      }
      if wanted {
        refspecs.push(format!("{oid}:{name}"));
        pushed.push(string(name));
      }
    }
    let mut skipped = Vec::new();
    for (name, oid) in &local.resolutions {
      let full = format!("{}{name}", names.resolutions);
      let held: Vec<Option<&String>> = offered
        .iter()
        .map(|theirs| theirs.resolutions.iter().find(|(offered, _)| offered == name).map(|(_, remote_oid)| remote_oid))
        .collect();
      if held.iter().flatten().any(|remote_oid| *remote_oid != oid) {
        skipped.push(string(&full));
      } else if held.iter().any(Option::is_none) {
        refspecs.push(format!("{oid}:{full}"));
        pushed.push(string(&full));
      }
    }
    let mut report = Object::new();
    report.set("remote", string(remote));
    report.set("direction", string("push"));
    report.set("fetched", Value::Array(fetched.clone()));
    report.set("skipped", Value::Array(skipped));
    report.set("attempts", Value::Number(attempt as f64));
    if refspecs.is_empty() {
      report.set("upToDate", Value::Bool(true));
      report.set("pushed", Value::Array(Vec::new()));
      return Ok(Value::Object(report));
    }
    // The caller's client hooks run once, on the push of their own refs.
    let mut args = vec!["push", "--atomic", "--quiet", "--no-verify"];
    if dry_run {
      args.push("--dry-run");
    }
    args.push(remote);
    args.extend(refspecs.iter().map(String::as_str));
    let result = run_git(&owned(&args), &RunOptions::new(cwd).allow_failure())?;
    if result.ok {
      report.set("upToDate", Value::Bool(false));
      report.set("pushed", Value::Array(pushed));
      return Ok(Value::Object(report));
    }
    last_failure = result.stderr;
  }
  Err(
    GitError::new(
      "stale-input",
      format!(
        "The records could not be pushed to '{remote}' after {PUSH_ATTEMPTS} attempts; its causal refs kept moving or the push was refused.{}",
        if places.len() > 1 { " Some of its push URLs may have them already; running the push again is safe." } else { "" }
      ),
    )
    .details(last_failure),
  )
}

/// Run Git with the caller's arguments and the standard streams inherited,
/// returning its exit status (`128 + signal` when a signal ended it).
fn git_inherited(args: &[String], cwd: &str) -> i32 {
  match std::process::Command::new("git").args(args).current_dir(cwd).status() {
    Ok(status) => status.code().unwrap_or_else(|| signal_status(&status)),
    Err(error) => {
      eprintln!("cst: could not run git: {error}");
      1
    }
  }
}

#[cfg(unix)]
fn signal_status(status: &std::process::ExitStatus) -> i32 {
  use std::os::unix::process::ExitStatusExt;
  status.signal().map_or(1, |signal| 128 + signal)
}

#[cfg(not(unix))]
fn signal_status(_: &std::process::ExitStatus) -> i32 {
  1
}

/// The directory `git clone` creates for these arguments: the one named,
/// else the last component of the repository with `.git` and trailing
/// slashes removed, as Git guesses it.
fn clone_directory(args: &[String], cwd: &str) -> Option<String> {
  let found = positionals(args, &[CLONE_VALUE_OPTIONS]);
  let directory = match found.as_slice() {
    [_, directory, ..] => directory.clone(),
    [repository] => {
      let mut name = repository.trim_end().trim_end_matches('/').to_string();
      for suffix in ["/.git", ".git", ".bundle"] {
        if let Some(stripped) = name.strip_suffix(suffix) {
          name = stripped.trim_end_matches('/').to_string();
        }
      }
      let start = name.rfind(['/', ':', '\\']).map_or(0, |index| index + 1);
      let base = name[start..].to_string();
      if base.is_empty() {
        return None;
      }
      if has(args, &["--bare", "--mirror"]) {
        format!("{base}.git")
      } else {
        base
      }
    }
    [] => return None,
  };
  let path = std::path::Path::new(&directory);
  let full = if path.is_absolute() { path.to_path_buf() } else { std::path::Path::new(cwd).join(path) };
  full.is_dir().then(|| full.to_string_lossy().into_owned())
}

fn clone_remote_name(args: &[String], cwd: &str) -> String {
  for (index, item) in args.iter().enumerate() {
    if item == "-o" || item == "--origin" {
      if let Some(value) = args.get(index + 1) {
        return value.clone();
      }
    }
    if let Some(value) = item.strip_prefix("--origin=") {
      return value.to_string();
    }
  }
  config_values("clone.defaultRemoteName", cwd)
    .ok()
    .and_then(|mut values| values.pop())
    .unwrap_or_else(|| "origin".to_string())
}

/// One line per remote for a person; the JSON report carries the rest.
fn describe(report: &Value) -> String {
  let remote = causet_model::js::text(get(Some(report), "remote"));
  let up_to_date = matches!(get(Some(report), "upToDate"), Some(Value::Bool(true)));
  let count = |value: Option<&Value>| match value {
    Some(Value::Number(number)) => *number as i64,
    Some(Value::Array(items)) => items.len() as i64,
    _ => 0,
  };
  match causet_model::js::text(get(Some(report), "direction")).as_str() {
    "push" if up_to_date => format!("cst: records already on '{remote}'"),
    "push" => format!(
      "cst: records pushed to '{remote}': {} ref(s){}",
      count(get(Some(report), "pushed")),
      match count(get(Some(report), "skipped")) {
        0 => String::new(),
        skipped => format!(", {skipped} resolution ref(s) left as the remote holds them"),
      }
    ),
    _ if up_to_date => format!("cst: records from '{remote}' up to date"),
    _ => {
      let summary = get(get(Some(report), "import"), "summary");
      let left = match get(Some(report), "leftOut") {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
      };
      format!(
        "cst: records from '{remote}': {} added, {} parked, {} left out{}",
        count(get(summary, "addRecords")),
        count(get(summary, "parkRecords")),
        left.len(),
        if left.is_empty() { String::new() } else { format!(": {}", remote_notes::describe(left)) },
      )
    }
  }
}

/// Run one of the four commands. `args` are Git's; `json` and `records` are
/// the two flags `cst` takes for itself (`--json`, `--no-records`).
pub fn run(command: &str, args: &[String], json: bool, records: bool, cwd: &str) -> i32 {
  let dry_run = has(args, &["--dry-run", "-n"]) && command != "clone";
  let mut reports: Vec<Value> = Vec::new();
  let finish = |status: i32, reports: Vec<Value>, error: Option<&GitError>| -> i32 {
    if json {
      let mut result = Object::new();
      result.set("command", string(command));
      result.set("gitStatus", Value::Number(status as f64));
      result.set("records", if records { Value::Array(reports) } else { Value::Null });
      result.set(
        "error",
        match error {
          Some(error) => {
            let mut object = Object::new();
            object.set("code", string(error.code));
            object.set("message", string(&error.message));
            Value::Object(object)
          }
          None => Value::Null,
        },
      );
      crate::native::print(&Value::Object(result));
    } else {
      for report in &reports {
        eprintln!("{}", describe(report));
      }
      if let Some(error) = error {
        eprintln!("cst: {}", error.message);
      }
    }
    if error.is_some() && status == 0 { 1 } else { status }
  };
  let mut git_args = vec![command.to_string()];
  git_args.extend(args.iter().cloned());

  // Help is Git's own, and asking for it moves no records either way (#499):
  // a push would otherwise publish them before Git showed its help, and a
  // fetch, pull or clone would carry them after Git's help exited 0.
  if asks_for_help(command, args) {
    let status = git_inherited(&git_args, cwd);
    return finish(status, reports, None);
  }

  if command == "push" {
    if records && has(args, &["--mirror"]) {
      let error = GitError::new(
        "usage-conflicting-options",
        "--mirror would also push this clone's checkpoint and quarantine refs. Run 'cst git push --mirror' for Git's own, or 'cst push --no-records --mirror'.",
      );
      return finish(1, reports, Some(&error));
    }
    if records && !has(args, &["--delete", "-d"]) {
      let pushed = push_remote(args, cwd).and_then(|remote| push_records(&remote, dry_run, cwd));
      match pushed {
        Ok(report) => reports.push(report),
        // The branch is not pushed without its records.
        Err(error) => return finish(1, reports, Some(&error)),
      }
    }
    let status = git_inherited(&git_args, cwd);
    return finish(status, reports, None);
  }

  let status = git_inherited(&git_args, cwd);
  if status != 0 || !records {
    return finish(status, reports, None);
  }
  let (remotes, directory) = match command {
    "clone" => {
      let Some(directory) = clone_directory(args, cwd) else {
        let error = GitError::new("not-found", "The cloned directory could not be found, so no records were fetched; run 'cst init' and 'cst fetch' in it.");
        return finish(status, reports, Some(&error));
      };
      if has(args, &["--bare", "--mirror"]) {
        let error = GitError::new("usage-conflicting-options", "A bare clone has no worktree for causet; its records were not fetched.");
        return finish(status, reports, Some(&error));
      }
      if let Err(error) = crate::store::init_lab(&directory) {
        return finish(status, reports, Some(&error));
      }
      (Ok(vec![clone_remote_name(args, cwd)]), directory)
    }
    "pull" => (fetch_remotes(args, PULL_VALUE_OPTIONS, cwd).map(|mut remotes| {
      remotes.truncate(1);
      remotes
    }), cwd.to_string()),
    _ if dry_run => return finish(status, reports, None),
    _ => (fetch_remotes(args, &[], cwd), cwd.to_string()),
  };
  let remotes = match remotes {
    Ok(remotes) => remotes,
    Err(error) => return finish(status, reports, Some(&error)),
  };
  for remote in remotes {
    match fetch_records(&Place::named(&remote), false, &directory) {
      Ok(fetched) => reports.push(fetched.report),
      Err(error) => return finish(status, reports, Some(&error)),
    }
  }
  finish(status, reports, None)
}
