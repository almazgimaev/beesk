import { useEffect, useState } from "react";
import { cn } from "../sidebar/lib/utils";

const inputClass =
  "h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const wide = "w-44";
const narrow = "w-24";

/** A text field with a local draft that saves on blur or Enter. */
export function Field({
  label,
  value,
  placeholder,
  disabled,
  type = "text",
  clearOnSave = false,
  short = false,
  onSave,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  type?: "text" | "password";
  /** A secret is not shown again after it is sent: the field empties. */
  clearOnSave?: boolean;
  /** A narrow box for a short value such as HH:MM. */
  short?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      aria-label={label}
      className={cn(inputClass, short ? narrow : wide)}
      type={type}
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      disabled={disabled}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft === value) return;
        onSave(draft);
        if (clearOnSave) setDraft("");
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

/**
 * A secret input that is never saved by leaving it: the draft is sent by the row's own button (or Enter), so a
 * click on that button cannot lose a race with a blur save. The stored secret is never shown.
 */
export function SecretInput({
  label,
  stored,
  disabled,
  placeholder,
  draft,
  onDraft,
  onSubmit,
}: {
  label: string;
  stored: boolean;
  disabled?: boolean;
  placeholder: string;
  draft: string;
  onDraft: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <input
      aria-label={label}
      className={cn(inputClass, wide)}
      type="password"
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      placeholder={stored ? "stored" : placeholder}
      value={draft}
      onChange={(event) => onDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmit();
      }}
    />
  );
}

/** The outcome of a check, shown under the row that ran it. Errors read in the destructive tone. */
export function ResultNote({ result }: { result: { ok: boolean; message: string } | null }) {
  if (!result) return null;
  return (
    <p role="status" className={cn("text-xs leading-5", result.ok ? "text-foreground" : "text-destructive")}>
      {result.message}
    </p>
  );
}
