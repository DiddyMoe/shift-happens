import { useRef } from "react";
import type { Finding } from "../lib/validation";

const PAGE_SIZE = 50;

/** Limit mounted disclosures while keeping counts and review decisions on the full result. */
export function useFindingPages(
  findings: readonly Finding[],
  requestedPage: number,
  onPage: (page: number) => void,
  label = "issues",
  busy = false,
) {
  const firstPager = useRef<HTMLDivElement>(null);
  const last = Math.max(0, Math.ceil(findings.length / PAGE_SIZE) - 1);
  const page = Math.min(requestedPage, last);
  const start = page * PAGE_SIZE;
  const visible = findings.slice(start, start + PAGE_SIZE);
  function changePage(next: number) {
    onPage(next);
    firstPager.current?.focus({ preventScroll: true });
    firstPager.current?.scrollIntoView({ block: "start" });
  }

  function pager(first: boolean) {
    if (!last) return null;
    return (
      <div
        className="cluster"
        ref={first ? firstPager : undefined}
        tabIndex={first ? -1 : undefined}
      >
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || page === 0}
          onClick={() => changePage(page - 1)}
        >
          Previous
        </button>
        <span role={first ? "status" : undefined} className="fine-print">
          {start + 1}–{start + visible.length} of {findings.length} {label}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || page === last}
          onClick={() => changePage(page + 1)}
        >
          Next
        </button>
      </div>
    );
  }

  return { page, visible, top: pager(true), bottom: pager(false) };
}
