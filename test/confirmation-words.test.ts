// The sentence a person reads before they confirm: the action and the names of what it touches, never the raw request.
import { describe, expect, test } from "bun:test";
import { artifactWords, decisionWords, handoffWords, panelWords, sendAgainWords, startWords } from "../src/desk/confirmation-words.ts";

describe("confirmation words", () => {
  test("a decision names the choice, what it is about, and the reason given", () => {
    expect(decisionWords({ verb: "Accept", title: "Let this step go ahead?", about: 'the step "Review" of the case "Checkout fix"', reason: "checked" })).toBe('Accept: "Let this step go ahead?" for the step "Review" of the case "Checkout fix", with the reason "checked"');
    expect(decisionWords({ verb: "Mark done", title: "Review: Checkout fix" })).toBe('Mark done: "Review: Checkout fix"');
  });

  test("starting and sending name the case and the steps", () => {
    expect(startWords("Checkout fix", ["Review", "Ship"])).toBe('Start the 2 waiting steps of the case "Checkout fix": "Review", "Ship"');
    expect(handoffWords({ caseTitle: "Checkout fix", agent: true, reviewOf: "Write code", alsoStarts: ["Ship"], text: "look" })).toBe('Send to the case "Checkout fix" as a review of "Write code" and give it to an agent (also starts "Ship"): "look"');
    expect(sendAgainWords({ resend: false, text: "look", step: "Review", caseTitle: "Checkout fix" })).toBe('Try again: "look", for the step "Review" of the case "Checkout fix"');
  });

  test("a change to a question or panel quotes it", () => {
    expect(panelWords({ op: "human.answer", question: "Ship today?", answer: "Yes", outcome: "answered", note: null })).toBe('Answer the question "Ship today?" with "Yes"');
    expect(panelWords({ op: "human.answer", question: "Ship today?", outcome: "deferred", note: "Monday" })).toBe('Put off the question "Ship today?", with the note "Monday"');
    expect(panelWords({ op: "human.reassign_owner", question: "Ship today?", from: "Claude", to: "Codex" })).toBe('Move the question "Ship today?" from Claude to Codex');
    expect(panelWords({ op: "human.stop_waiting", step: "Review" })).toBe('Stop waiting for answers on the step "Review"');
    expect(panelWords({ op: "human.pin", panel: "Open questions", pinned: false })).toBe('Unpin the panel "Open questions"');
  });

  test("an artifact change names the artifact", () => {
    expect(artifactWords("artifact.register", { name: "Brief", version: "2" })).toBe('Register "Brief", version 2, as an artifact');
    expect(artifactWords("artifact.advance", { artifact_id: "art_123456789", from: "cognitive", to: "digital" }, "Brief")).toBe('Move the artifact "Brief" from the cognitive stage to the digital stage (23456789)');
    expect(artifactWords("artifact.attest", { artifact_id: "art_123456789" }, "Brief")).toBe('Attest the identity of the artifact "Brief" (23456789)');
  });
});
