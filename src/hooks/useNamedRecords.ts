import { useMemo } from "react";
import {
  matchesFilter,
  type RecordFilter,
  type RecordStatus,
} from "../lib/records";
import { textSearchKey } from "../lib/text";

/** Index each name and display label once per load. Preserve source order
 * and distinguish a pending read from a list with no matching records. */
export function useNamedRecords<
  T extends RecordStatus & {
    name: string;
    display_label: string | null;
  },
>(records: readonly T[] | null, filter: RecordFilter, search: string) {
  const index = useMemo(
    () =>
      records?.map((row) => ({
        row,
        name: textSearchKey(row.name),
        label: textSearchKey(row.display_label ?? ""),
      })),
    [records],
  );
  const query = textSearchKey(search.trim());
  return useMemo(
    () =>
      index
        ?.filter(
          ({ row, name, label }) =>
            matchesFilter(row, filter) &&
            (!query || name.includes(query) || label.includes(query)),
        )
        .map(({ row }) => row) ?? null,
    [index, filter, query],
  );
}
