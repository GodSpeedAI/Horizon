/** @jsxImportSource react */
// A preview that could not say who, which model and where cannot be confirmed for an agent.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { HandoffPreviewCard, type HandoffPreview } from "../src/ui/desk/Composer.tsx";

const pv = { draft_id: "d", case_id: "c", case_title: "Case", step_name: "Step", step_id: "s", check: "Fits.", plan_precondition: { ref: "r", expected_digest: "x" }, agent: { offered: true, words: "An agent can take this step." } } as unknown as HandoffPreview;
const render = (preview: HandoffPreview, assign: boolean) => renderToStaticMarkup(<HandoffPreviewCard pv={preview} assign={assign} outOfDate={false} busy={false} onCancel={() => {}} onConfirm={() => {}} onRefresh={() => {}} />);
const disabled = (html: string) => /disabled=""[^>]*data-confirm-handoff/.test(html);

test("confirm is off without a preview id, and on with one or without an agent", () => {
  const unread = render({ ...pv, agent_unconfirmable: "Workbench could not be read." }, true);
  expect(disabled(unread)).toBe(true);
  expect(unread).toContain("Workbench could not be read.");
  expect(disabled(render({ ...pv, preview_id: "p1" }, true))).toBe(false);
  expect(disabled(render(pv, false))).toBe(false);
});
