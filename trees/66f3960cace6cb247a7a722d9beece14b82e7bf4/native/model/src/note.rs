//! What a note says, taken from its stored bytes in the one step every reader
//! and writer of a stored note shares, so all of them read the same notes
//! (#563). The step belongs where the bytes are read: what a native repository
//! makes of its facts is no stored note, and is not measured as one.

use crate::schemas::within_bound;
use crate::trailer::trim;

/// A note's text, or that the note is over `noteContainerBytes`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NoteText {
  /// Its bytes decoded as UTF-8, with replacement, without the ECMAScript
  /// whitespace around them, which U+FEFF is and U+0085 is not. Empty when
  /// nothing is left.
  Text(String),
  /// Over the bound, which measures the note as it is stored: it is never
  /// decoded.
  Oversize,
}

impl NoteText {
  /// The text of a note stored as `bytes`.
  pub fn of(bytes: &[u8]) -> NoteText {
    if !within_bound("noteContainerBytes", bytes.len() as u64) {
      return NoteText::Oversize;
    }
    NoteText::Text(trim(&String::from_utf8_lossy(bytes)).to_string())
  }
}

/// The text of a commit that has no note.
impl Default for NoteText {
  fn default() -> NoteText {
    NoteText::Text(String::new())
  }
}

#[cfg(test)]
mod tests {
  use super::NoteText;
  use crate::registry::RESOURCE_BOUNDS;

  fn text(of: &str) -> NoteText {
    NoteText::Text(of.to_string())
  }

  #[test]
  fn a_notes_text_is_without_the_ecmascript_whitespace_around_it() {
    assert_eq!(NoteText::of("\u{feff}\n {\u{feff}} \u{a0}\u{b}\u{2028}\u{feff}".as_bytes()), text("{\u{feff}}"));
    assert_eq!(NoteText::of("\u{85}{}\u{85}".as_bytes()), text("\u{85}{}\u{85}"), "U+0085 is not whitespace");
    assert_eq!(NoteText::of(b" \xff\n"), text("\u{fffd}"));
    assert_eq!(NoteText::of("\u{feff} \n".as_bytes()), NoteText::default());
    assert_eq!(NoteText::of(b""), NoteText::default());
  }

  #[test]
  fn the_byte_bound_measures_the_note_as_it_is_stored() {
    let limit = RESOURCE_BOUNDS.iter().find(|(name, _)| *name == "noteContainerBytes").unwrap().1 as usize;
    let mut note = b"x".to_vec();
    note.resize(limit, b'\n');
    assert_eq!(NoteText::of(&note), text("x"));
    note.push(b'\n');
    assert_eq!(NoteText::of(&note), NoteText::Oversize);
    // Decoding makes each of these three bytes.
    let NoteText::Text(decoded) = NoteText::of(&vec![0xff; limit]) else { panic!("the note is at the bound") };
    assert_eq!(decoded.len(), 3 * limit);
  }
}
