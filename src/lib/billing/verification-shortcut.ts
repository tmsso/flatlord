// B-59: which verification action a key press means, if any. Pure, so the
// guards are unit-tested. The panel's listener sits on `window`, so it sees
// every key press on the page — including the browser's own Ctrl+R / Cmd+R
// reload and Enter on whatever button has focus.
export type VerificationShortcut = "previous" | "next" | "edit" | "reject" | "verify";

export interface ShortcutKeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** Auto-repeat while the key is held down. */
  repeat: boolean;
  /** Tag name of the focused element, upper case as in the DOM. */
  targetTag: string;
}

const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const ACTIVATABLE_TAGS = new Set(["BUTTON", "A"]);

/** `canDecide`: the selected reading is still waiting for a decision and none is in flight — same rule as the buttons. */
export function verificationShortcut(press: ShortcutKeyPress, canDecide: boolean): VerificationShortcut | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  if (TYPING_TAGS.has(press.targetTag)) return null;
  switch (press.key) {
    case "ArrowUp":
      return "previous";
    case "ArrowDown":
      return "next";
    case "e":
    case "E":
      return "edit";
    case "r":
    case "R":
      return canDecide && !press.repeat ? "reject" : null;
    case "Enter":
      // Enter on a focused button or link activates that control instead.
      return canDecide && !press.repeat && !ACTIVATABLE_TAGS.has(press.targetTag) ? "verify" : null;
    default:
      return null;
  }
}
