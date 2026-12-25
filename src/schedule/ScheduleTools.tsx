import { lazy, Suspense, type ReactNode } from "react";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useAnnouncement } from "../lib/announce";
import { listSchedules, type Schedule } from "../lib/schedules";
import { ReviewDialog } from "./ReviewDialog";

const CompareDrafts = lazy(() =>
  import("./CompareDrafts").then((m) => ({ default: m.CompareDrafts })),
);
const CopyWeek = lazy(() =>
  import("./CopyWeek").then((m) => ({ default: m.CopyWeek })),
);
const ImportSchedule = lazy(() =>
  import("./ImportSchedule").then((m) => ({ default: m.ImportSchedule })),
);

export type ScheduleTool = "import" | "copy" | "compare";

/** The tools that work on more than the open schedule, each in a dialog. */
export function ScheduleTools({
  tool,
  openId,
  onCreated,
  onChanged,
  onClose,
}: {
  tool: ScheduleTool;
  /** The schedule open behind the dialog. */
  openId?: string | undefined;
  onChanged: (id: string) => void;
  /** A draft was added, and its page opens next. */
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  let content: ReactNode;
  switch (tool) {
    case "import":
      content = <ImportSchedule onCreated={onCreated} onClose={onClose} />;
      break;
    case "copy":
      content = (
        <WithSchedules title="Copy a week" filter="all" onClose={onClose}>
          {(plans) => (
            <CopyWeek
              plans={plans}
              openId={openId}
              onCreated={onCreated}
              onClose={onClose}
            />
          )}
        </WithSchedules>
      );
      break;
    case "compare":
      content = (
        <WithSchedules title="Compare drafts" filter="draft" onClose={onClose}>
          {(plans) => (
            <CompareDrafts
              onChanged={onChanged}
              plans={plans}
              openId={openId}
              onClose={onClose}
            />
          )}
        </WithSchedules>
      );
      break;
  }
  return <Suspense fallback={null}>{content}</Suspense>;
}

function WithSchedules({
  title,
  filter,
  onClose,
  children,
}: {
  title: string;
  filter: "all" | "draft";
  onClose: () => void;
  children: (plans: readonly Schedule[]) => ReactNode;
}) {
  const plans = useCommandQuery(filter, () => listSchedules(filter));
  // Copying keeps the choices made so far; its preview is checked again.
  useOtherScreenChanges(() => {
    if (filter === "draft") plans.reload();
  });
  const { data, error } = plans;
  useAnnouncement(!data && !error ? "Loading schedules…" : null);
  // A later read keeps the dialog open, with what was chosen in it.
  if (data) return children(data);
  return (
    <ReviewDialog title={title} onClose={onClose}>
      {error ? (
        <LoadError message={error} onRetry={plans.reload} />
      ) : (
        <p>Loading schedules…</p>
      )}
    </ReviewDialog>
  );
}
