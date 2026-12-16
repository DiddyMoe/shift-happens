/** Match the desktop's stable_text_order_key, including per-character case folding. */
export function textSearchKey(value: string) {
  return Array.from(value.normalize("NFC"), (c) => c.toLowerCase())
    .join("")
    .normalize("NFC");
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "1 shift", "3 shifts"; pass `many` for irregular plurals. */
export function plural(count: number, one: string, many = one + "s") {
  return `${count} ${count === 1 ? one : many}`;
}

// HTML maxlength counts UTF-16 code units. Rust counts Unicode scalars after trimming.
export function nameError(value: string, field: string) {
  const text = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  if (!text) return field + " is required.";
  if (text.length > 240 || (text.length > 120 && Array.from(text).length > 120))
    return field + " must be 120 characters or fewer.";
  if (/[\p{Cc}\u2028\u2029]/u.test(text))
    return field + " cannot contain line breaks or control characters.";
  return "";
}

export function notesError(value: string | null) {
  const text = value?.trim() ?? "";
  return text.length > 4000 && Array.from(text).length > 4000
    ? "Shorten notes to 4,000 characters."
    : "";
}
