import { useMemo, useState } from "react";

import { useCommandQuery } from "../hooks/useCommandQuery";
import { desktopInvoke } from "../lib/ipc";
import type { EntryDraft, PtoData } from "../lib/availabilityPto";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";

interface Impact {
  schedule_id: string;
  schedule_name: string;
  id: string;
  position: string;
  status: "draft" | "final";
  actual_start_datetime: string;
  actual_end_datetime: string;
}

export function useImpact(data: EntryDraft, archived: boolean) {
  const pto =
    "status" in data &&
    !archived &&
    data.active_status === "active" &&
    (data.status === "approved" || data.status === "requested")
      ? data
      : null;
  const ready =
    pto &&
    pto.employee_id &&
    pto.start_date &&
    pto.end_date &&
    pto.start_date <= pto.end_date &&
    (pto.is_full_day ||
      (pto.start_time && pto.end_time && pto.start_time !== pto.end_time));
  const request = ready ? ({ ...pto, notes: null } as PtoData) : null;
  const query = useCommandQuery(request ? JSON.stringify(request) : null, () =>
    desktopInvoke<Impact[]>("get_pto_impact", { request }),
  );
  return {
    query,
    visible: !!request,
    waiting:
      pto?.status === "approved" &&
      (!request || query.loading || !!query.error || query.stale),
  };
}

export function useRecurrence(data: EntryDraft, creating: boolean) {
  const [repeat, setRepeat] = useState(false);
  const [days, setDays] = useState<number[]>([]);
  const [skip, setSkip] = useState<string[]>([]);
  const active = repeat && creating && "entry_type" in data;
  const { start_date: start, end_date: end } = data;
  const matches = useMemo(() => {
    if (!active) return [];
    const from = parseLocalDate(start),
      to = parseLocalDate(end);
    if (!from.ok || !to.ok || start > end) return [];
    const span = localDateOrdinal(to.value) - localDateOrdinal(from.value);
    if (span >= 370) return null;
    const dates: string[] = [];
    for (let i = 0; i <= span; i++) {
      const date = addLocalDays(from.value, i);
      if (date.ok && days.includes(localWeekday(date.value)))
        dates.push(formatLocalDate(date.value));
    }
    return dates;
  }, [active, start, end, days]);
  const selected = active
    ? (matches?.filter((date) => !skip.includes(date)) ?? [])
    : undefined;
  return { active, days, matches, skip, selected, setRepeat, setDays, setSkip };
}
