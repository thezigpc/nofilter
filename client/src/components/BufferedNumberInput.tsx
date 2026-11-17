import { useEffect, useState } from "react";

/**
 * Binding a number input's value directly to server-echoed state means
 * every keystroke round-trips: clearing the field to type a replacement
 * sends an out-of-range value, the server rejects it, no new state comes
 * back, and the controlled input snaps right back to the old digit before
 * you can type a new one. This keeps its own local buffer (always shows
 * exactly what was typed) and only commits once it's a valid number,
 * re-syncing from the external value only when it changes for a reason
 * other than this component's own typing (another client, a rejected/
 * settled update).
 *
 * A text field with a numeric inputMode, not type="number": a number input
 * has no caret position, so an on-screen keyboard's backspace and edits
 * misbehave in it (a venue touchscreen has no other keyboard). Phones still
 * get their number pad from inputMode. Up/Down arrows step the value, as a
 * number input's did. The server checks the range either way.
 */
export default function BufferedNumberInput({
  value,
  min,
  max,
  disabled,
  onCommit,
  width = "4rem",
  decimal = false,
  step = 1,
}: {
  value: number;
  min: number;
  max?: number;
  disabled: boolean;
  onCommit: (n: number) => void;
  width?: string;
  /** Allow a decimal point (weights); whole numbers only otherwise. */
  decimal?: boolean;
  /** What an Up/Down arrow key adds or takes away. */
  step?: number;
}) {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    // Keep what was typed while it still means the same number ("1." on
    // the way to "1.5" must not snap back to "1").
    setText((t) => (t.trim() !== "" && Number(t) === value ? t : String(value)));
  }, [value]);

  const inRange = (n: number) => Number.isFinite(n) && n >= min && (max == null || n <= max);

  function handleChange(raw: string) {
    // Digits only, plus one decimal point where decimals are allowed.
    let clean = raw.replace(decimal ? /[^0-9.]/g : /[^0-9]/g, "");
    if (decimal) {
      const dot = clean.indexOf(".");
      if (dot !== -1) clean = clean.slice(0, dot + 1) + clean.slice(dot + 1).replace(/\./g, "");
    }
    setText(clean);
    const n = Number(clean);
    if (clean.trim() !== "" && clean !== "." && inRange(n)) onCommit(n);
  }

  function nudge(direction: 1 | -1) {
    const current = Number(text);
    const from = text.trim() !== "" && Number.isFinite(current) ? current : value;
    // Rounded so 0.1 steps don't drift (0.30000000000000004).
    const next = Math.round((from + direction * step) * 1000) / 1000;
    const clamped = Math.max(min, max == null ? next : Math.min(max, next));
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  }

  return (
    <input
      type="text"
      inputMode={decimal ? "decimal" : "numeric"}
      autoComplete="off"
      maxLength={decimal ? 6 : 4}
      disabled={disabled}
      value={text}
      onChange={(e) => handleChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          nudge(e.key === "ArrowUp" ? 1 : -1);
        }
      }}
      // Leaving the field with something unusable in it shows the real value again.
      onBlur={() => {
        if (text.trim() === "" || !inRange(Number(text))) setText(String(value));
      }}
      style={{ width }}
    />
  );
}
