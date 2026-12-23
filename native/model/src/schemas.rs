//! Record classification, compatibility and structural validation, ported from
//! `src/schemas.js`; the authority since #243. The validators follow the
//! JavaScript expressions they port. A member of the wrong type is a field
//! error and is never read as an array (#172); only `resolutionSignatureFor`,
//! whose callers pass trusted stages, can still throw, as [`Thrown`].

use crate::js::{get, same_value_zero, strict_equals, truthy};
use crate::json::{JsString, Object, Value, js, lossy, object, string, stringify};
use crate::registry::{
  Family, PROVENANCE_KIND_NAMES, PROVENANCE_ROLE_NAMES, RECORD_FAMILIES, RESOLUTION_SIGNATURE_ALGORITHM, RESOURCE_BOUNDS,
};

pub const SCHEMA_NAMESPACE: &str = "causet.";
pub const LEGACY_SCHEMA_NAMESPACE: &str = "vcs-lab.";

/// Where the JavaScript function raises instead of returning.
#[derive(Debug, PartialEq, Eq)]
pub struct Thrown;

// ---------------------------------------------------------------------------
// Classification and compatibility
// ---------------------------------------------------------------------------

/// `canonicalSchema`: the `causet.*` spelling a stored schema stands for.
pub fn canonical_schema(schema: &str) -> String {
  match schema.strip_prefix(LEGACY_SCHEMA_NAMESPACE) {
    Some(rest) => format!("{SCHEMA_NAMESPACE}{rest}"),
    None => schema.to_string(),
  }
}

pub fn family(name: &str) -> Option<&'static Family> {
  RECORD_FAMILIES.iter().find(|family| family.name == name)
}

#[derive(Debug, PartialEq)]
pub struct Classification {
  pub known: bool,
  pub family: Option<String>,
  pub version: Option<f64>,
  pub scope: Option<&'static str>,
  pub legacy_name: bool,
}

/// `schemaClassification`; `None` stands for any non-string or empty schema.
pub fn schema_classification(schema: Option<&str>) -> Classification {
  let Some(schema) = schema.filter(|schema| !schema.is_empty()) else {
    return Classification {
      known: false,
      family: None,
      version: None,
      scope: None,
      legacy_name: false,
    };
  };
  let canonical = canonical_schema(schema);
  // `/^(.+)\/v(\d+)$/`: the family is everything before the last `/v<digits>`.
  // `.` matches no line terminator, so a family containing one never matches.
  let parsed = canonical.rfind("/v").and_then(|at| {
    let digits = &canonical[at + 2..];
    let name = &canonical[..at];
    let terminator = name.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
    (at > 0
      && !terminator
      && !digits.is_empty()
      && digits.bytes().all(|byte| byte.is_ascii_digit()))
    .then(|| (name.to_string(), digits.parse::<f64>().expect("digits")))
  });
  // `KNOWN_SCHEMAS` holds exact spellings: `v01` is not `v1` there, although
  // compatibility reads its version as 1.
  let known = parsed.as_ref().and_then(|(name, _)| {
    family(name).filter(|family| {
      family
        .registered
        .iter()
        .any(|v| canonical == format!("{name}/v{v}"))
    })
  });
  Classification {
    known: known.is_some(),
    family: parsed.as_ref().map(|(name, _)| name.clone()),
    version: parsed.map(|(_, version)| version),
    scope: known.map(|family| family.scope),
    legacy_name: canonical != schema,
  }
}

#[derive(Debug, PartialEq)]
pub struct Compatibility {
  pub family: Option<String>,
  pub version: Option<f64>,
  pub policy: Option<&'static Family>,
  pub readable: bool,
  pub migrated: bool,
  pub disposition: &'static str,
}

impl PartialEq for Family {
  fn eq(&self, other: &Self) -> bool {
    self.name == other.name
  }
}

impl std::fmt::Debug for Family {
  fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    formatter.write_str(self.name)
  }
}

/// `schemaCompatibility`.
pub fn schema_compatibility(schema: Option<&str>) -> Compatibility {
  let classification = schema_classification(schema);
  let policy = classification.family.as_deref().and_then(family);
  let (Some(policy), Some(version)) = (policy, classification.version) else {
    return Compatibility {
      family: classification.family,
      version: classification.version,
      policy: None,
      readable: false,
      migrated: false,
      disposition: "unknown-family",
    };
  };
  let has = |versions: &[u32]| versions.iter().any(|v| f64::from(*v) == version);
  let readable = has(policy.readable);
  let migrated = readable && !has(policy.written);
  Compatibility {
    family: classification.family,
    version: Some(version),
    policy: Some(policy),
    readable,
    migrated,
    disposition: if readable {
      if migrated { "migrate" } else { "accept" }
    } else {
      policy.unknown_version
    },
  }
}

/// A refusal as `assertReadableSchema` raises it.
#[derive(Debug, PartialEq, Eq)]
pub struct Refusal {
  pub code: &'static str,
  pub message: String,
  pub details: String,
}

/// `assertReadableSchema`: `Ok` when a reader accepts `schema`.
pub fn assert_readable_schema(
  schema: Option<&str>,
  subject: &str,
  family_name: Option<&str>,
  recovery: &str,
) -> Result<(), Refusal> {
  let compatibility = schema_compatibility(schema);
  let quoted = match schema {
    Some(text) if !text.is_empty() => crate::json::quote(&js(text)),
    _ => "(missing)".into(),
  };
  if let Some(expected) = family_name.filter(|name| !name.is_empty()) {
    if compatibility.family.as_deref() != Some(expected) {
      return Err(Refusal {
        code: "wrong-record-family",
        message: format!("{subject} carries schema {quoted}, not a {expected} record."),
        details: recovery.to_string(),
      });
    }
  }
  if compatibility.readable {
    return Ok(());
  }
  let known = match compatibility.policy {
    Some(policy) => format!(
      "This build reads {} of that family.",
      policy
        .readable
        .iter()
        .map(|v| format!("v{v}"))
        .collect::<Vec<_>>()
        .join(", ")
    ),
    None => "This build does not know that record family.".into(),
  };
  let details = [known.as_str(), recovery]
    .iter()
    .filter(|part| !part.is_empty())
    .copied()
    .collect::<Vec<_>>()
    .join(" ");
  Err(Refusal {
    code: "unknown-schema-version",
    message: format!("{subject} carries unsupported schema {quoted}."),
    details,
  })
}

/// `withinBound`; an unknown bound name is a programming error.
pub fn within_bound(name: &str, actual: u64) -> bool {
  let limit = RESOURCE_BOUNDS
    .iter()
    .find(|(bound, _)| *bound == name)
    .unwrap_or_else(|| panic!("Unknown resource bound '{name}'."))
    .1;
  actual <= limit
}

// ---------------------------------------------------------------------------
// JavaScript value semantics
// ---------------------------------------------------------------------------

/// `value[name]` for a JSON value; `None` is `undefined`.
/// `value[name]`, which throws only when `value` is `null` or `undefined`.
fn get_strict<'a>(value: Option<&'a Value>, name: &str) -> Result<Option<&'a Value>, Thrown> {
  match value {
    None | Some(Value::Null) => Err(Thrown),
    other => Ok(get(other, name)),
  }
}

fn as_str(value: Option<&Value>) -> Option<&JsString> {
  match value {
    Some(Value::String(units)) => Some(units),
    _ => None,
  }
}

fn is_non_empty_string(value: Option<&Value>) -> bool {
  as_str(value).is_some_and(|units| !units.is_empty())
}

fn equals_str(value: Option<&Value>, text: &str) -> bool {
  as_str(value).is_some_and(|units| *units == js(text))
}

fn one_of(value: Option<&Value>, texts: &[&str]) -> bool {
  texts.iter().any(|text| equals_str(value, text))
}

/// The optional `kind` and `for` of a `causet.provenance/v1` actor
/// (ADR-0047, decision 3). An absent `kind` is unstated; `for` is present
/// only with kind agent (docs/native-history/commits.md §2.2).
fn provenance_actor_kind_ok(actor: &Value) -> bool {
  let kind = get(Some(actor), "kind");
  let on_behalf_of = get(Some(actor), "for");
  (kind.is_none() || one_of(kind, PROVENANCE_KIND_NAMES))
    && (on_behalf_of.is_none() || (is_non_empty_string(on_behalf_of) && equals_str(kind, "agent")))
}

/// `value && typeof value === "object"` (arrays included).
fn is_object(value: Option<&Value>) -> bool {
  matches!(value, Some(Value::Object(_) | Value::Array(_)))
}

fn is_plain_object(value: Option<&Value>) -> bool {
  matches!(value, Some(Value::Object(_)))
}

/// `arrayItems(value)`: an array's items, and none for any other value, whose
/// wrong type is already a field error (#172).
fn array_items(value: Option<&Value>) -> &[Value] {
  match value {
    Some(Value::Array(items)) => items,
    _ => &[],
  }
}

/// `arrayItems(value).filter(isPlainObject)`.
fn members(value: Option<&Value>) -> impl Iterator<Item = &Value> {
  array_items(value)
    .iter()
    .filter(|item| is_plain_object(Some(item)))
}

/// `arrayItems(value).includes(needle)`.
fn array_includes(value: Option<&Value>, needle: Option<&Value>) -> bool {
  array_items(value)
    .iter()
    .any(|item| same_value_zero(Some(item), needle))
}

/// `(value ?? []).length > 0`.
fn has_length(value: Option<&Value>) -> bool {
  match value {
    Some(Value::Array(items)) => !items.is_empty(),
    Some(Value::String(units)) => !units.is_empty(),
    _ => false,
  }
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldError {
  pub field: String,
  pub expectation: String,
}

pub fn oid_length(object_format: &str) -> usize {
  if object_format == "sha256" { 64 } else { 40 }
}

/// `isOid`: hexadecimal of the format's length, either case.
pub fn is_oid(value: Option<&Value>, object_format: &str) -> bool {
  as_str(value).is_some_and(|units| {
    units.len() == oid_length(object_format)
      && units
        .iter()
        .all(|unit| char::from_u32(u32::from(*unit)).is_some_and(|c| c.is_ascii_hexdigit()))
  })
}

struct Errors(Vec<FieldError>);

impl Errors {
  fn check(&mut self, condition: bool, field: impl Into<String>, expectation: impl Into<String>) {
    if !condition {
      self.0.push(FieldError {
        field: field.into(),
        expectation: expectation.into(),
      });
    }
  }

  fn oid(&mut self, owner: Option<&Value>, field: &str, format: &str) {
    self.oid_labelled(owner, field, field, format, false);
  }

  fn oid_labelled(
    &mut self,
    owner: Option<&Value>,
    field: &str,
    label: &str,
    format: &str,
    nullable: bool,
  ) {
    let value = get(owner, field);
    let expectation = if nullable {
      format!("{format} OID or null")
    } else {
      format!("{format} OID")
    };
    self.check(
      (nullable && matches!(value, Some(Value::Null))) || is_oid(value, format),
      label,
      expectation,
    );
  }

  fn oid_array(&mut self, owner: Option<&Value>, field: &str, format: &str) {
    let ok = matches!(get(owner, field), Some(Value::Array(items)) if items.iter().all(|item| is_oid(Some(item), format)));
    self.check(ok, field, format!("array of {format} OIDs"));
  }

  fn string_array(&mut self, owner: Option<&Value>, field: &str) {
    let ok = matches!(get(owner, field), Some(Value::Array(items)) if items.iter().all(|item| is_non_empty_string(Some(item))));
    self.check(ok, field, "array of non-empty strings");
  }

  fn non_empty(&mut self, owner: Option<&Value>, field: &str, label: &str) {
    self.check(
      is_non_empty_string(get(owner, field)),
      label,
      "non-empty string",
    );
  }

  fn array(&mut self, owner: Option<&Value>, field: &str) {
    self.check(
      matches!(get(owner, field), Some(Value::Array(_))),
      field,
      "array",
    );
  }

  fn operation(&mut self, owner: Option<&Value>) {
    let ok = as_str(get(owner, "rebaseOperation")).is_some_and(|units| units.len() > 3);
    self.check(ok, "rebaseOperation", "non-empty operation ID");
  }

  fn attachment(&mut self, record: Option<&Value>, field: &str) {
    let attached = get(record, "attachedTo");
    if attached.is_some() && !strict_equals(get(record, field), attached) {
      self.0.push(FieldError {
        field: "attachedTo".into(),
        expectation: format!("same OID as {field}"),
      });
    }
  }
}

fn common(errors: &mut Errors, record: Option<&Value>, expected_type: &str, format: &str) {
  errors.check(is_plain_object(record), "$", "object");
  if !is_plain_object(record) {
    return;
  }
  errors.check(
    as_str(get(record, "schema")).is_some(),
    "schema",
    "versioned schema string",
  );
  errors.check(
    equals_str(get(record, "type"), expected_type),
    "type",
    expected_type,
  );
  errors.check(
    as_str(get(record, "id")).is_some_and(|units| units.len() > 3),
    "id",
    "non-empty record ID",
  );
  if let Some(created) = get(record, "createdAt") {
    let ok = as_str(Some(created)).is_some_and(|units| crate::dates::parses(&lossy(units)));
    errors.check(ok, "createdAt", "ISO-compatible timestamp");
  }
  if let Some(attached) = get(record, "attachedTo") {
    errors.check(
      is_oid(Some(attached), format),
      "attachedTo",
      format!("{format} commit OID"),
    );
  }
}

/// `validateNoteRecord`: the structural faults of one shared note record.
pub fn validate_note_record(record: Option<&Value>, format: &str) -> Vec<FieldError> {
  let schema = as_str(get(record, "schema")).map(|units| canonical_schema(&lossy(units)));
  let classification = schema_classification(schema.as_deref());
  if !classification.known || classification.scope != Some("note-record") {
    return vec![FieldError {
      field: "schema".into(),
      expectation: "supported causal note record schema".into(),
    }];
  }
  let schema = schema.expect("classified");
  let mut errors = Errors(Vec::new());
  let e = &mut errors;
  match schema.as_str() {
    "causet.landing/v1" => {
      common(e, record, "landing", format);
      e.check(
        one_of(get(record, "mode"), &["compact", "hard-squash"]),
        "mode",
        "compact or hard-squash",
      );
      for field in [
        "sourceHead",
        "targetBefore",
        "landingCommit",
        "base",
        "resultTree",
      ] {
        e.oid(record, field, format);
      }
      e.oid_array(record, "absorbedCommits", format);
      e.string_array(record, "absorbedChanges");
      e.attachment(record, "landingCommit");
    }
    "causet.application/v1" | "causet.application/v4" => {
      common(e, record, "application", format);
      let mut fields = vec!["originCommit", "appliedCommit", "targetBefore"];
      if schema == "causet.application/v4" {
        fields.extend(["sourceTree", "resultTree"]);
      }
      for field in fields {
        e.oid(record, field, format);
      }
      for field in ["originChangeId", "appliedChangeId", "relation"] {
        e.non_empty(record, field, field);
      }
      e.attachment(record, "appliedCommit");
    }
    "causet.reconciliation/v6" => {
      common(e, record, "reconciliation", format);
      for field in [
        "sourceHead",
        "targetBefore",
        "resultCommit",
        "targetTreeBefore",
        "sourceTree",
        "resultTree",
      ] {
        e.oid(record, field, format);
      }
      e.oid_array(record, "absorbedCommits", format);
      e.string_array(record, "absorbedChanges");
      e.array(record, "applied");
      e.attachment(record, "resultCommit");
    }
    "causet.provenance/v1" => {
      common(e, record, "provenance", format);
      e.oid(record, "commit", format);
      let origin = get(record, "origin");
      e.check(
        one_of(origin, &["declared", "carried"]),
        "origin",
        "declared or carried",
      );
      e.oid_array(record, "carriedFrom", format);
      let change = get(record, "changeId");
      e.check(
        matches!(change, Some(Value::Null)) || is_non_empty_string(change),
        "changeId",
        "non-empty string or null",
      );
      let actors = get(record, "actors");
      let actors_ok = matches!(actors, Some(Value::Array(actors)) if !actors.is_empty() && actors.iter().all(|actor| {
        is_object(Some(actor)) && one_of(get(Some(actor), "role"), PROVENANCE_ROLE_NAMES) && is_non_empty_string(get(Some(actor), "actor"))
      }));
      e.check(
        actors_ok,
        "actors",
        format!(
          "non-empty array of {{role, actor}} with role in {}",
          PROVENANCE_ROLE_NAMES.join("|")
        ),
      );
      // A separate check, so a record that fails only the one above reports
      // exactly what it always has.
      let kinds_ok = match actors {
        Some(Value::Array(actors)) => actors.iter().all(provenance_actor_kind_ok),
        _ => true,
      };
      e.check(
        kinds_ok,
        "actors",
        format!(
          "kind, when present, in {}, and for, when present, a non-empty string with kind agent",
          PROVENANCE_KIND_NAMES.join("|")
        ),
      );
      let carried = equals_str(origin, "carried");
      let sources = get(record, "carriedFrom");
      let sources_ok = match sources {
        Some(Value::Array(items)) => {
          if carried {
            !items.is_empty()
          } else {
            items.is_empty()
          }
        }
        _ => false,
      };
      e.check(
        sources_ok,
        "carriedFrom",
        if carried {
          "at least one source commit"
        } else {
          "empty for a declared record"
        },
      );
      e.attachment(record, "commit");
    }
    "causet.rebase-application/v1" => {
      common(e, record, "rebase-application", format);
      for field in [
        "originCommit",
        "appliedCommit",
        "targetBefore",
        "sourceTree",
        "targetBeforeTree",
        "resultTree",
      ] {
        e.oid(record, field, format);
      }
      for field in ["originChangeId", "appliedChangeId", "relation"] {
        e.non_empty(record, field, field);
      }
      e.operation(record);
      e.check(
        one_of(
          get(record, "relation"),
          &["causal-rebase", "contextual-rebase", "contextual-fork"],
        ),
        "relation",
        "supported rebase relation",
      );
      for field in ["conflictedPaths", "resolutions", "semanticMerges"] {
        e.array(record, field);
      }
      e.attachment(record, "appliedCommit");
    }
    "causet.rebase/v1" | "causet.rebase/v2" | "causet.rebase/v3" => {
      common(e, record, "rebase", format);
      for field in [
        "sourceHead",
        "ontoHead",
        "physicalBase",
        "resultCommit",
        "sourceTree",
        "ontoTree",
        "resultTree",
      ] {
        e.oid(record, field, format);
      }
      e.oid_array(record, "absorbedCommits", format);
      e.oid_array(record, "forkedSourceCommits", format);
      e.string_array(record, "absorbedChanges");
      for field in ["omitted", "acceptedCandidates", "applications"] {
        e.array(record, field);
      }
      let fingerprint = as_str(get(record, "planFingerprint")).is_some_and(|units| {
        units.len() == 64
          && units
            .iter()
            .all(|u| char::from_u32(u32::from(*u)).is_some_and(|c| c.is_ascii_hexdigit()))
      });
      e.check(fingerprint, "planFingerprint", "SHA-256 value");
      let base = get(record, "effectiveBase");
      e.check(
        truthy(base) && is_object(base),
        "effectiveBase",
        "base descriptor",
      );
      if truthy(base) && is_object(base) {
        e.oid(base, "commit", format);
      }
      for (index, application) in array_items(get(record, "applications")).iter().enumerate() {
        let application = Some(application);
        e.check(
          is_plain_object(application),
          format!("applications[{index}]"),
          "object",
        );
        if !is_plain_object(application) {
          continue;
        }
        for field in [
          "sourceCommit",
          "appliedCommit",
          "targetBeforeTree",
          "resultTree",
        ] {
          e.oid(application, field, format);
        }
        for field in ["sourceChangeId", "appliedChangeId", "relation"] {
          e.non_empty(
            application,
            field,
            &format!("applications[{index}].{field}"),
          );
        }
      }
      if schema != "causet.rebase/v1" {
        e.array(record, "recreatedMerges");
        for (index, merge) in array_items(get(record, "recreatedMerges"))
          .iter()
          .enumerate()
        {
          let label = format!("recreatedMerges[{index}]");
          let merge = Some(merge);
          e.check(is_plain_object(merge), label.clone(), "object");
          if !is_plain_object(merge) {
            continue;
          }
          for field in ["originCommit", "resultCommit"] {
            e.oid(merge, field, format);
          }
          for field in ["originChangeId", "changeId"] {
            e.non_empty(merge, field, &format!("{label}.{field}"));
          }
          e.check(
            !strict_equals(get(merge, "changeId"), get(merge, "originChangeId")),
            format!("{label}.changeId"),
            "an identity distinct from the original merge's",
          );
          e.check(
            equals_str(get(merge, "relation"), "recreated-merge"),
            format!("{label}.relation"),
            "recreated-merge",
          );
          e.check(
            matches!(get(merge, "cleanJoin"), Some(Value::Bool(_))),
            format!("{label}.cleanJoin"),
            "boolean",
          );
          e.check(
            matches!(get(merge, "resolutions"), Some(Value::Array(_))),
            format!("{label}.resolutions"),
            "array",
          );
          let parents = get(merge, "parents");
          e.check(
            matches!(parents, Some(Value::Array(items)) if items.len() == 2),
            format!("{label}.parents"),
            "exactly two parents",
          );
          for (position, parent) in array_items(parents).iter().enumerate() {
            let parent = Some(parent);
            e.check(
              is_plain_object(parent),
              format!("{label}.parents[{position}]"),
              "object",
            );
            if is_plain_object(parent) {
              e.oid(parent, "commit", format);
            }
          }
          let absorbed = array_includes(get(record, "absorbedCommits"), get(merge, "originCommit"));
          e.check(
            !absorbed,
            format!("{label}.originCommit"),
            "a commit the receipt does not absorb",
          );
        }
      }
      e.attachment(record, "resultCommit");
    }
    "causet.amendment/v1" => {
      common(e, record, "amendment", format);
      for field in ["commit", "originCommit", "treeBefore", "treeAfter"] {
        e.oid(record, field, format);
      }
      e.non_empty(record, "changeId", "changeId");
      e.check(
        !strict_equals(get(record, "treeBefore"), get(record, "treeAfter")),
        "treeAfter",
        "a tree different from treeBefore",
      );
      e.operation(record);
      e.attachment(record, "commit");
    }
    "causet.interactive-absorption/v1" => {
      common(e, record, "interactive-absorption", format);
      e.oid(record, "survivingCommit", format);
      e.oid_array(record, "absorbedCommits", format);
      e.string_array(record, "absorbedChanges");
      e.non_empty(record, "survivingChangeId", "survivingChangeId");
      e.check(
        one_of(get(record, "action"), &["squash", "fixup"]),
        "action",
        "squash or fixup",
      );
      let survivor_absorbed = array_includes(
        get(record, "absorbedChanges"),
        get(record, "survivingChangeId"),
      );
      e.check(
        !survivor_absorbed,
        "absorbedChanges",
        "identities other than the survivor's",
      );
      e.check(
        has_length(get(record, "absorbedCommits")),
        "absorbedCommits",
        "at least one absorbed commit",
      );
      e.operation(record);
      e.attachment(record, "survivingCommit");
    }
    "causet.resolution/v1" => {
      common(e, record, "resolution", format);
      e.check(
        equals_str(get(record, "algorithm"), RESOLUTION_SIGNATURE_ALGORITHM),
        "algorithm",
        RESOLUTION_SIGNATURE_ALGORITHM,
      );
      let signature = as_str(get(record, "signature")).is_some_and(|units| {
        let text = lossy(units);
        text.len() == 69
          && text
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("rsig_"))
          && text[5..].bytes().all(|byte| byte.is_ascii_hexdigit())
      });
      e.check(signature, "signature", "rsig_ SHA-256 value");
      for side in ["base", "ours", "theirs"] {
        let value = get(record, side);
        e.check(
          matches!(value, Some(Value::Null)) || (truthy(value) && is_object(value)),
          side,
          "stage object or null",
        );
        if truthy(value) {
          e.oid(value, "blob", format);
        }
      }
      e.oid_labelled(record, "resultBlob", "resultBlob", format, true);
      e.oid(record, "resolutionCommit", format);
      let reference = as_str(get(record, "ref")).is_some_and(|units| {
        let text = lossy(units);
        text.starts_with("refs/causet/resolutions/")
          || text.starts_with("refs/vcs-lab/resolutions/")
      });
      e.check(reference, "ref", "resolution retention ref");
      e.attachment(record, "resolutionCommit");
    }
    _ => {}
  }
  errors.0
}

/// Whether a value is a SHA-256 digest as cst writes one: 64 lowercase hex.
fn is_digest(value: Option<&Value>) -> bool {
  as_str(value).is_some_and(|units| {
    units.len() == 64 && units.iter().all(|unit| matches!(*unit, 0x30..=0x39 | 0x61..=0x66))
  })
}

/// The structural faults of one disposition, an entry of
/// `<common dir>/causet/dispositions.json`, by its published schema
/// (`docs/schemas/disposition.v1.schema.json`): what import tests before a
/// disposition becomes a fact (docs/native-history/facts.md §5.3).
pub fn validate_disposition(record: Option<&Value>, format: &str) -> Vec<FieldError> {
  let mut errors = Errors(Vec::new());
  let e = &mut errors;
  e.check(is_plain_object(record), "$", "object");
  if !is_plain_object(record) {
    return errors.0;
  }
  let schema = as_str(get(record, "schema")).map(|units| canonical_schema(&lossy(units)));
  e.check(schema.as_deref() == Some("causet.disposition/v1"), "schema", "causet.disposition/v1");
  for field in ["id", "recordId"] {
    let ok = as_str(get(record, field)).is_some_and(|units| units.len() >= 4);
    e.check(ok, field, "string of at least 4 characters");
  }
  e.check(one_of(get(record, "outcome"), &["keep-local", "replace-local"]), "outcome", "keep-local or replace-local");
  for field in ["sourceLineage", "parkedRef", "reason"] {
    let value = get(record, field);
    e.check(
      value.is_none() || matches!(value, Some(Value::Null | Value::String(_))),
      field,
      "string or null",
    );
  }
  if get(record, "attachment").is_some() {
    e.oid(record, "attachment", format);
  }
  e.check(is_digest(get(record, "keptDigest")), "keptDigest", "SHA-256 digest");
  let rejected = matches!(get(record, "rejectedDigests"), Some(Value::Array(items)) if items.iter().all(|item| is_digest(Some(item))));
  e.check(rejected, "rejectedDigests", "array of SHA-256 digests");
  let decided = as_str(get(record, "decidedAt")).is_some_and(|units| crate::dates::parses(&lossy(units)));
  e.check(decided, "decidedAt", "ISO-compatible timestamp");
  errors.0
}

/// The members of each note-record family that hold an object ID, as dotted
/// paths with arrays not counted: where its published schema gives a member
/// the object-ID pattern, directly or through a `$ref`
/// (docs/native-history/facts.md §3.2). `tests/object_id_fields.rs` holds it to
/// the catalog in `docs/schemas/`.
pub fn object_id_fields(schema: &str) -> &'static [&'static str] {
  match canonical_schema(schema).as_str() {
    "causet.amendment/v1" => &[
      "commit",
      "originCommit",
      "treeAfter",
      "treeBefore",
    ],
    "causet.application/v1" => &[
      "appliedCommit",
      "originCommit",
      "targetBefore",
    ],
    "causet.application/v4" => &[
      "appliedCommit",
      "originCommit",
      "resolutions.base.blob",
      "resolutions.ours.blob",
      "resolutions.theirs.blob",
      "resultTree",
      "sourceTree",
      "targetBefore",
    ],
    "causet.interactive-absorption/v1" => &[
      "absorbedCommits",
      "survivingCommit",
    ],
    "causet.landing/v1" => &[
      "absorbedCommits",
      "base",
      "landingCommit",
      "resultTree",
      "sourceHead",
      "targetBefore",
    ],
    "causet.provenance/v1" => &[
      "carriedFrom",
      "commit",
    ],
    "causet.rebase-application/v1" => &[
      "appliedCommit",
      "originCommit",
      "resultTree",
      "sourceTree",
      "targetBefore",
      "targetBeforeTree",
    ],
    "causet.rebase/v1" => &[
      "absorbedCommits",
      "acceptedCandidates.commit",
      "applications.appliedCommit",
      "applications.resultTree",
      "applications.sourceCommit",
      "applications.targetBeforeTree",
      "effectiveBase.commit",
      "excludedByRange.commit",
      "forkedSourceCommits",
      "omitted.commit",
      "ontoHead",
      "ontoTree",
      "physicalBase",
      "range.base",
      "range.tip",
      "resultCommit",
      "resultTree",
      "sourceHead",
      "sourceTree",
    ],
    "causet.rebase/v2" => &[
      "absorbedCommits",
      "acceptedCandidates.commit",
      "applications.appliedCommit",
      "applications.resultTree",
      "applications.sourceCommit",
      "applications.targetBeforeTree",
      "effectiveBase.commit",
      "excludedByRange.commit",
      "forkedSourceCommits",
      "omitted.commit",
      "ontoHead",
      "ontoTree",
      "physicalBase",
      "range.base",
      "range.tip",
      "recreatedMerges.originCommit",
      "recreatedMerges.parents.commit",
      "recreatedMerges.resultCommit",
      "resultCommit",
      "resultTree",
      "sourceHead",
      "sourceTree",
    ],
    "causet.rebase/v3" => &[
      "absorbedCommits",
      "absorptions.absorbedCommits",
      "absorptions.survivingCommit",
      "acceptedCandidates.commit",
      "amendments.commit",
      "amendments.originCommit",
      "amendments.treeAfter",
      "amendments.treeBefore",
      "applications.appliedCommit",
      "applications.resultTree",
      "applications.sourceCommit",
      "applications.targetBeforeTree",
      "effectiveBase.commit",
      "excludedByRange.commit",
      "forkedSourceCommits",
      "interactive.commit",
      "interactive.target",
      "omitted.commit",
      "ontoHead",
      "ontoTree",
      "physicalBase",
      "range.base",
      "range.tip",
      "recreatedMerges.originCommit",
      "recreatedMerges.parents.commit",
      "recreatedMerges.resultCommit",
      "resultCommit",
      "resultTree",
      "sourceHead",
      "sourceTree",
    ],
    "causet.reconciliation/v6" => &[
      "absorbedCommits",
      "applied.appliedCommit",
      "applied.sourceCommit",
      "forkedSourceCommits",
      "resultCommit",
      "resultTree",
      "sourceHead",
      "sourceTree",
      "targetBefore",
      "targetTreeBefore",
    ],
    "causet.resolution/v1" => &[
      "base.blob",
      "originatingCommit",
      "ours.blob",
      "resolutionCommit",
      "resultBlob",
      "theirs.blob",
    ],
    // The one family of the local chain (facts.md §3.4).
    "causet.disposition/v1" => &["attachment"],
    _ => &[],
  }
}

// ---------------------------------------------------------------------------
// Referenced objects and resolution signatures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectReference {
  pub oid: JsString,
  pub kind: &'static str,
  pub field: String,
}

/// `referencedObjectsForRecord`: every object a record requires, in its
/// order. A record may name others, such as a resolution's
/// `originatingCommit`, which the validators do not look for.
pub fn referenced_objects(record: Option<&Value>) -> Vec<ObjectReference> {
  let schema = as_str(get(record, "schema")).map(|units| canonical_schema(&lossy(units)));
  let mut objects = Vec::new();
  let mut add = |value: Option<&Value>, kind: &'static str, field: &str| {
    if let Some(units) = as_str(value) {
      objects.push(ObjectReference {
        oid: units.clone(),
        kind,
        field: field.to_string(),
      });
    }
  };
  let schema = schema.unwrap_or_default();
  match schema.as_str() {
    "causet.landing/v1" => {
      for field in ["sourceHead", "targetBefore", "landingCommit", "base"] {
        add(get(record, field), "commit", field);
      }
      for oid in array_items(get(record, "absorbedCommits")) {
        add(Some(oid), "commit", "absorbedCommits");
      }
      add(get(record, "resultTree"), "tree", "resultTree");
    }
    "causet.application/v1" | "causet.application/v4" => {
      for field in ["originCommit", "appliedCommit", "targetBefore"] {
        add(get(record, field), "commit", field);
      }
      if schema == "causet.application/v4" {
        for field in ["sourceTree", "resultTree"] {
          add(get(record, field), "tree", field);
        }
      }
    }
    "causet.reconciliation/v6" => {
      for field in ["sourceHead", "targetBefore", "resultCommit"] {
        add(get(record, field), "commit", field);
      }
      for oid in array_items(get(record, "absorbedCommits")) {
        add(Some(oid), "commit", "absorbedCommits");
      }
      for field in ["targetTreeBefore", "sourceTree", "resultTree"] {
        add(get(record, field), "tree", field);
      }
    }
    "causet.rebase-application/v1" => {
      for field in ["originCommit", "appliedCommit", "targetBefore"] {
        add(get(record, field), "commit", field);
      }
      for field in ["sourceTree", "targetBeforeTree", "resultTree"] {
        add(get(record, field), "tree", field);
      }
    }
    "causet.rebase/v1" | "causet.rebase/v2" | "causet.rebase/v3" => {
      for field in ["sourceHead", "ontoHead", "physicalBase", "resultCommit"] {
        add(get(record, field), "commit", field);
      }
      for merge in members(get(record, "recreatedMerges")) {
        let merge = Some(merge);
        add(
          get(merge, "originCommit"),
          "commit",
          "recreatedMerges.originCommit",
        );
        add(
          get(merge, "resultCommit"),
          "commit",
          "recreatedMerges.resultCommit",
        );
        for parent in members(get(merge, "parents")) {
          add(
            get(Some(parent), "commit"),
            "commit",
            "recreatedMerges.parents.commit",
          );
        }
      }
      add(
        get(get(record, "effectiveBase"), "commit"),
        "commit",
        "effectiveBase.commit",
      );
      for oid in array_items(get(record, "absorbedCommits")) {
        add(Some(oid), "commit", "absorbedCommits");
      }
      for application in members(get(record, "applications")) {
        let application = Some(application);
        add(
          get(application, "sourceCommit"),
          "commit",
          "applications.sourceCommit",
        );
        add(
          get(application, "appliedCommit"),
          "commit",
          "applications.appliedCommit",
        );
        add(
          get(application, "targetBeforeTree"),
          "tree",
          "applications.targetBeforeTree",
        );
        add(
          get(application, "resultTree"),
          "tree",
          "applications.resultTree",
        );
      }
      for field in ["sourceTree", "ontoTree", "resultTree"] {
        add(get(record, field), "tree", field);
      }
    }
    "causet.amendment/v1" => {
      for field in ["commit", "originCommit"] {
        add(get(record, field), "commit", field);
      }
      for field in ["treeBefore", "treeAfter"] {
        add(get(record, field), "tree", field);
      }
    }
    "causet.interactive-absorption/v1" => {
      add(get(record, "survivingCommit"), "commit", "survivingCommit");
      for oid in array_items(get(record, "absorbedCommits")) {
        add(Some(oid), "commit", "absorbedCommits");
      }
    }
    "causet.provenance/v1" => {
      add(get(record, "commit"), "commit", "commit");
      for oid in array_items(get(record, "carriedFrom")) {
        add(Some(oid), "commit", "carriedFrom");
      }
    }
    "causet.resolution/v1" => {
      add(
        get(record, "resolutionCommit"),
        "commit",
        "resolutionCommit",
      );
      for field in ["base", "ours", "theirs"] {
        add(
          get(get(record, field), "blob"),
          "blob",
          &format!("{field}.blob"),
        );
      }
      add(get(record, "resultBlob"), "blob", "resultBlob");
    }
    _ => {}
  }
  objects
}

/// `resolutionSignatureFor(stages)`.
pub fn resolution_signature(stages: Option<&Value>) -> Result<String, Thrown> {
  let stage = |name: &str| -> Result<Value, Thrown> {
    Ok(match get_strict(stages, name)? {
      None | Some(Value::Null) => Value::Null,
      Some(value) => value.clone(),
    })
  };
  let document = object([
    ("algorithm", string(RESOLUTION_SIGNATURE_ALGORITHM)),
    ("base", stage("base")?),
    ("ours", stage("ours")?),
    ("theirs", stage("theirs")?),
  ]);
  Ok(format!(
    "rsig_{}",
    crate::sha256::hex(stringify(&document).as_bytes())
  ))
}

pub fn empty_object() -> Value {
  Value::Object(Object::new())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::json::parse;

  #[test]
  fn a_legacy_spelling_classifies_as_its_current_family() {
    let current = schema_classification(Some("causet.landing/v1"));
    let legacy = schema_classification(Some("vcs-lab.landing/v1"));
    assert!(legacy.legacy_name && legacy.known);
    assert_eq!(legacy.family, current.family);
    assert_eq!(
      schema_compatibility(Some("vcs-lab.rebase/v1")).disposition,
      "migrate"
    );
    assert_eq!(
      schema_compatibility(Some("causet.nope/v1")).disposition,
      "unknown-family"
    );
  }

  #[test]
  fn a_malformed_member_is_a_field_error_rather_than_a_throw() {
    let record =
      parse(r#"{"schema":"causet.rebase/v3","type":"rebase","id":"rebase_x","applications":"x"}"#)
        .unwrap();
    let errors = validate_note_record(Some(&record), "sha1");
    assert!(
      errors
        .iter()
        .any(|error| error.field == "applications" && error.expectation == "array")
    );
    let record = parse(
      r#"{"schema":"causet.rebase/v3","applications":[null,{"sourceCommit":"a"}],"absorbedCommits":"ab"}"#,
    )
    .unwrap();
    let objects = referenced_objects(Some(&record));
    assert_eq!(objects.len(), 1);
    assert_eq!(objects[0].field, "applications.sourceCommit");
    assert!(referenced_objects(None).is_empty());
  }

  fn provenance_with_actors(actors: &str) -> Value {
    let oid = "a".repeat(40);
    parse(&format!(
      r#"{{"schema":"causet.provenance/v1","type":"provenance","id":"prov_x","commit":"{oid}","changeId":null,"actors":{actors},"origin":"declared","carriedFrom":[],"createdAt":"2026-11-14T12:00:00.000Z"}}"#
    ))
    .unwrap()
  }

  fn actor_errors(actors: &str) -> Vec<String> {
    validate_note_record(Some(&provenance_with_actors(actors)), "sha1")
      .into_iter()
      .map(|error| error.field)
      .collect()
  }

  #[test]
  fn a_provenance_actor_may_state_its_kind_and_whom_an_agent_acts_for() {
    // ADR-0047 decision 3: both members are optional, and a record without
    // them validates exactly as before.
    assert!(actor_errors(r#"[{"role":"generated","actor":"a"}]"#).is_empty());
    assert!(actor_errors(r#"[{"role":"authored","actor":"Ada","kind":"human"}]"#).is_empty());
    assert!(
      actor_errors(r#"[{"role":"generated","actor":"claude","kind":"agent","for":"Ada"}]"#).is_empty()
    );
    assert!(actor_errors(r#"[{"role":"generated","actor":"claude","kind":"agent"}]"#).is_empty());

    let refused = [
      r#"[{"role":"generated","actor":"a","kind":"robot"}]"#,
      r#"[{"role":"generated","actor":"a","kind":null}]"#,
      r#"[{"role":"generated","actor":"a","kind":"Agent"}]"#,
      // `for` is present only with kind agent (commits.md §2.2).
      r#"[{"role":"generated","actor":"a","for":"Ada"}]"#,
      r#"[{"role":"authored","actor":"a","kind":"human","for":"Ada"}]"#,
      r#"[{"role":"generated","actor":"a","kind":"agent","for":""}]"#,
      r#"[{"role":"generated","actor":"a","kind":"agent","for":7}]"#,
    ];
    for actors in refused {
      assert_eq!(actor_errors(actors), vec!["actors".to_string()], "{actors}");
    }
  }

  #[test]
  fn resolution_signatures_hash_the_stages_as_json_stringify_writes_them() {
    assert_eq!(
      resolution_signature(Some(&empty_object())).unwrap(),
      format!(
        "rsig_{}",
        crate::sha256::hex(
          br#"{"algorithm":"ordered-three-way-blobs/v1","base":null,"ours":null,"theirs":null}"#
        )
      )
    );
  }
}
