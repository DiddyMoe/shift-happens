import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";

export interface EffectItem {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly to?: string;
}

const MOST = 5;

/** The first few, with a button for the rest. */
export function EffectList({ items }: { items: readonly EffectItem[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className="rules-effect-list">
        {(all ? items : items.slice(0, MOST)).map(
          ({ id, name, detail, to }) => (
            <li key={id}>
              {to ? (
                <Link className="rules-effect-link" to={to}>
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </Link>
              ) : (
                <>
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </>
              )}
            </li>
          ),
        )}
      </ul>
      {items.length > MOST && (
        <button
          type="button"
          className="btn btn-quiet"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </>
  );
}

/** What the selected rule does, beside its sentence. */
export function EffectPanel({
  when,
  title,
  children,
  notes = [],
}: {
  /** "In Jan 3 – Jan 30, if you save this" */
  when?: string;
  title: string;
  children?: ReactNode;
  /** What the counts leave out. */
  notes?: readonly string[];
}) {
  const id = useId();
  return (
    <section className="rules-aside" aria-labelledby={id}>
      {when && <p className="rules-aside-when">{when}</p>}
      <h2 id={id}>{title}</h2>
      {children}
      {notes.length > 0 && (
        <div className="rules-aside-notes">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
    </section>
  );
}
