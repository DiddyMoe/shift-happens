import type { ReactNode } from "react";

/** The bar above a print preview: the way back, what will come out, and what
 * to do with it. The heading names the dialog. */
export function PrintBar({
  back,
  onBack,
  busy = false,
  title,
  info,
  children,
}: {
  back: string;
  onBack: () => void;
  busy?: boolean;
  title: string;
  info: string;
  children: ReactNode;
}) {
  return (
    <header className="wp-bar">
      <button type="button" className="btn" disabled={busy} onClick={onBack}>
        <span aria-hidden="true">‹</span> {back}
      </button>
      <h1 id="print-title">{title}</h1>
      <p>{info}</p>
      <div className="wp-bar-actions">{children}</div>
    </header>
  );
}
