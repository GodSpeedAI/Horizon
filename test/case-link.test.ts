import { expect, test } from "bun:test";

import { caseAsked } from "../src/ui/desk/case-link.ts";

const cases = [{ case_ref: "case:c-new", purpose: "Newer case" }, { case_ref: "case:c-old", purpose: "The one handed off" }];

test("the way back opens the case it names, not the newest one", () => {
  expect(caseAsked("?case=c-old", cases)).toEqual({ select: "case:c-old", words: "Opened the case you came back for: The one handed off" });
});

test("a case that is gone is said to be, and a plain visit asks for nothing", () => {
  expect(caseAsked("?case=c-gone", cases)!.select).toBeNull();
  expect(caseAsked("", cases)).toBeNull();
});
