import { describe, expect, it } from "vitest";
import { verificationShortcut, type ShortcutKeyPress } from "@/lib/billing/verification-shortcut";

const press = (key: string, over: Partial<ShortcutKeyPress> = {}): ShortcutKeyPress => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  targetTag: "BODY",
  ...over,
});

describe("verificationShortcut", () => {
  it("maps the documented keys while a reading is waiting", () => {
    expect(["ArrowUp", "ArrowDown", "e", "R", "Enter"].map((k) => verificationShortcut(press(k), true))).toEqual([
      "previous",
      "next",
      "edit",
      "reject",
      "verify",
    ]);
  });
  it("never decides on a reading that is no longer waiting", () => {
    expect(verificationShortcut(press("r"), false)).toBeNull();
    expect(verificationShortcut(press("Enter"), false)).toBeNull();
    expect(verificationShortcut(press("ArrowDown"), false)).toBe("next");
  });
  it("leaves browser shortcuts alone (Ctrl+R / Cmd+R reload)", () => {
    expect(verificationShortcut(press("r", { ctrlKey: true }), true)).toBeNull();
    expect(verificationShortcut(press("r", { metaKey: true }), true)).toBeNull();
    expect(verificationShortcut(press("Enter", { altKey: true }), true)).toBeNull();
  });
  it("ignores typing, held keys, and Enter on a focused button", () => {
    expect(verificationShortcut(press("r", { targetTag: "INPUT" }), true)).toBeNull();
    expect(verificationShortcut(press("r", { repeat: true }), true)).toBeNull();
    expect(verificationShortcut(press("Enter", { targetTag: "BUTTON" }), true)).toBeNull();
  });
});
