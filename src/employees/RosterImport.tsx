import { useRef, useState } from "react";
import { useModalDialog } from "../hooks/useModalDialog";
import { trapDialogFocus } from "../lib/dialogFocus";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";

const headers = [
  "First name",
  "Last name",
  "Display name",
  "Employment type",
  "Holiday group",
];
const template =
  "data:text/csv;charset=utf-8," +
  encodeURIComponent(headers.join(",") + "\r\n");
interface Row {
  row: number;
  cells: string[];
  error: string | null;
  duplicate: boolean;
}
type Decision = "skip" | "add" | "";

// Roster fields are single-line text. Respect quoted commas and doubled quotes
// while keeping the spreadsheet's original row numbers in any error.
function parseSheet(text: string) {
  if (text.length > 2_000_000) throw new Error("Use a roster under 2 MB.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  if (lines.at(-1) === "") lines.pop();
  const delimiter = lines[0]?.includes("\t") ? "\t" : ",";
  return lines.map((line, index) => {
    const cells: string[] = [];
    let value = "",
      quoted = false,
      closed = false;
    const invalid = () =>
      new Error(`Check quotation marks or line breaks on row ${index + 1}.`);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch !== '"') value += ch;
        else if (line[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (ch === delimiter) {
        cells.push(value);
        value = "";
        closed = false;
      } else if (ch === '"' && !value && !closed) quoted = true;
      else if (closed || ch === '"') throw invalid();
      else value += ch;
    }
    if (quoted) throw invalid();
    cells.push(value);
    return cells;
  });
}

export function RosterImport({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (n: number) => void;
}) {
  const dialog = useModalDialog();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [choices, setChoices] = useState<Record<number, Decision>>({});
  const decision = (r: Row): Decision =>
    choices[r.row] ?? (r.error ? "skip" : r.duplicate ? "" : "add");
  const selected = rows?.filter((r) => decision(r) === "add") ?? [];
  const undecided = rows?.some((r) => !decision(r));
  async function preview() {
    setBusy(true);
    setError("");
    try {
      if (file && file.size > 2_000_000)
        throw new Error("Choose a file under 2 MB.");
      const request =
        file && /\.xlsx$/i.test(file.name)
          ? { workbook: Array.from(new Uint8Array(await file.arrayBuffer())) }
          : {
              rows: parseSheet(
                file
                  ? new TextDecoder("utf-8", { fatal: true }).decode(
                      await file.arrayBuffer(),
                    )
                  : text,
              ),
            };
      const data = readCommandResult(
        await desktopInvoke<Row[]>("preview_employee_import", { request }),
      );
      setChoices({});
      setRows(data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!selected.length || undecided || busy) return;
    setBusy(true);
    setError("");
    try {
      const request = selected.map((r) => ({
        cells: r.cells,
        allow_duplicate: r.duplicate && choices[r.row] === "add",
      }));
      onSaved(
        readCommandResult(
          await desktopInvoke<number>("create_employee_batch", { request }),
        ),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="dialog dialog-wide roster-import"
      aria-labelledby="import-title"
      onKeyDown={trapDialogFocus}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="import-title">
        {rows ? "Review employees" : "Import employees"}
      </h2>
      {rows ? (
        <>
          <p>
            New profiles use active status and the standard employment defaults.
            No existing profiles will be changed.
          </p>
          <p className="field-help">
            Matches include archived profiles and earlier rows with the same
            full or display name. Choose whether to skip or add each match as a
            separate person.
          </p>
          <div className="import-scroll">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Employee</th>
                  <th>Type / group</th>
                  <th>Review</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.row}>
                    <th scope="row">{r.row}</th>
                    <td>
                      {r.cells[0]} {r.cells[1]}
                      {r.cells[2]?.trim() && <small>{r.cells[2]}</small>}
                    </td>
                    <td>
                      {r.cells[3]} · {r.cells[4] || "None"}
                    </td>
                    <td>
                      {r.error ? (
                        <span role="note">{r.error}</span>
                      ) : r.duplicate ? (
                        <span className="tag tag-warn">Name match</span>
                      ) : (
                        "New"
                      )}
                    </td>
                    <td>
                      {r.error ? (
                        "Skipped"
                      ) : (
                        <select
                          disabled={busy}
                          aria-label={`Action for row ${r.row}`}
                          value={decision(r)}
                          onChange={(e) =>
                            setChoices({
                              ...choices,
                              [r.row]: e.target.value as Decision,
                            })
                          }
                        >
                          {r.duplicate && <option value="">Choose…</option>}
                          <option value="skip">Skip</option>
                          <option value="add">
                            {r.duplicate ? "Add separately" : "Add"}
                          </option>
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p role="status">
            {selected.length} to add ·{" "}
            {rows.filter((r) => decision(r) === "skip").length} skipped ·{" "}
            {rows.filter((r) => r.error).length} invalid
            {undecided ? " · Decide each name match to continue" : ""}
          </p>
        </>
      ) : (
        <>
          <p>
            Choose an XLSX workbook (first sheet), UTF-8 CSV or TSV, or paste
            cells including the header. Up to 1,000 employees and 2 MB. Files
            stay on this computer.
          </p>
          <a download="shift-happens-employees.csv" href={template}>
            Download CSV template
          </a>
          <p className="field-help">
            Use Full-time, Part-time or PRN. Leave the display name blank to use
            the full name. Holiday group accepts A, B or None.
          </p>
          <label>
            Template header · select to copy
            <input
              readOnly
              value={headers.join("\t")}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <label>
            Roster file
            <input
              type="file"
              disabled={busy}
              ref={input}
              accept=".xlsx,.csv,.tsv"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setError("");
              }}
            />
          </label>
          {file ? (
            <button
              className="btn btn-sm"
              type="button"
              disabled={busy}
              onClick={() => {
                if (input.current) input.current.value = "";
                setFile(null);
              }}
            >
              Use pasted cells instead
            </button>
          ) : (
            <label>
              Paste spreadsheet cells
              <textarea
                disabled={busy}
                value={text}
                rows={5}
                placeholder={headers.join(",")}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {rows ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setRows(null);
                setError("");
                setFile(null);
              }}
            >
              Back to source
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !selected.length || undecided}
              onClick={() => void commit()}
            >
              {busy
                ? "Importing…"
                : `Import ${selected.length} ${selected.length === 1 ? "employee" : "employees"}`}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || (!text.trim() && !file)}
            onClick={() => void preview()}
          >
            {busy ? "Reading…" : "Preview roster"}
          </button>
        )}
      </div>
    </dialog>
  );
}
