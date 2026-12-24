import { useState, type ReactNode } from "react";
import { ModalDialog } from "../components/ModalDialog";
export function ReviewDialog({
  title,
  subtitle,
  onClose,
  busy = false,
  className = "",
  footer,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  footer?: ReactNode;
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
      <header className="plan-review-head">
        <div className="plan-review-title-wrap">
          <h2 id="plan-review-title">{title}</h2>
          {subtitle && <div className="plan-review-sub">{subtitle}</div>}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <div className="plan-review-body">{children}</div>
      {footer && <footer className="plan-review-footer">{footer}</footer>}
    </ModalDialog>
  );
}

export function ReviewTable<T>({
  headers,
  rows,
  render,
}: {
  headers: readonly string[];
  rows: readonly T[];
  render: (row: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / 50) - 1);
  const current = Math.min(page, last);
  return (
    <div className="review-results">
      {last > 0 && (
        <div className="cluster">
          <button
            className="btn btn-sm"
            aria-disabled={current === 0}
            onClick={() => setPage(Math.max(0, current - 1))}
          >
            Previous
          </button>
          <span>
            Page {current + 1} of {last + 1}
          </span>
          <button
            className="btn btn-sm"
            aria-disabled={current === last}
            onClick={() => setPage(Math.min(last, current + 1))}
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
