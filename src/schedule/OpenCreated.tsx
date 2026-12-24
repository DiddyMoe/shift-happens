import { useEffect, useEffectEvent } from "react";
import { useNavigate } from "react-router";
import { scheduleHref } from "../lib/schedules";

/** Opens a schedule that a tool just created and closes the tool, so it can be
 * used again if the manager stays here to keep unsaved edits. */
export function OpenCreated({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const open = useEffectEvent(() => {
    void navigate(scheduleHref(id));
    onClose();
  });
  useEffect(() => open(), []);
  return null;
}
