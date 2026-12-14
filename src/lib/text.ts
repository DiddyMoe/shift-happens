/** Match the desktop's stable_text_order_key, including per-character case folding. */
export function textSearchKey(value: string) {
  return Array.from(value.normalize("NFC"), (c) => c.toLowerCase())
    .join("")
    .normalize("NFC");
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
