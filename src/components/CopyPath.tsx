import { useEffect, useState } from "react";
import { useAnnouncement } from "../lib/announce";

const COPY_FAILED = "Couldn’t copy. Select the text and press Ctrl+C.";

export function CopyPath({
  path,
  label = "Copy path",
}: {
  path: string;
  label?: string;
}) {
  return (
    <CopyButton key={path} text={path} label={label} copied="Path copied" />
  );
}

export function CopyButton({
  text,
  label,
  copied,
}: {
  text: string;
  label: string;
  copied: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);
  useAnnouncement(
    status === "copied" ? copied : status === "failed" ? COPY_FAILED : "",
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => void copy()}>
        {status === "copied" ? copied : label}
      </button>
      {status === "failed" && (
        <label>
          {COPY_FAILED}
          <textarea
            readOnly
            value={text}
            rows={text.split("\n").length}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
    </>
  );
}
