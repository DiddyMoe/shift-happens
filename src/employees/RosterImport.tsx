import { useDialogDraft } from "../hooks/useWindowDraft";
import { DirtySwitchDialog } from "../RecordControls";
import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { CopyButton } from "../components/CopyPath";
import { ModalDialog } from "../components/ModalDialog";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { formatFileSize } from "../lib/fileDetails";
import { staffNameKey } from "../lib/staffLabels";
import { nameError } from "../lib/text";
import { errorText } from "../lib/recordFeedback";
import { useAnnouncement } from "../lib/announce";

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
interface ImportPreview {
  rows: Row[];
  active_employees: number;
  scheduling_limit: number;
}
type Decision = "skip" | "add" | "";
type ReviewFilter = "all" | "add" | "matches" | "invalid" | "skipped";

function formatTypeAndGroup(cells: readonly string[]) {
  const empType = cells[3]?.trim() ?? "";
  const group = cells[4]?.trim() ?? "";
  if (!empType && !group) return "—";
  if (empType && !group) return `${empType} · None`;
  if (!empType && group) return `Group ${group}`;
  return `${empType} · ${group}`;
}

async function readFile(file: File) {
  try {
    return await file.arrayBuffer();
  } catch {
    throw new Error(
      "Couldn't read this file. If it changed since you chose it, choose it again.",
    );
  }
}
function decodeText(bytes: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      "This file isn't UTF-8 text. In Excel, save it as CSV UTF-8 or XLSX, then choose it again.",
    );
  }
}

// Roster fields are single-line text. Respect quoted commas and doubled quotes
// while keeping the spreadsheet's original row numbers in any error.
function parseSheet(text: string) {
  if (
    text.length > 2_000_000 ||
    new TextEncoder().encode(text).length > 2_000_000
  )
    throw new Error("Use a roster up to 2 MB.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  // Excel can use a semicolon as the regional list separator. Detect it
  // from the fixed header so punctuation in a person's name has no effect.
  const header = lines[0] ?? "";
  const delimiter = header.includes("\t")
    ? "\t"
    : header.includes(";")
      ? ";"
      : ",";
  // Excel saves formatted but empty rows below the list as delimiters only.
  // They are not people, so they don't count toward the limit.
  while (lines.at(-1)?.replaceAll(delimiter, "").trim() === "") lines.pop();
  if (lines.length > 1001)
    throw new Error("Import up to 1,000 people at a time.");
  // Pasted cells hold quotation marks as typed: Excel adds its own only around
  // a cell with a tab or line break.
  const tabbed = delimiter === "\t";
  return lines.map((line, index) => {
    const cells: string[] = [];
    // Preserve the first nonblank extra value for Rust's column checks.
    function endCell() {
      if (
        cells.length < headers.length ||
        (cells.length === headers.length && value.trim())
      )
        cells.push(value);
    }
    let value = "",
      start = 0,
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
        endCell();
        value = "";
        start = i + 1;
        closed = false;
      } else if (ch === '"' && !value && !closed) quoted = true;
      else if (tabbed && closed) {
        // The cell goes on after its closing mark, as in "Bob" Smith, so the
        // marks are part of the text.
        value = line.slice(start).split("\t", 1)[0]!;
        i = start + value.length - 1;
        closed = false;
      } else if (closed || (ch === '"' && !tabbed)) throw invalid();
      else value += ch;
    }
    if (quoted) throw invalid();
    endCell();
    // Like XLSX, ignore empty columns after the last named header.
    if (index === 0) while (cells.at(-1)?.trim() === "") cells.pop();
    return cells;
  });
}

const ImportRow = memo(function ImportRow({
  row: r,
  busy,
  decision,
  label,
  editedCells,
  conflict,
  onEditCell,
  onDecide,
  setLabels,
}: {
  row: Row;
  busy: boolean;
  decision: Decision;
  label: string | undefined;
  editedCells: readonly string[] | undefined;
  conflict: string | undefined;
  onEditCell: (row: number, col: number, value: string) => void;
  onDecide: (row: number, choice: Decision, pressed: HTMLButtonElement) => void;
  setLabels: Dispatch<SetStateAction<Record<number, string>>>;
}) {
  useAnnouncement(conflict);
  const cells = editedCells ?? r.cells;
  return (
    <tr className={r.error ? "is-roster-invalid" : undefined}>
      <th scope="row">{r.row}</th>
      <td>
        {r.error ? (
          <div className="roster-inline-fix-names">
            <input
              aria-label={`First name for row ${r.row}`}
              placeholder="First name"
              disabled={busy}
              value={cells[0] ?? ""}
              onChange={(e) => onEditCell(r.row, 0, e.target.value)}
            />
            <input
              aria-label={`Last name for row ${r.row}`}
              placeholder="Last name"
              disabled={busy}
              value={cells[1] ?? ""}
              onChange={(e) => onEditCell(r.row, 1, e.target.value)}
            />
          </div>
        ) : (
          <>
            {cells[0]} {cells[1]}
            {r.duplicate && decision === "add" ? (
              <label className="roster-inline-label">
                Display name
                <input
                  aria-label={`Display name for row ${r.row}`}
                  disabled={busy}
                  aria-invalid={!!conflict}
                  aria-describedby={
                    conflict ? "name-conflict-" + r.row : undefined
                  }
                  value={label ?? cells[2] ?? ""}
                  placeholder={cells[0] + " " + cells[1]}
                  onChange={(e) => {
                    const value = e.target.value;
                    setLabels((current) => ({ ...current, [r.row]: value }));
                  }}
                />
                {conflict && (
                  <small id={"name-conflict-" + r.row}>{conflict}</small>
                )}
              </label>
            ) : (
              cells[2]?.trim() && <small>{cells[2]}</small>
            )}
          </>
        )}
      </td>
      <td>
        {r.error ? (
          <div className="roster-inline-fix-meta">
            <select
              aria-label={`Employment type for row ${r.row}`}
              disabled={busy}
              value={cells[3]?.trim() ?? ""}
              onChange={(e) => onEditCell(r.row, 3, e.target.value)}
            >
              <option value="">Type…</option>
              <option value="Full-time">Full-time</option>
              <option value="Part-time">Part-time</option>
              <option value="PRN">PRN</option>
            </select>
            <select
              aria-label={`Holiday group for row ${r.row}`}
              disabled={busy}
              value={cells[4]?.trim() ?? ""}
              onChange={(e) => onEditCell(r.row, 4, e.target.value)}
            >
              <option value="None">None</option>
              <option value="A">A</option>
              <option value="B">B</option>
            </select>
          </div>
        ) : (
          formatTypeAndGroup(cells)
        )}
      </td>
      <td>
        {r.error ? (
          <div className="roster-review-error">
            <span className="tag tag-danger">Invalid</span>
            <span role="note">{r.error}</span>
          </div>
        ) : r.duplicate ? (
          <div className="roster-review-match">
            <span className="tag tag-warn">Name match</span>
            <small className="muted">Matches existing or earlier row</small>
          </div>
        ) : (
          <span className="tag tag-ok">New</span>
        )}
      </td>
      <td>
        {r.error ? (
          <span className="muted">
            {editedCells ? "Edited · Re-check" : "Fix left or skip"}
          </span>
        ) : (
          <div
            className="segmented roster-row-seg"
            role="group"
            aria-label={`Action for row ${r.row}`}
          >
            <button
              type="button"
              disabled={busy}
              aria-pressed={decision === "add"}
              onClick={(e) => onDecide(r.row, "add", e.currentTarget)}
            >
              {r.duplicate ? "Add separately" : "Add"}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={decision === "skip"}
              onClick={(e) => onDecide(r.row, "skip", e.currentTarget)}
            >
              Skip
            </button>
          </div>
        )}
      </td>
    </tr>
  );
});

const isNameMatch = (r: Row) => r.duplicate && !r.error;

function displayName(row: Row, label?: string) {
  return label?.trim() || row.cells[0]?.trim() + " " + row.cells[1]?.trim();
}

export function RosterImport({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (n: number) => void;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ImportPreview | null>(null);
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [dragOver, setDragOver] = useState(false);
  const rows = review?.rows;
  const { requestClose, confirmation } = useDialogDraft(
    !!text.trim() || !!file || !!rows,
    "the roster import",
    onClose,
  );
  const [choices, setChoices] = useState<Record<number, Decision>>({});
  const [labels, setLabels] = useState<Record<number, string>>({});
  const [rowEdits, setRowEdits] = useState<Record<number, string[]>>({});
  const hasInlineFixes = Object.keys(rowEdits).length > 0;
  const detectedColumns = useMemo(() => {
    if (!text.trim()) return null;
    try {
      const parsed = parseSheet(text);
      return parsed[0] ?? null;
    } catch {
      return null;
    }
  }, [text]);
  const onEditCell = useCallback(
    (rowNum: number, col: number, value: string) => {
      setRowEdits((prev) => {
        const base = prev[rowNum] ??
          rows?.find((r) => r.row === rowNum)?.cells ?? ["", "", "", "", ""];
        const next = [
          base[0] ?? "",
          base[1] ?? "",
          base[2] ?? "",
          base[3] ?? "",
          base[4] ?? "",
        ];
        next[col] = value;
        return { ...prev, [rowNum]: next };
      });
    },
    [rows],
  );
  async function revalidateInlineEdits() {
    if (!rows || !hasInlineFixes) return;
    setBusy(true);
    setError("");
    try {
      const rebuilt: string[][] = [
        [...headers],
        ...rows.map((r) => {
          const edited = rowEdits[r.row] ?? r.cells;
          return [
            edited[0] ?? "",
            edited[1] ?? "",
            edited[2] ?? "",
            edited[3] ?? "",
            edited[4] ?? "",
          ];
        }),
      ];
      const data = readCommandResult(
        await desktopInvoke<ImportPreview>("preview_employee_import", {
          request: { rows: rebuilt },
        }),
      );
      setRowEdits({});
      setReview(data);
      previousPreview.current = JSON.stringify(data.rows);
      focusAfterRender(() => heading.current, true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const previousPreview = useRef("");
  const heading = useRef<HTMLHeadingElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const tableBody = useRef<HTMLTableSectionElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const dropLabelId = useId();
  const dropHelpId = useId();
  const decision = (r: Row): Decision =>
    choices[r.row] ?? (r.error ? "skip" : r.duplicate ? "" : "add");
  const selected = rows?.filter((r) => decision(r) === "add") ?? [];
  const nameMatches = rows?.filter(isNameMatch) ?? [];
  const invalidRows = rows?.filter((r) => !!r.error) ?? [];
  const skippedRows =
    rows?.filter((r) => !r.error && decision(r) === "skip") ?? [];
  const filteredRows =
    rows?.filter((r) => {
      if (filter === "add") return decision(r) === "add";
      if (filter === "matches") return isNameMatch(r);
      if (filter === "invalid") return !!r.error;
      if (filter === "skipped") return !r.error && decision(r) === "skip";
      return true;
    }) ?? [];
  const projected = (review?.active_employees ?? 0) + selected.length;
  const undecided = rows?.some((r) => !decision(r));
  // An edited match can turn a later "New" row into an unreviewed
  // duplicate. Re-previewing the original file cannot fix that conflict.
  const newNames = useMemo(() => {
    const names = new Map<string, number>();
    for (const r of rows ?? []) {
      if (!r.duplicate && !r.error)
        names.set(staffNameKey(displayName(r, r.cells[2])), r.row);
    }
    return names;
  }, [rows]);
  const conflicts = new Map<number, string>();
  for (const r of selected) {
    if (labels[r.row] === undefined) continue;
    const name = displayName(r, labels[r.row]);
    const error = nameError(name, "Display name");
    if (error) {
      conflicts.set(r.row, error);
      continue;
    }
    const other = newNames.get(staffNameKey(name));
    if (other && other > r.row && choices[other] !== "skip")
      conflicts.set(
        r.row,
        `Row ${other} also uses this name. Change the display name or skip one of the rows.`,
      );
  }
  const canImport =
    selected.length > 0 && !undecided && conflicts.size === 0 && !busy;
  const summary = rows
    ? `${selected.length} to add · ${skippedRows.length} skipped · ${invalidRows.length} invalid${conflicts.size > 0 ? " · Resolve display name errors to continue" : ""}${undecided ? " · Decide each name match to continue" : ""}`
    : "";
  const overLimit =
    review && projected > review.scheduling_limit
      ? `This selection would bring active staff to ${projected.toLocaleString()}. Schedule generation requires ${review.scheduling_limit.toLocaleString()} or fewer. Skip rows or deactivate profiles before generating a schedule.`
      : "";
  useAnnouncement(summary);
  useAnnouncement(overLimit, "assertive");
  useAnnouncement(error, "assertive");
  const decide = useCallback(
    (row: number, choice: Decision, pressed: HTMLButtonElement) => {
      const at = pressed.closest("tr")?.sectionRowIndex ?? 0;
      setChoices((current) => ({ ...current, [row]: choice }));
      // Under "To add" and "Skipped" the row leaves the list. Focus moves to
      // the same choice in the row now in its place, or the one before it.
      focusAfterRender(() => {
        const shown = tableBody.current?.rows;
        const next = shown?.[Math.min(at, shown.length - 1)];
        return (
          next?.querySelector<HTMLElement>("button[aria-pressed='false']") ??
          filters.current?.querySelector<HTMLElement>(
            "button[aria-pressed='true']",
          )
        );
      }, true);
    },
    [focusAfterRender],
  );
  function resolveAllMatches(choice: Decision) {
    setChoices((current) => {
      const next = { ...current };
      for (const r of rows ?? []) if (isNameMatch(r)) next[r.row] = choice;
      return next;
    });
  }
  async function preview() {
    setBusy(true);
    setError("");
    try {
      if (file && file.size > 2_000_000)
        throw new Error("Choose a file under 2 MB.");
      const request =
        file && /\.xlsx$/i.test(file.name)
          ? { workbook: Array.from(new Uint8Array(await readFile(file))) }
          : {
              rows: parseSheet(file ? decodeText(await readFile(file)) : text),
            };
      const data = readCommandResult(
        await desktopInvoke<ImportPreview>("preview_employee_import", {
          request,
        }),
      );
      // Back to source may just be a quick check. Keep the decisions only
      // when both the rows and their current duplicate checks still match.
      const previewKey = JSON.stringify(data.rows);
      if (previousPreview.current !== previewKey) {
        setChoices({});
        setLabels({});
        setFilter("all");
        previousPreview.current = previewKey;
      }
      setReview(data);
      focusAfterRender(() => heading.current, true);
    } catch (e) {
      setError(errorText(e));
      focusAfterRender(() => previewButton.current, true);
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!canImport) return;
    setBusy(true);
    setError("");
    try {
      const request = selected.map((r) => ({
        cells:
          labels[r.row] === undefined
            ? r.cells
            : r.cells.map((cell, i) => (i === 2 ? labels[r.row]! : cell)),
        allow_duplicate: r.duplicate && choices[r.row] === "add",
      }));
      onSaved(
        readCommandResult(
          await desktopInvoke<number>("create_employee_batch", { request }),
        ),
      );
    } catch (e) {
      setError(errorText(e));
      focusAfterRender(() => importButton.current, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalDialog
      closedby="closerequest"
      className="dialog roster-import"
      aria-labelledby="import-title"
      busy={busy}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      <div className="roster-import-head">
        <h2 id="import-title" ref={heading} tabIndex={-1}>
          {rows ? "Review people" : "Import roster"}
        </h2>
        <ol className="import-step-strip" aria-label="Import steps">
          <li className={!rows ? "is-current" : "is-done"}>1. Source</li>
          <li className={rows ? "is-current" : undefined}>2. Review</li>
        </ol>
      </div>
      {rows ? (
        <>
          <p className="field-help" style={{ margin: 0 }}>
            New people start with the usual hours for their employment type.
            Nobody already in the list is changed. A match is a person in the
            list or the archive, or an earlier row, with the same name.
          </p>
          <div className="roster-col-map" aria-label="Column mapping">
            {headers.map((h, i) => (
              <span key={h} className="tag tag-ok">
                Col {i + 1}: {h}
              </span>
            ))}
          </div>
          <div className="roster-review-bar">
            <div
              ref={filters}
              className="segmented"
              role="group"
              aria-label="Filter reviewed rows"
            >
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}
              >
                All ({rows.length})
              </button>
              <button
                type="button"
                aria-pressed={filter === "add"}
                onClick={() => setFilter("add")}
              >
                To add ({selected.length})
              </button>
              <button
                type="button"
                aria-pressed={filter === "matches"}
                onClick={() => setFilter("matches")}
              >
                Matches ({nameMatches.length})
              </button>
              <button
                type="button"
                aria-pressed={filter === "invalid"}
                onClick={() => setFilter("invalid")}
              >
                Invalid ({invalidRows.length})
              </button>
              <button
                type="button"
                aria-pressed={filter === "skipped"}
                onClick={() => setFilter("skipped")}
              >
                Skipped ({skippedRows.length})
              </button>
            </div>
            {nameMatches.length > 0 && (
              <div className="cluster" style={{ gap: 6 }}>
                <span className="fine-print">Matches:</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => resolveAllMatches("skip")}
                >
                  Skip all
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => resolveAllMatches("add")}
                >
                  Add all separately
                </button>
              </div>
            )}
          </div>
          <div className="table-wrap import-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Person</th>
                  <th scope="col">Type / group</th>
                  <th scope="col">Review</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody ref={tableBody}>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted">
                      No rows match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((r) => (
                    <ImportRow
                      key={r.row}
                      row={r}
                      busy={busy}
                      decision={decision(r)}
                      label={labels[r.row]}
                      editedCells={rowEdits[r.row]}
                      conflict={conflicts.get(r.row)}
                      onEditCell={onEditCell}
                      setLabels={setLabels}
                      onDecide={decide}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="summary-line">{summary}</p>
          {overLimit && <p className="notice notice-warn">{overLimit}</p>}
        </>
      ) : (
        <>
          <p className="field-help" style={{ margin: 0 }}>
            Choose an Excel, CSV or TSV file, or paste the cells with their
            header row. From an Excel file, the first visible sheet is read. Up
            to 1,000 people and 2 MB. The file stays on this computer.
          </p>
          <div className="roster-template-bar">
            <div className="cluster">
              <a
                className="btn btn-sm"
                download="shift-happens-employees.csv"
                href={template}
              >
                Download CSV template
              </a>
              <CopyButton
                text={headers.join("\t")}
                label="Copy headers"
                copied="Headers copied"
              />
            </div>
            <div className="roster-accepted-pills">
              <span className="tag tag-muted">
                Type: Full-time / Part-time / PRN
              </span>
              <span className="tag tag-muted">Group: A / B / None</span>
            </div>
          </div>
          <div className="roster-col-map" aria-label="Expected columns">
            {headers.map((h, idx) => {
              const found = detectedColumns?.[idx]?.trim();
              const matched = found && found.toLowerCase() === h.toLowerCase();
              return (
                <span
                  key={h}
                  className={`tag ${
                    detectedColumns
                      ? matched
                        ? "tag-ok"
                        : found
                          ? "tag-warn"
                          : "tag-danger"
                      : "tag-muted"
                  }`}
                >
                  {idx + 1}. {h}
                  {detectedColumns && found && !matched ? ` (“${found}”)` : ""}
                </span>
              );
            })}
          </div>
          {file ? (
            <div className="roster-file-card">
              <div>
                <strong>{file.name}</strong>
                <span className="display roster-file-meta">
                  {formatFileSize(file.size)}
                </span>
              </div>
              <button
                className="btn btn-sm"
                type="button"
                disabled={busy}
                onClick={() => {
                  setFile(null);
                  setError("");
                  focusAfterRender(() => fileInput.current);
                }}
              >
                Choose another file or paste cells
              </button>
            </div>
          ) : (
            <>
              <div
                className={`roster-dropzone${dragOver ? " is-dragover" : ""}`}
                onDragEnter={() => setDragOver(true)}
                onDragLeave={(e) => {
                  // Moving onto the zone's own text also fires dragleave.
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setDragOver(false);
                }}
                onDrop={() => setDragOver(false)}
              >
                <input
                  ref={fileInput}
                  type="file"
                  className="roster-dropzone-input"
                  aria-labelledby={dropLabelId}
                  aria-describedby={dropHelpId}
                  disabled={busy}
                  accept=".xlsx,.csv,.tsv"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setError("");
                    setDragOver(false);
                    focusAfterRender(() => previewButton.current, true);
                  }}
                />
                <div className="roster-dropzone-copy" aria-hidden="true">
                  <strong id={dropLabelId}>
                    Drop a spreadsheet here, or click to browse
                  </strong>
                  <span id={dropHelpId}>
                    Accepts .xlsx, .csv, or .tsv up to 2 MB
                  </span>
                </div>
              </div>
              <label>
                Or paste spreadsheet cells (with header row)
                <textarea
                  disabled={busy}
                  value={text}
                  rows={5}
                  placeholder={headers.join(",")}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
            </>
          )}
        </>
      )}
      {error && <p className="notice notice-error">{error}</p>}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestClose}
        >
          Cancel
        </button>
        {rows ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setReview(null);
                setRowEdits({});
                setError("");
                focusAfterRender(() => heading.current);
              }}
            >
              Back to source
            </button>
            {hasInlineFixes && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void revalidateInlineEdits()}
              >
                {busy ? "Checking…" : "Re-validate edits"}
              </button>
            )}
            <button
              ref={importButton}
              type="button"
              className="btn btn-primary"
              disabled={!canImport}
              onClick={() => void commit()}
            >
              {busy
                ? "Importing…"
                : `Import ${selected.length} ${selected.length === 1 ? "person" : "people"}`}
            </button>
          </>
        ) : (
          <button
            ref={previewButton}
            type="button"
            className="btn btn-primary"
            disabled={busy || (!text.trim() && !file)}
            onClick={() => void preview()}
          >
            {busy ? "Reading…" : "Preview roster"}
          </button>
        )}
      </div>
    </ModalDialog>
  );
}
