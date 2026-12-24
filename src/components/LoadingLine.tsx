import { useEffect } from "react";
import { announce, withdraw } from "../lib/announce";

/** A loading message that is also read aloud, for a Suspense fallback or a
 * branch that only exists while something loads. One that goes away before it
 * is read is not read at all. */
export function LoadingLine({ text }: { text: string }) {
  useEffect(() => {
    announce(text);
    return () => {
      withdraw(text);
    };
  }, [text]);
  return <p className="status-line">{text}</p>;
}
