/** Match the desktop's stable_text_order_key, including per-character case folding. */
export function textSearchKey(value: string) {
  return Array.from(value.normalize("NFC"), (c) => c.toLowerCase())
    .join("")
    .normalize("NFC");
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// HTML maxlength counts UTF-16 code units. Rust counts Unicode scalars after trimming.
export function notesError(value: string | null) {
  const text = value?.trim() ?? "";
  return text.length > 4000 && Array.from(text).length > 4000
    ? "Shorten notes to 4,000 characters."
    : "";
}
