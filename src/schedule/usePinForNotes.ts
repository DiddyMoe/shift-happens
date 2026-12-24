import { useEffect, useEffectEvent } from "react";
import { useSearchParams } from "react-router";

/** Without an id in the address, a new draft in the list can replace the open
 * schedule, and its unsaved notes with it. The sidebar's Schedule link takes
 * the id out again, so each new address is checked. */
export function usePinForNotes(hasNotes: boolean, pinSchedule: () => void) {
  const [params] = useSearchParams();
  const pin = useEffectEvent(pinSchedule);
  useEffect(() => {
    if (hasNotes) pin();
  }, [hasNotes, params]);
}
