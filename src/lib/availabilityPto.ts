import {
  type ActiveStatus,
  type RecordFilter,
  revisionRequest,
  type RecordMetadata,
} from "./records";
import { desktopInvoke, readCommandResult, type CommandResult } from "./ipc";

export type AvailabilityType =
  "available" | "unavailable" | "preferred" | "hard_block";
export type PtoStatus = "requested" | "approved" | "denied" | "canceled";
export interface EntryData {
  employee_id: string;
  start_date: string;
  end_date: string;
  is_full_day: boolean;
  start_time: string | null;
  end_time: string | null;
  active_status: ActiveStatus;
  notes: string | null;
}
export interface AvailabilityData extends EntryData {
  entry_type: AvailabilityType;
}
export interface PtoData extends EntryData {
  status: PtoStatus;
}
export type EntryMetadata = RecordMetadata;
export type AvailabilityEntry = AvailabilityData &
  EntryMetadata & { readonly series_id: string | null };
export type Occurrence = Pick<
  AvailabilityEntry,
  "id" | "revision" | "start_date"
>;
export const previewSeries = (row: EntryMetadata) =>
  desktopInvoke<readonly Occurrence[]>("preview_availability_series", {
    request: revisionRequest(row),
  });
export type PtoEntry = PtoData & EntryMetadata;
export type Entry = AvailabilityEntry | PtoEntry;
type UpcomingEntry = Pick<
  Entry,
  "id" | "start_date" | "end_date" | "start_time" | "end_time"
> & { total: number } & (
    | { status: null; entry_type: AvailabilityType }
    | { status: PtoStatus; entry_type: null }
  );
export const upcomingEntries = (employeeId: string, today: string) =>
  desktopInvoke<readonly UpcomingEntry[]>("upcoming_entries", {
    employeeId,
    today,
  });
export type EntryDraft = AvailabilityData | PtoData;
export interface EntryFilters {
  employee_id: string | null;
  filter: RecordFilter;
  start_date: string | null;
  end_date: string | null;
}
export const availabilityLabels: Record<AvailabilityType, string> = {
  available: "Available",
  preferred: "Preferred",
  unavailable: "Unavailable",
  hard_block: "Hard block",
};
export const ptoLabels: Record<PtoStatus, string> = {
  requested: "Requested",
  approved: "Approved",
  denied: "Denied",
  canceled: "Canceled",
};
// Tags follow the Availability Timeline: ok supplies coverage, plain is a soft
// preference, warn is requested PTO, block marks unavailable or hard block,
// danger is reserved for approved PTO, and muted has no scheduling effect.
export const entryTagClass: Record<AvailabilityType | PtoStatus, string> = {
  available: "tag tag-ok",
  preferred: "tag",
  unavailable: "tag tag-block",
  hard_block: "tag tag-block",
  requested: "tag tag-warn",
  approved: "tag tag-danger",
  denied: "tag tag-muted",
  canceled: "tag tag-muted",
};
export function entryData(row: Entry): EntryDraft {
  const data: EntryData = {
    employee_id: row.employee_id,
    start_date: row.start_date,
    end_date: row.end_date,
    is_full_day: row.is_full_day,
    start_time: row.start_time,
    end_time: row.end_time,
    active_status: row.active_status,
    notes: row.notes,
  };
  return "entry_type" in row
    ? { ...data, entry_type: row.entry_type }
    : { ...data, status: row.status };
}
type EntryPage = { offset: number; limit: number };
// Read-only overlays and overlap counts don't need the editor's notes.
type EntryRead = EntryFilters & { omit_notes?: true };
export const listAvailability = (
  filters: EntryRead,
  entryType: AvailabilityType | null,
  page?: EntryPage,
) =>
  desktopInvoke<readonly AvailabilityEntry[]>("list_availability_entries", {
    request: { ...filters, entry_type: entryType, page },
  });
export const listPto = (
  filters: EntryRead & { scheduling_only?: boolean },
  status: PtoStatus | null,
  page?: EntryPage,
) =>
  desktopInvoke<readonly PtoEntry[]>("list_pto_entries", {
    request: { ...filters, status, page },
  });
/** Both the timeline and the board use the scheduling subset of PTO. */
export async function loadSchedulingEntries(filters: EntryRead) {
  const [availability, pto] = await Promise.all([
    listAvailability(filters, null),
    listPto({ ...filters, scheduling_only: true }, null),
  ]);
  return {
    availability: readCommandResult(availability),
    pto: readCommandResult(pto),
  };
}

export const getAvailability = (id: string) =>
  desktopInvoke<AvailabilityEntry>("get_availability_entry", {
    request: { id },
  });
export const getPto = (id: string) =>
  desktopInvoke<PtoEntry>("get_pto_entry", { request: { id } });
export const createAvailability = (entry: AvailabilityData) =>
  desktopInvoke<AvailabilityEntry>("create_availability_entry", {
    request: { entry },
  });
export const createPto = (entry: PtoData) =>
  desktopInvoke<PtoEntry>("create_pto_entry", { request: { entry } });
export const updateAvailability = (
  row: EntryMetadata,
  entry: AvailabilityData,
  following?: readonly Occurrence[],
) =>
  desktopInvoke<AvailabilityEntry>("update_availability_entry", {
    request: { ...revisionRequest(row), entry, following },
  });
export const updatePto = (row: EntryMetadata, entry: PtoData) =>
  desktopInvoke<PtoEntry>("update_pto_entry", {
    request: { ...revisionRequest(row), entry },
  });
export const archiveAvailability = (row: EntryMetadata) =>
  desktopInvoke<AvailabilityEntry>("archive_availability_entry", {
    request: revisionRequest(row),
  });
export const archivePto = (row: EntryMetadata) =>
  desktopInvoke<PtoEntry>("archive_pto_entry", {
    request: revisionRequest(row),
  });

/** Creates or updates an availability or PTO entry, whichever `data` is. */
export function saveEntry(
  row: Entry | null,
  data: EntryDraft,
  dates?: readonly string[],
  following?: readonly Occurrence[],
): Promise<CommandResult<Entry>> {
  if ("entry_type" in data && !row && dates)
    return desktopInvoke<AvailabilityEntry>("create_availability_series", {
      request: { entry: data, dates },
    });
  if ("entry_type" in data)
    return row
      ? updateAvailability(row, data, following)
      : createAvailability(data);
  return row ? updatePto(row, data) : createPto(data);
}
export const archiveEntry = (row: Entry): Promise<CommandResult<Entry>> =>
  "entry_type" in row ? archiveAvailability(row) : archivePto(row);
export const getEntry = (row: Entry): Promise<CommandResult<Entry>> =>
  "entry_type" in row ? getAvailability(row.id) : getPto(row.id);
