import type { PersonalSurface } from "@godspeedai/cognate-ui-astryx/surfaces";

/** Three surfaces to begin from. Trying one changes nothing until it is kept. */
export const surfaceStarters: readonly PersonalSurface[] = [
  { name: "Quiet reading", purpose: "Larger serif text, for long conversations", look: { font: "serif", text: "large" } },
  { name: "Just the desk", purpose: "Navigation without the lists of days, cases and tags", hide: ["case-lists"] },
  {
    name: "Morning start", purpose: "What waits for you and what you wrote, above everything else", start: "today",
    panels: [
      { title: "Waiting for you", place: "top", blocks: [{ kind: "list", from: "waiting", limit: 4, empty: "No agent is waiting for you." }] },
      { title: "Day shown", place: "top", blocks: [{ kind: "facts", rows: [{ label: "Notes", count: "notes" }, { label: "Open cases", count: "cases" }] }, { kind: "buttons", commands: [{ label: "Decide", keys: "Alt+Shift+D", do: "decide" }, { label: "Open the canvas", keys: "Alt+Shift+C", do: "compose" }] }] },
    ],
  },
];
