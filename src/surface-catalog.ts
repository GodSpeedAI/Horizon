/**
 * What a person's surface may name on the desk. The desk binds these to callbacks. Decisions,
 * confirmations, presenting mode and source labels are left out on purpose: no surface can hide them.
 */
export const surfaceParts = {
  "today-view": { label: "Today", selector: 'nav [data-view="today"]' },
  "explore-view": { label: "Explore", selector: 'nav [data-view="explore"]' },
  "work-view": { label: "Work", selector: 'nav [data-view="work"]' },
  "case-lists": { label: "Days, cases and tags", selector: "#nav-lists, .nav-toggle" },
};
export const surfaceActions = {
  today: { label: "Open Today" }, conversation: { label: "Open the conversation" }, explore: { label: "Open Explore" },
  decide: { label: "Open Needs You" }, work: { label: "Open Work" }, compose: { label: "Open Canvas" },
  context: { label: "Show Context" }, files: { label: "Show Files" }, inspector: { label: "Show the Inspector" }, keys: { label: "Show keyboard shortcuts" },
};
export const surfaceLists = {
  notes: { label: "Notes on the day shown" }, cases: { label: "Open cases" }, waiting: { label: "Agents' open panels" }, activity: { label: "Recent activity" },
};
