//! Facts (facts.md §3): a thin binary envelope around one of cst's records
//! in canonical JSON, with the native ID of each object the store holds
//! where its Git ID stands in Git, or a parked fact, kept for the bridge:
//! what import could not take as a record, a disputed copy, or a note that
//! holds no record.

use crate::action::{ActionActor, present};
use causet_store::StoreError;
use causet_store::encoding::{Reader, put_bytes, put_varint};
use crate::fact_log::Scope;
use causet_store::id::{NativeId, Type};
use causet_store::store::Store;

/// The one family of the local chain (§3.4).
const DISPOSITION_SCHEMA: &str = "causet.disposition/v1";

/// The number of the first repeated copy (§3.3): the record that gave the
/// fact it repeats is the first.
pub const SECOND_COPY: u64 = 2;

/// Why a fact is parked (§3.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Reason {
  /// A note import cannot read.
  Unreadable,
  /// A record import cannot take, and why it could not.
  Untaken(Cause),
  /// A record that gives what an earlier record of the same note gave, a
  /// fact or a parked one, and which copy of it this is, from `SECOND_COPY`.
  Repeated(u64),
  /// A disputed copy, under `refs/causet/quarantine/`.
  Disputed,
  /// A readable note container that holds no record.
  Empty,
}

/// Why import could not take a record (§3.3): the first of its checks the
/// record fails, in this order. The one list of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Cause {
  /// The validators refuse it: not a note-record family, a version this
  /// build does not know, or invalid by its schema.
  Invalid = 1,
  /// Outside the canonical profile: a fraction, a number beyond 2^53 − 1,
  /// or negative zero.
  NonCanonical = 2,
  /// Its attachment, or an object it requires (§3.2), is one the store does
  /// not hold; or the ID of an object the store does not hold spells a native
  /// ID in the fact's names.
  MissingObject = 3,
}

impl Cause {
  /// Its name, as a report gives it.
  pub fn name(self) -> &'static str {
    match self {
      Cause::Invalid => "invalid",
      Cause::NonCanonical => "non-canonical",
      Cause::MissingObject => "missing-object",
    }
  }

  fn of(code: u8) -> Result<Cause, String> {
    Ok(match code {
      0x01 => Cause::Invalid,
      0x02 => Cause::NonCanonical,
      0x03 => Cause::MissingObject,
      code => return Err(format!("a parked fact of reason 02 has the cause {code:02x}, which is not one")),
    })
  }
}

impl Reason {
  /// The byte that encodes it (§3.1).
  pub fn code(self) -> u8 {
    match self {
      Reason::Unreadable => 0x01,
      Reason::Untaken(_) => 0x02,
      Reason::Repeated(_) => 0x03,
      Reason::Disputed => 0x04,
      Reason::Empty => 0x05,
    }
  }

  /// The reason a body gives, read from its reason byte and what follows it:
  /// for reason `02` the cause byte, and for reason `03` the copy's number.
  fn read(reader: &mut Reader) -> Result<Reason, String> {
    Ok(match reader.u8()? {
      0x01 => Reason::Unreadable,
      0x02 => {
        let code = reader.u8().map_err(|_| "a parked fact of reason 02 has no cause".to_string())?;
        Reason::Untaken(Cause::of(code)?)
      }
      0x03 => {
        let copy = reader.varint().map_err(|why| format!("a parked fact of reason 03 has no copy number: {why}"))?;
        if copy < SECOND_COPY {
          return Err(format!("a parked fact of reason 03 has the copy number {copy}, and a repeated copy's is {SECOND_COPY} or more"));
        }
        Reason::Repeated(copy)
      }
      0x04 => Reason::Disputed,
      0x05 => Reason::Empty,
      code => return Err(format!("a parked fact has the reason {code:02x}, which is not one")),
    })
  }

  fn put(self, out: &mut Vec<u8>) {
    out.push(self.code());
    match self {
      Reason::Untaken(cause) => out.push(cause as u8),
      Reason::Repeated(copy) => put_varint(out, copy),
      Reason::Unreadable | Reason::Disputed | Reason::Empty => {}
    }
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fact {
  /// State `00`: a record.
  Record {
    /// The record's `schema` member, exactly.
    schema: Vec<u8>,
    /// Absent on an imported fact (§3.2).
    actor: Option<ActionActor>,
    /// The native form of the object whose note held the record.
    subject: Option<NativeId>,
    /// Every native ID the record holds at an object-ID member, and the
    /// subject, each once, in byte order. An object ID there that this leaves
    /// out is a Git ID import kept (§3.2).
    names: Vec<NativeId>,
    /// The record in canonical JSON, UTF-8, with no line feed after it.
    record: Vec<u8>,
  },
  /// State `01`: a parked fact, which no reader uses as a record.
  Parked {
    reason: Reason,
    /// Where the original held it (§3.3).
    place: Vec<u8>,
    /// The logical ID it carries.
    id: Option<Vec<u8>>,
    /// Byte for byte.
    bytes: Vec<u8>,
  },
}

/// A list of IDs in byte order with none repeated, as every list of native
/// history holds them.
pub(crate) fn decode_ids(reader: &mut Reader, what: &str) -> Result<Vec<NativeId>, String> {
  let count = reader.varint()?;
  let mut ids: Vec<NativeId> = Vec::new();
  for _ in 0..count {
    let id = NativeId::read(reader)?;
    if ids.last().is_some_and(|last| *last >= id) {
      return Err(format!("its {what} are out of order, or repeat one"));
    }
    ids.push(id);
  }
  Ok(ids)
}

pub(crate) fn encode_ids(ids: &[NativeId], out: &mut Vec<u8>) {
  put_varint(out, ids.len() as u64);
  for id in ids {
    id.put(out);
  }
}

impl Fact {
  pub fn encode(&self) -> Vec<u8> {
    let mut out = Vec::new();
    match self {
      Fact::Record { schema, actor, subject, names, record } => {
        out.push(0x00);
        put_bytes(&mut out, schema);
        ActionActor::encode_optional(actor, &mut out);
        match subject {
          Some(subject) => {
            out.push(0x01);
            subject.put(&mut out);
          }
          None => out.push(0x00),
        }
        encode_ids(names, &mut out);
        out.extend_from_slice(record);
      }
      Fact::Parked { reason, place, id, bytes } => {
        out.push(0x01);
        reason.put(&mut out);
        put_bytes(&mut out, place);
        match id {
          Some(id) => {
            out.push(0x01);
            put_bytes(&mut out, id);
          }
          None => out.push(0x00),
        }
        out.extend_from_slice(bytes);
      }
    }
    out
  }

  /// A body, checked against the rules a body alone can be held to: that a
  /// record is canonical JSON of the schema it names, and that its names are
  /// what it holds, need the record model and the store.
  pub fn decode(body: &[u8]) -> Result<Fact, String> {
    let mut reader = Reader::new(body);
    match reader.u8()? {
      0x00 => {
        let schema = reader.bytes()?.to_vec();
        let actor = ActionActor::decode_optional(&mut reader)?;
        let subject = if present(&mut reader)? { Some(NativeId::read(&mut reader)?) } else { None };
        let names = decode_ids(&mut reader, "names")?;
        if let Some(subject) = &subject
          && !names.contains(subject)
        {
          return Err("its names leave out its subject".into());
        }
        Ok(Fact::Record { schema, actor, subject, names, record: reader.rest().to_vec() })
      }
      0x01 => {
        let reason = Reason::read(&mut reader)?;
        let place = reader.bytes()?.to_vec();
        let id = if present(&mut reader)? { Some(reader.bytes()?.to_vec()) } else { None };
        Ok(Fact::Parked { reason, place, id, bytes: reader.rest().to_vec() })
      }
      state => Err(format!("a fact has the state {state:02x}, which is not one")),
    }
  }

  pub fn id(&self) -> NativeId {
    NativeId::of(Type::Fact, &self.encode())
  }

  /// The fact `id` names, read from the store; a body that does not decode
  /// is corrupt.
  pub fn read(store: &Store, id: &NativeId) -> Result<Fact, StoreError> {
    Fact::decode(&store.read(id)?.body).map_err(|why| StoreError::Corrupt(format!("the fact {id}: {why}")))
  }

  /// The chain that records it (§3.4): a disposition and a disputed copy are
  /// the clone's own, and every other fact is shared.
  pub fn scope(&self) -> Scope {
    let local = match self {
      Fact::Record { schema, .. } => {
        causet_model::schemas::canonical_schema(&String::from_utf8_lossy(schema)) == DISPOSITION_SCHEMA
      }
      Fact::Parked { reason, .. } => *reason == Reason::Disputed,
    };
    if local { Scope::Local } else { Scope::Shared }
  }
}
