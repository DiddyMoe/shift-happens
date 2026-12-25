import { useRef, useState } from "react";
import { Confirmation } from "../RecordControls";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import {
  chooseIcsDestination,
  downloadTextFallback,
  exportScheduleIcs,
  type TextExportFile,
} from "../lib/calendarExport";
import { describeWarnings } from "../lib/errors";
import { errorText } from "../lib/recordFeedback";

/** Keep the exported events fixed while a destination or overwrite is chosen. */
export function useCalendarSave() {
  const file = useFileSave<TextExportFile>("Export");
  const preparing = useRef(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState("");
  const [download, setDownload] = useState("");
  const saving = building || file.busy;
  const saveError =
    error || file.failure?.message || (!file.file && file.notice) || "";
  const saveNote =
    download ||
    (file.file
      ? ["Calendar file saved.", describeWarnings(file.warnings)]
          .filter(Boolean)
          .join(" ")
      : "");
  useAnnouncement(saveError || saveNote || null);

  function clearResult() {
    file.clearResult();
    setError("");
    setDownload("");
  }

  async function saveCalendar(filename: string, build: () => Promise<string>) {
    if (preparing.current || file.busy || file.confirmation) return;
    preparing.current = true;
    clearResult();
    setBuilding(true);
    try {
      const content = await build();
      if (
        downloadTextFallback(filename, content, "text/calendar;charset=utf-8")
      ) {
        setDownload(`Downloaded ${filename}`);
        return;
      }
      await file.start(
        () => chooseIcsDestination(filename),
        (path, token) => exportScheduleIcs(path, content, token),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      preparing.current = false;
      setBuilding(false);
    }
  }

  const confirmation = file.confirmation && (
    <Confirmation
      title="Replace this existing calendar file?"
      confirmLabel="Replace .ics file"
      danger
      busy={saving}
      onConfirm={() => void file.confirm()}
      onCancel={file.cancel}
    >
      <p className="literal">{file.confirmation.destination_path}</p>
    </Confirmation>
  );
  return {
    saving,
    saveCalendar,
    saveError,
    saveNote,
    savedPath: file.file?.destination_path,
    clearResult,
    confirmation,
  };
}
