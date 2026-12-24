import { useMemo, useState } from "react";

import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { desktopInvoke } from "../lib/ipc";
import { listPto, type EntryDraft, type PtoData } from "../lib/availabilityPto";
import {
  planChoiceDetails,
  type Assignment,
  type PlanChoice,
} from "../lib/schedules";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";

import { ownName, periodLabelWithYear, periodOf } from "../year/yearPlan";
import { lastTouchedDate } from "./intervalPreview";

interface Impact extends Pick<
  Assignment,
  | "position_seed_key_snapshot"
  | "position_name_snapshot"
  | "position_display_snapshot"
  | "coverage_required_count_snapshot"
  | "coverage_slot_index_snapshot"
> {
  schedule_id: string;
  id: string;
  actual_start_datetime: string;
  actual_end_datetime: string;
  locked: boolean;
  replacements: {
    count: number;
    shared: number;
    preview: { employee_id: string; review: boolean; shared: boolean }[];
  } | null;
}

interface ImpactReview {
  shifts: Impact[];
  plans: PlanChoice[];
}

export function useImpact(
  data: EntryDraft,
  canReview: boolean,
  coworkerCount: number | undefined,
  editedId: string | null,
) {
  const pto =
    "status" in data &&
    canReview &&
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
  // Replacement analysis reads each affected roster. Wait for date/time
  // edits to settle and reuse the review when only the approval status changes.
  const query = useCommandQuery(
    request
      ? JSON.stringify([
          editedId,
          request.employee_id,
          request.start_date,
          request.end_date,
          request.is_full_day,
          request.start_time,
          request.end_time,
        ])
      : null,
    () => desktopInvoke<ImpactReview>("get_pto_impact", { request, editedId }),
    200,
  );
  const plans = query.currentData?.plans;
  const labels = useMemo(() => {
    const labels = new Map<string, string>();
    if (!plans) return labels;
    const details = planChoiceDetails(plans);
    for (const plan of plans) {
      labels.set(
        plan.id,
        [
          ownName(plan),
          periodLabelWithYear(periodOf(plan)),
          plan.status === "draft" ? "Draft" : "Final",
          details.get(plan.id),
        ]
          .filter(Boolean)
          .join(" · "),
      );
    }
    return labels;
  }, [plans]);
  // Reuse the timeline count when possible. Otherwise load just the
  // dates touched by the draft, including the last overnight spill.
  const start = request?.start_date ?? null;
  const end = request ? lastTouchedDate(request) : null;
  const approved = useCommandQuery(
    request && coworkerCount === undefined
      ? JSON.stringify([start, end])
      : null,
    () =>
      listPto(
        {
          omit_notes: true,
          employee_id: null,
          filter: "active",
          start_date: start,
          end_date: end,
        },
        "approved",
      ),
    200,
  );
  useOtherScreenChanges(() => {
    query.reload();
    approved.reload();
  });
  // An unfinished form has nothing to check. Its required fields hold the save.
  const waiting =
    request?.status === "approved" &&
    (query.currentData === null ||
      (coworkerCount === undefined && approved.currentData === null));
  return {
    query,
    labels,
    approved,
    coworkerCount,
    visible: !!request,
    /** An approval can't be saved until its impact is known. */
    waiting,
    /** False once a check fails, while the save still waits for a retry. */
    checking: waiting && (query.loading || approved.loading),
  };
}

export function useRecurrence(data: EntryDraft, creating: boolean) {
  const [repeat, setRepeat] = useState(false);
  const [days, setDays] = useState<number[]>([]);
  const [skip, setSkip] = useState(() => new Set<string>());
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
  const selected = useMemo(
    () =>
      active ? (matches?.filter((date) => !skip.has(date)) ?? []) : undefined,
    [active, matches, skip],
  );
  return { active, days, matches, skip, selected, setRepeat, setDays, setSkip };
}
