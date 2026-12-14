import { useEffect, useState } from "react";
import { localToday } from "../lib/localDate";

// Recalculate at local midnight, and after resuming a sleeping workstation.
export function useLocalToday() {
  const [date, setDate] = useState(() => localToday());
  useEffect(() => {
    let timer: number;
    function refresh() {
      setDate(localToday());
      const next = new Date();
      next.setHours(24, 0, 0, 0);
      window.clearTimeout(timer);
      timer = window.setTimeout(
        refresh,
        Math.max(1, next.getTime() - Date.now()),
      );
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return date;
}
