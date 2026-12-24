import { useRef, useState } from "react";
import { submitBeforeSwitch, type RecordMetadata } from "../lib/records";
import { useFocusAfterRender } from "./useFocusAfterRender";
import { useRecordMutation, type MutationOptions } from "./useRecordMutation";

type Destination<Row> =
  { kind: "row"; row: Row } | { kind: "new" } | { kind: "close" };

/** Keep the destination with the submitted save, including when a second
 * confirmation is needed to deactivate a record. Canceling or failing a
 * save leaves no pending navigation for the next submission. */
export function useRecordSwitch<Row extends RecordMetadata>({
  current,
  dirty,
  open,
  close,
  refresh,
  added,
}: {
  current: Row | null | undefined;
  dirty: boolean;
  open: (row: Row | null) => void;
  close: () => void;
  refresh: () => void;
  /** Called with a new record that stays open once saved, so that the page can
   * drop the filters that would leave it out of the list. */
  added?: (row: Row) => void;
}) {
  const [pending, setPending] = useState<Destination<Row> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const listHeading = useRef<HTMLParagraphElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const mutation = useRecordMutation();

  function focusDetail() {
    focusAfterRender(() => detailHeading.current);
  }

  function move(target: Destination<Row>) {
    mutation.setFeedback(null);
    if (target.kind === "close") {
      close();
      focusAfterRender(() => listHeading.current);
    } else {
      open(target.kind === "new" ? null : target.row);
      focusDetail();
    }
  }

  function requestSwitch(target: Destination<Row>) {
    if (
      target.kind === "row" &&
      current?.id === target.row.id &&
      target.row.revision <= current.revision
    )
      return;
    if (dirty) setPending(target);
    else move(target);
  }

  function saveOptions(message: string): MutationOptions<Row> {
    return {
      success: pending ? null : message,
      onSuccess: (row) => {
        refresh();
        if (!current && !pending) added?.(row);
        move(pending ?? { kind: "row", row });
      },
      onFailure: focusDetail,
    };
  }

  function archiveOptions(message: string): MutationOptions<Row> {
    return {
      success: message,
      onSuccess: () => {
        refresh();
        move({ kind: "close" });
      },
      onFailure: focusDetail,
    };
  }

  const switchDialog = pending && {
    onSaveAndContinue: () => {
      // requestSubmit dispatches onSubmit synchronously for valid forms.
      submitBeforeSwitch(formRef.current);
      setPending(null);
    },
    onDiscard: () => {
      setPending(null);
      move(pending);
    },
    onCancel: () => setPending(null),
  };
  return {
    ...mutation,
    listHeading,
    detailHeading,
    formRef,
    requestSwitch,
    saveOptions,
    archiveOptions,
    switchDialog,
  };
}
