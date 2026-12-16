use crate::error::{AppError, AppResult, ErrorCode};
use std::borrow::Cow;
use unicode_normalization::UnicodeNormalization;

pub const NAME_SCALAR_LIMIT: usize = 120;
pub const NOTES_SCALAR_LIMIT: usize = 4_000;

pub fn normalize_required_text(value: &str) -> AppResult<String> {
    trimmed_required_text(value).map(str::to_owned)
}

pub fn normalize_optional_label(value: Option<String>) -> AppResult<Option<String>> {
    value
        .filter(|v| !v.trim().is_empty())
        .map(|v| normalize_required_text(&v))
        .transpose()
}

pub(crate) fn trimmed_required_text(value: &str) -> AppResult<&str> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > NAME_SCALAR_LIMIT
        || value
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return Err(AppError::new(
            ErrorCode::InvalidText,
            "Enter 1–120 characters without line breaks or controls.",
        ));
    }
    Ok(value)
}

fn normalized_notes(value: &str) -> AppResult<Cow<'_, str>> {
    let value = value.trim();
    let value = if value.contains('\r') {
        Cow::Owned(value.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(value)
    };
    if value.chars().count() > NOTES_SCALAR_LIMIT
        || value
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(AppError::new(
            ErrorCode::InvalidText,
            "Notes may contain up to 4,000 characters, with tabs and line breaks.",
        ));
    }
    Ok(value)
}

pub fn normalize_notes(value: &str) -> AppResult<String> {
    normalized_notes(value).map(Cow::into_owned)
}

/// Check a stored note without copying its contents on every schedule read.
pub(crate) fn canonical_notes(notes: Option<&str>) -> AppResult<bool> {
    match notes {
        Some(value) => Ok(!value.is_empty() && normalized_notes(value)? == value),
        None => Ok(true),
    }
}

pub fn normalize_optional_notes(notes: Option<String>) -> AppResult<Option<String>> {
    optional_notes(notes.as_deref())
}

pub(crate) fn optional_notes(notes: Option<&str>) -> AppResult<Option<String>> {
    Ok(notes
        .map(normalize_notes)
        .transpose()?
        .filter(|v| !v.is_empty()))
}

pub fn stable_text_order_key(value: &str) -> String {
    value
        .nfc()
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .nfc()
        .collect()
}

/// The key two names share when only their case or spacing differs.
pub(crate) fn name_key(name: &str) -> String {
    stable_text_order_key(&name.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// A blank query leaves the list unfiltered. Nonblank queries share the
/// validation and Unicode ordering used for stored record names.
pub(crate) fn search_key(search: Option<&str>) -> AppResult<Option<String>> {
    search
        .filter(|value| !value.trim().is_empty())
        .map(trimmed_required_text)
        .transpose()
        .map(|value| value.map(stable_text_order_key))
}

pub fn compare_text_with_ids(
    left: &str,
    left_id: &str,
    right: &str,
    right_id: &str,
) -> std::cmp::Ordering {
    stable_text_order_key(left)
        .cmp(&stable_text_order_key(right))
        .then_with(|| left_id.cmp(right_id))
}
