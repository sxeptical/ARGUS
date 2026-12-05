import { describe, expect, test } from "bun:test";
import { isTypingTarget } from "@/lib/keyboard";

const target = (tagName: string, isContentEditable = false) =>
  ({ tagName, isContentEditable }) as unknown as EventTarget;

describe("isTypingTarget", () => {
  test("recognises form fields and contenteditable", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(isTypingTarget(target(tag))).toBe(true);
    }
    expect(isTypingTarget(target("DIV", true))).toBe(true);
  });

  test("ignores buttons, links and null targets", () => {
    expect(isTypingTarget(target("BUTTON"))).toBe(false);
    expect(isTypingTarget(target("A"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
