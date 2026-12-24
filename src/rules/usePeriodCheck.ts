import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  desktopInvoke,
  readCommandResult,
  type SettingValue,
} from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { validateSchedule, type ValidationResult } from "../lib/validation";
import { periodCheck } from "./effects";
import type { RuleKey } from "./ruleDrafts";

export interface RuleChange {
  readonly key: RuleKey;
  readonly value: SettingValue | null;
}

/**
 * Who goes over or under their hours in the schedule, with the saved rules
 * and as if `changes` were saved. Hours by week and pay period have too many
 * exceptions to count a second time here, so the app's own check does both.
 */
export function usePeriodCheck(
  schedule: Schedule | null,
  /** Changes when a saved rule does. */
  rules: string,
  changes: readonly RuleChange[],
) {
  const base = schedule ? `${schedule.id}:${schedule.revision}:${rules}` : null;
  const saved = useAsyncQuery(base, async () =>
    periodCheck(readCommandResult(await validateSchedule(schedule!.id))),
  );
  const changed = useAsyncQuery(
    base && changes.length ? `${base}:${JSON.stringify(changes)}` : null,
    async () =>
      periodCheck(
        readCommandResult(
          await desktopInvoke<ValidationResult>("preview_rule_changes", {
            request: { id: schedule!.id, changes },
          }),
        ),
      ),
    250,
  );
  useOtherScreenChanges(saved.reload);
  return { saved, changed: changes.length ? changed : saved };
}
