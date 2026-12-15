import { useState, type ReactNode } from "react";
import { ModalDialog } from "../components/ModalDialog";
export function ReviewDialog({
  title,
  onClose,
  busy = false,
  className = "",
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ModalDialog
      portal
      className={`dialog plan-review ${className}`.trim()}
      aria-labelledby="plan-review-title"
      busy={busy}
      onClose={onClose}
    >
      <header>
        <h2 id="plan-review-title">{title}</h2>
        <button className="btn btn-sm" disabled={busy} onClick={onClose}>
          Close
        </button>
      </header>
      {children}
    </ModalDialog>
  );
}

export function ReviewTable<T>({
  headers,
  rows,
  onPageChange,
  render,
}: {
  headers: readonly string[];
  rows: readonly T[];
  onPageChange?: () => void;
  render: (row: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / 50) - 1);
  const current = Math.min(page, last);
  function changePage(next: number) {
    onPageChange?.();
    setPage(next);
  }
  return (
    <div className="review-results">
      {last > 0 && (
        <div className="cluster">
          <button
            className="btn btn-sm"
            disabled={!current}
            onClick={() => changePage(current - 1)}
          >
            Previous
          </button>
          <span>
            Page {current + 1} of {last + 1}
          </span>
          <button
            className="btn btn-sm"
            disabled={current === last}
            onClick={() => changePage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
      <div className="table-wrap" key={current}>
        <table className="data-table">
          <thead>
            <tr>
              {headers.map((h) => (
                <th scope="col" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(current * 50, current * 50 + 50).map((row, i) => (
              <tr key={i}>{render(row)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
