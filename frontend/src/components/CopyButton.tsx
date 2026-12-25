import { MouseEvent, useState } from "react";
import { IconCheck, IconCopy } from "./icons";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(e: MouseEvent<HTMLButtonElement>) {
    // The window the button is in: the browser refuses the clipboard of an
    // unfocused one, and the call card may be in its own window.
    const view = e.currentTarget.ownerDocument.defaultView ?? window;
    try {
      await view.navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (no https / permission) — nothing to report.
    }
  }

  return (
    <button type="button" className="icon-btn copy-btn" onClick={copy} title={label} aria-label={label}>
      {copied ? <IconCheck width={14} height={14} /> : <IconCopy width={14} height={14} />}
    </button>
  );
}
