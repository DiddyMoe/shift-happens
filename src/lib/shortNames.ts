import { staffNameKey } from "./staffLabels";

/** What to call each person in a sentence: the first word of the name shown
 * elsewhere, or the whole name when two people share that word. Pass staff
 * whose display names `staffLabels` already told apart. */
export function shortNames(
  staff: readonly { readonly id: string; readonly display_name: string }[],
): ReadonlyMap<string, string> {
  const first = staff.map((e) => e.display_name.trim().split(/\s+/u)[0] ?? "");
  const uses = new Map<string, number>();
  for (const word of first) {
    const key = staffNameKey(word);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return new Map(
    staff.map((e, i) => {
      const word = first[i]!;
      // "Dr. Ruiz" and "Ruiz, Ana" don't start with what people are called.
      const usable = !/[.,]$/u.test(word) && uses.get(staffNameKey(word)) === 1;
      return [e.id, usable ? word : e.display_name];
    }),
  );
}
