// The status dot follows what happened: opening the case a link asked for is not a problem.
import { expect, test } from "bun:test";
import { deskReducer, START } from "../src/ui/desk/attention.ts";

test("a notice carries whether it is good news", () => {
  expect(deskReducer(START, { type: "notice", text: "Opened the case you came back for: x", good: true }).noticeGood).toBe(true);
  expect(deskReducer(START, { type: "notice", text: "It is not on this desk now.", good: false }).noticeGood).toBe(false);
});
