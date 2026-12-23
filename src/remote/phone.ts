/**
 * The phone pages. Each is a server-rendered HTML shell with one small nonce'd module script; the
 * script builds every element with textContent, never innerHTML, and sends nothing to the server
 * that the server does not validate. No framework and no build step.
 */

const STYLE = `
:root { --bg:#f7f7f5; --fg:#1d1f22; --muted:#55595f; --line:#d9dbdf; --card:#ffffff; --accent:#1f5fa8; --on-accent:#ffffff; --warn:#8a4b00; --focus:#1f5fa8; --ok:#1d6b3a; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#15171a; --fg:#eceef1; --muted:#b3b8c0; --line:#343940; --card:#1d2024; --accent:#8fb8ea; --on-accent:#0d1b2a; --warn:#f0c27b; --focus:#8fb8ea; --ok:#8fd3a4; } }
:root[data-theme="dark"] { --bg:#15171a; --fg:#eceef1; --muted:#b3b8c0; --line:#343940; --card:#1d2024; --accent:#8fb8ea; --on-accent:#0d1b2a; --warn:#f0c27b; --focus:#8fb8ea; --ok:#8fd3a4; }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; overflow-x: hidden; }
body { padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
main, header { max-width: 430px; margin: 0 auto; padding: 0 16px; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 12px; padding-bottom: 8px; }
h1 { font-size: 1.25rem; margin: 0; }
h2 { font-size: 1.05rem; margin: 22px 0 8px; }
p { margin: 0 0 10px; }
.muted { color: var(--muted); }
.pill { margin: 0; font-size: .9rem; border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; color: var(--muted); }
.pill[data-state="live"] { color: var(--ok); }
.pill[data-state="reconnecting"], .pill[data-state="offline"] { color: var(--warn); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px; margin: 0 0 10px; }
.notice { min-height: 1.4em; margin: 10px 0; color: var(--muted); }
.notice[data-kind="error"] { color: var(--warn); }
button, .button { min-height: 44px; min-width: 44px; padding: 10px 14px; font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 8px; cursor: pointer; }
button.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
button.danger { color: var(--warn); }
button:focus-visible, input:focus-visible, summary:focus-visible, a:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
input[type="text"] { width: 100%; min-height: 44px; padding: 10px; font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
details { border-top: 1px solid var(--line); padding: 10px 0; }
summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; }
dl { display: grid; grid-template-columns: 1fr; gap: 8px; margin: 8px 0; }
dt { font-weight: 600; }
dd { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.jump { position: sticky; bottom: 12px; display: block; margin: 12px auto; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;

function shell(nonce: string, title: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
${body}
<script type="module" nonce="${nonce}">${script}</script>
</body>
</html>`;
}

const SHARED = `
const enc = (buffer) => { let text = ""; for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte); return btoa(text).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""); };
const dec = (text) => { const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4); const binary = atob(padded); const out = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i); return out; };
const credentialJSON = (credential) => { const response = {}; for (const key of ["clientDataJSON", "attestationObject", "authenticatorData", "signature", "userHandle"]) { const value = credential.response[key]; if (value instanceof ArrayBuffer) response[key] = enc(value); } return { id: credential.id, rawId: enc(credential.rawId), type: credential.type, response }; };
const post = async (path, body) => { const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }); const data = await response.json().catch(() => ({})); return { status: response.status, data }; };
const messageFor = (data, fallback) => (data && typeof data.message === "string" ? data.message : fallback);
`;

const PHONE_SCRIPT = `
${SHARED}
const $ = (id) => document.getElementById(id);
const notice = (text, kind) => { const node = $("notice"); node.textContent = text; node.dataset.kind = kind || ""; };
const pill = (state, text) => { const node = $("pill"); node.dataset.state = state; node.textContent = text; };
const el = (tag, attrs = {}, ...children) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(attrs)) { if (key === "text") node.textContent = value; else if (key === "on") node.addEventListener("click", value); else if (value !== undefined && value !== null) node.setAttribute(key, value); } for (const child of children) if (child) node.append(child); return node; };
const uuid = () => crypto.randomUUID();
let state = null;
let source = null;
let retry = 1000;
let pending = new Set();
let lastTop = null;

function showOnly(id) { for (const name of ["connect", "home", "off"]) $(name).hidden = name !== id; }

async function boot() {
  try {
    const response = await fetch("/m/api/state", { credentials: "same-origin", headers: { accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) return connectScreen();
    if (response.status === 409 || response.status === 404) { closeStream(); showOnly("off"); $("off-text").textContent = messageFor(data, "Remote control is off on the desktop."); return; }
    if (!response.ok) throw new Error("state");
    state = data;
    render();
    showOnly("home");
    pill("live", "Live");
    openStream();
    void checkEnrolment();
    if (enrolmentPoll === null) enrolmentPoll = setInterval(() => { void checkEnrolment(); }, 3000);
  } catch {
    pill("offline", "Offline");
    notice("Cannot reach the desktop. Retrying.", "error");
    setTimeout(boot, Math.min(retry, 30000));
    retry = Math.min(retry * 2, 30000);
  }
}

function connectScreen() {
  closeStream();
  showOnly("connect");
  pill("offline", "Not connected");
  notice("");
}

async function signIn() {
  if (!window.PublicKeyCredential) return notice("Passkeys are not available in this browser.", "error");
  notice("Use your passkey to continue.");
  const { status, data } = await post("/m/api/auth/options", {});
  if (status !== 200) return notice(messageFor(data, "Scan the QR on your desktop again."), "error");
  try {
    const options = data.options;
    const credential = await navigator.credentials.get({ publicKey: { challenge: dec(options.challenge), rpId: options.rpId, allowCredentials: options.allowCredentials.map((item) => ({ type: item.type, id: dec(item.id) })), userVerification: "required", timeout: options.timeout } });
    const finish = await post("/m/api/auth/finish", { ticket: data.ticket, credential: credentialJSON(credential) });
    if (finish.status !== 200) return notice(messageFor(finish.data, "The passkey was not accepted."), "error");
    retry = 1000;
    await boot();
  } catch {
    notice("The passkey prompt was closed. Use your passkey to continue.", "error");
  }
}

// A new phone waits for this one's authorization. The card shows what would be authorized, and the passkey prompt
// on this phone is the only way to sign it: the page cannot produce the signature.
let enrolmentPoll = null;
async function checkEnrolment() {
  const response = await fetch("/m/api/pair/pending", { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!response.ok) return;
  const data = await response.json().catch(() => ({}));
  const card = $("enrolment");
  if (!data.pending) { if (card.dataset.pending) { card.dataset.pending = ""; card.textContent = ""; } return; }
  if (card.dataset.pending === data.pending.pending_id) return;
  card.dataset.pending = data.pending.pending_id;
  card.textContent = "";
  const title = document.createElement("p");
  title.textContent = "A new phone (" + data.pending.label + ") asks to replace this one. Authorize it with your passkey here. It stops waiting at " + new Date(data.pending.expires_at).toLocaleTimeString() + ".";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "primary";
  button.textContent = "Authorize the new phone";
  button.addEventListener("click", () => { void authorizeEnrolment(data, button); });
  card.append(title, button);
}

async function authorizeEnrolment(data, button) {
  button.disabled = true;
  try {
    const options = data.options;
    const credential = await navigator.credentials.get({ publicKey: { challenge: dec(options.challenge), rpId: options.rpId, allowCredentials: options.allowCredentials.map((item) => ({ type: item.type, id: dec(item.id) })), userVerification: "required", timeout: options.timeout } });
    const result = await post("/m/api/pair/authorize", { pending_id: data.pending.pending_id, credential: credentialJSON(credential) });
    if (result.status === 200) {
      $("enrolment").textContent = "Authorized. The new phone can finish signing in now.";
      notice("", "");
    } else {
      notice(messageFor(result.data, "The authorization was refused. Nothing was authorized."), "error");
    }
  } catch {
    notice("The passkey prompt was closed. Nothing was authorized.", "error");
  } finally {
    button.disabled = false;
  }
}

function openStream() {
  closeStream();
  source = new EventSource("/m/api/events");
  source.addEventListener("open", () => { retry = 1000; pill("live", "Live"); });
  source.addEventListener("state", () => void refresh());
  source.addEventListener("revoked", () => { closeStream(); connectScreen(); notice("Remote control was turned off, or this phone was replaced, on the desktop.", "error"); });
  source.addEventListener("error", () => {
    if (source && source.readyState === EventSource.CLOSED) return;
    pill("reconnecting", "Reconnecting");
    closeStream(true);
    setTimeout(boot, retry);
    retry = Math.min(retry * 2, 30000);
  });
}

function closeStream(keep) { if (source) source.close(); source = null; if (!keep) retry = 1000; }

async function refresh() {
  const response = await fetch("/m/api/state", { credentials: "same-origin" });
  if (response.status === 401) return connectScreen();
  if (!response.ok) return;
  const previous = state;
  state = await response.json();
  const top = state.moves[0]?.intent_id ?? null;
  const scrolled = window.scrollY > 240;
  render();
  if (previous && top !== lastTop && scrolled) $("jump").hidden = false;
  if (previous) {
    const stillThere = new Set(state.decisions.map((move) => move.approval_id));
    for (const move of previous.decisions) {
      if (!stillThere.has(move.approval_id) && !pending.has(move.approval_id)) notice("Already decided on the desktop.");
    }
    for (const approval of [...pending]) if (!stillThere.has(approval)) pending.delete(approval);
  }
  lastTop = top;
}

const DONE = {
  Case: "Case opened.",
  Commit: "Committed. SEA-Forge's ruling is in the receipt below.",
  Approved: "Approved. SEA-Forge's ruling is in the receipt below.",
  Rejected: "Rejected. The receipt below records it.",
};

async function command(body, label) {
  const sent = await post("/m/api/command", { command_id: uuid(), ...body });
  if (sent.status === 401) return connectScreen();
  const outcome = sent.data.outcome || {};
  if (outcome.state === "refused") notice(outcome.message || "Refused.", "error");
  else if (outcome.state === "waiting") notice("SEA-Forge is holding this for your approval on the desktop.");
  else notice(DONE[label] || label + ". The receipt is below.");
  await refresh();
  return sent.data;
}

function claim(title, claimValue) {
  return el("div", {}, el("dt", { text: title }), el("dd", { text: claimValue ? claimValue.text : "" }));
}

function receiptList(move) {
  return el("dl", {},
    claim("Decided", move.decided),
    claim("Recorded", move.recorded),
    claim("Observed", move.observed),
    claim("Settlement", move.settlement),
  );
}

function renderCase(open) {
  const box = $("case");
  box.replaceChildren();
  box.append(el("h2", { text: "Open case" }));
  if (open) {
    box.append(el("p", { text: open.purpose }), el("p", { class: "muted", text: "Opened " + new Date(open.opened_at).toLocaleString() }));
    return;
  }
  const input = el("input", { type: "text", maxlength: "200", "aria-label": "Purpose of the case", placeholder: "What is this case for?" });
  const button = el("button", { class: "primary", text: "Open a case", on: async () => {
    const purpose = input.value.trim();
    if (purpose === "") return notice("Write the purpose in one line.", "error");
    await command({ kind: "open_case", purpose }, "Case");
  } });
  box.append(el("div", { class: "row" }, input), el("p", {}), button);
}

function renderDecisions(items) {
  const box = $("decisions");
  box.replaceChildren(el("h2", { text: "Needs your decision" }));
  if (items.length === 0) return box.append(el("p", { class: "muted", text: "Nothing is waiting for you." }));
  for (const move of items) {
    const card = el("div", { class: "card" });
    card.append(el("p", { text: move.operation_ref }), el("p", { class: "muted", text: move.decided.text }));
    if (pending.has(move.approval_id)) {
      card.append(el("p", { class: "muted", text: "Sent, waiting for SEA-Forge." }));
    } else {
      const actions = el("div", { class: "row" });
      const approve = el("button", { class: "primary", text: "Approve", on: () => confirmAction(card, "approve", move, "Approve this commit? SEA-Forge records it and the desktop shows the receipt.") });
      const reject = el("button", { class: "danger", text: "Reject", on: () => confirmAction(card, "reject", move, "Reject this commit? It fails and nothing is committed.") });
      actions.append(approve, reject);
      card.append(actions);
    }
    box.append(card);
  }
}

function confirmAction(card, kind, move, question) {
  const row = el("div", { class: "row" }, el("p", { class: "muted", text: question }));
  row.append(
    el("button", { class: kind === "reject" ? "danger" : "primary", text: kind === "approve" ? "Confirm approve" : "Confirm reject", on: async () => {
      pending.add(move.approval_id);
      row.remove();
      card.append(el("p", { class: "muted", text: "Sent, waiting for SEA-Forge." }));
      await command({ kind, approval_id: move.approval_id }, kind === "approve" ? "Approved" : "Rejected");
      pending.delete(move.approval_id);
    } }),
    el("button", { text: "Cancel", on: () => row.remove() }),
  );
  card.append(row);
}

// Device P2 decide (#141 S4): the phone starts a pending-proof record for one card, proves it
// with its own user-verified passkey over the operation digest the server returns, and only
// then does the desktop execute — once. Escalations and settlements are not offered here:
// they stay on the desktop by design. Drafts survive live refreshes: the typed reason and
// the in-flight busy state are kept per card while its preview is unchanged, and a finish
// whose response never arrived is retained as "Outcome unknown" for a safe retry.
const decideDrafts = new Map();
const decideUnknown = new Map();

function setDecideBusy(cardId, previewCode, choice) {
  const draft = decideDrafts.get(cardId) || { preview_code: previewCode, reason: "", busy: null };
  draft.preview_code = previewCode;
  draft.busy = choice;
  decideDrafts.set(cardId, draft);
}

function clearDecideBusy(cardId) {
  const draft = decideDrafts.get(cardId);
  if (draft) draft.busy = null;
}

async function promptForDecide(options) {
  return navigator.credentials.get({ publicKey: { challenge: dec(options.challenge), rpId: options.rpId, allowCredentials: options.allowCredentials.map((item) => ({ type: item.type, id: dec(item.id) })), userVerification: "required", timeout: options.timeout } });
}

async function reportFinishResult(card, finished) {
  if (finished.status === 401 && finished.data.code === "not_signed_in") {
    connectScreen();
    return false;
  }
  // A passkey refusal (401 passkey_refused) is not a sign-out: the session and stream stay
  // live and the person can try the proof again.
  const ok = finished.status === 200;
  notice(ok ? messageFor(finished.data, "Decided.") : messageFor(finished.data, "The decision was refused. Nothing was done."), ok ? "" : "error");
  if (ok) decideDrafts.delete(card.card_id);
  else clearDecideBusy(card.card_id);
  try {
    await refresh();
  } catch {
    // The finish result above is already reported; a failed refresh must not replace it.
  }
  return true;
}

async function deviceDecide(card, choice, reasonInput, button) {
  if (!window.PublicKeyCredential) return notice("Passkeys are not available in this browser.", "error");
  const reason = reasonInput ? reasonInput.value.trim() : "";
  if (card.reason_required && reason === "") return notice("Type a reason first. It is kept with the decision.", "error");
  setDecideBusy(card.card_id, card.preview_code, choice);
  const draft = decideDrafts.get(card.card_id);
  if (draft) draft.reason = reason;
  button.disabled = true;
  let started;
  try {
    started = await post("/m/api/decide/start", { card_id: card.card_id, choice, preview_code: card.preview_code, records: card.records, ...(reason ? { reason } : {}) });
  } catch {
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return notice("Cannot reach the desktop. Nothing was started; try again.", "error");
  }
  if (started.status === 401 && started.data.code === "not_signed_in") {
    connectScreen();
    return;
  }
  if (started.status !== 200) {
    notice(messageFor(started.data, "That decision could not be started. Nothing was done."), "error");
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return;
  }
  const pendingId = started.data.pending_id;
  let credential;
  try {
    credential = await promptForDecide(started.data.options);
  } catch {
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return notice("The passkey prompt was closed. Nothing was done.", "error");
  }
  let finished;
  try {
    finished = await post("/m/api/decide/finish", { pending_id: pendingId, credential: credentialJSON(credential) });
  } catch {
    decideUnknown.set(pendingId, { card_id: card.card_id, choice, reason, options: started.data.options });
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return notice("Outcome unknown: the decision may already have been recorded. Use Check outcome on this card to retry safely.", "error");
  }
  await reportFinishResult(card, finished);
  button.disabled = false;
}

async function resumeDecide(card, pendingId, button) {
  if (!window.PublicKeyCredential) return notice("Passkeys are not available in this browser.", "error");
  const unknown = decideUnknown.get(pendingId);
  if (!unknown) return;
  setDecideBusy(card.card_id, card.preview_code, unknown.choice);
  button.disabled = true;
  let credential;
  try {
    credential = await promptForDecide(unknown.options);
  } catch {
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return notice("The passkey prompt was closed. Nothing was done.", "error");
  }
  let finished;
  try {
    finished = await post("/m/api/decide/finish", { pending_id: pendingId, credential: credentialJSON(credential) });
  } catch {
    clearDecideBusy(card.card_id);
    button.disabled = false;
    return notice("Outcome unknown: the decision may already have been recorded. Use Check outcome on this card to retry safely.", "error");
  }
  const settled = await reportFinishResult(card, finished);
  if (settled && finished.status !== 401) decideUnknown.delete(pendingId);
  button.disabled = false;
}

function renderDecideCards(cards) {
  const box = $("decide-cards");
  const active = document.activeElement;
  const activeCardId = active && box.contains(active) ? active.getAttribute("data-card-id") : null;
  const activeStart = active && typeof active.selectionStart === "number" ? active.selectionStart : null;
  box.replaceChildren(el("h2", { text: "Decide here" }));
  if (!cards || cards.length === 0) return box.append(el("p", { class: "muted", text: "No lesson or case step is waiting for a phone decision." }));
  for (const card of cards) {
    let draft = decideDrafts.get(card.card_id) || null;
    let previewChanged = false;
    if (draft && draft.preview_code !== card.preview_code) {
      previewChanged = Boolean(draft.reason || draft.busy);
      decideDrafts.delete(card.card_id);
      draft = null;
    }
    const element = el("div", { class: "card" });
    element.append(el("p", { text: card.title }), el("p", { class: "muted", text: card.kind === "lesson" ? "A proposed lesson" : "Your own case step" }));
    if (card.agent) {
      element.append(el("p", { text: card.agent.words }));
      if (card.agent.stale) element.append(el("p", { class: "muted", text: card.agent.stale }));
      if (card.agent.answer) element.append(el("p", { class: "muted", text: "The agent says (not checked):" }), el("p", { text: card.agent.answer }));
      if (card.agent.answerCut) element.append(el("p", { class: "muted", text: "Cut short here. The rest is in Workbench." }));
      element.append(card.agent.href ? el("a", { href: card.agent.href, text: "Open in Workbench" }) : el("p", { class: "muted", text: "Open it in Workbench on your desktop." }));
    }
    if (previewChanged) element.append(el("p", { class: "muted", text: "This card changed while you were deciding; your typed reason was cleared. Check the new preview." }));
    const reasonInput = card.reason_required ? el("input", { type: "text", maxlength: "300", "aria-label": "Reason", placeholder: "Why? It is kept with the decision.", "data-card-id": card.card_id }) : null;
    if (reasonInput) {
      reasonInput.value = draft ? draft.reason || "" : "";
      reasonInput.addEventListener("input", () => {
        const current = decideDrafts.get(card.card_id) || { preview_code: card.preview_code, reason: "", busy: null };
        current.preview_code = card.preview_code;
        current.reason = reasonInput.value;
        decideDrafts.set(card.card_id, current);
      });
      element.append(el("div", { class: "row" }, reasonInput), el("p", {}));
    }
    const unknownEntry = [...decideUnknown.entries()].find(([, entry]) => entry.card_id === card.card_id);
    if (unknownEntry) {
      element.append(el("p", { class: "muted", text: "Outcome unknown for an earlier attempt on this card." }));
      const check = el("button", { class: "primary", text: "Check outcome" });
      check.addEventListener("click", () => { void resumeDecide(card, unknownEntry[0], check); });
      element.append(el("div", { class: "row" }, check));
    }
    const actions = el("div", { class: "row" });
    for (const choice of card.choices) {
      const label = choice === "reject" ? "Reject" : card.kind === "human_step" ? "Mark done" : "Accept";
      const button = el("button", { class: choice === "reject" ? "danger" : "primary", text: label });
      if (draft && draft.busy) button.disabled = true;
      button.addEventListener("click", () => { void deviceDecide(card, choice, reasonInput, button); });
      actions.append(button);
    }
    element.append(actions);
    box.append(element);
  }
  if (activeCardId) {
    const restored = box.querySelector('input[data-card-id="' + CSS.escape(activeCardId) + '"]');
    if (restored) {
      restored.focus();
      try {
        if (activeStart !== null) restored.setSelectionRange(activeStart, activeStart);
      } catch {
        // Selection restore is best-effort; the typed reason itself is preserved either way.
      }
    }
  }
}

function renderMoves(moves) {
  const box = $("moves");
  box.replaceChildren(el("h2", { text: "Your governed moves" }));
  if (moves.length === 0) return box.append(el("p", { class: "muted", text: "No moves yet on this desktop." }));
  for (const move of moves) {
    const item = el("details");
    item.append(el("summary", { text: move.operation_ref + " · " + move.decided.text }));
    item.append(receiptList(move));
    if (move.settleable) {
      item.append(el("button", { text: "Observe and settle", on: () => command({ kind: "settle", intent_id: move.intent_id }, "Settlement") }));
    }
    box.append(item);
  }
}

function renderActions(actions, frame) {
  const box = $("actions");
  box.replaceChildren(el("h2", { text: "Move forward" }));
  if (actions.length === 0) return box.append(el("p", { class: "muted", text: "No move is available right now." }));
  for (const action of actions) {
    const card = el("div", { class: "card" }, el("p", { text: action.label }), el("p", { class: "muted", text: action.consequential ? "Consequential: SEA-Forge decides before anything is recorded." : "Reads only." }));
    card.append(el("button", { class: "primary", text: "Commit", on: () => {
      const row = el("div", { class: "row" }, el("p", { class: "muted", text: "Commit " + action.label + "? The desktop shows the outcome." }));
      row.append(
        el("button", { class: "primary", text: "Confirm commit", on: async () => {
          row.remove();
          await command({ kind: "commit", frame_id: frame.frame_id, frame_revision: frame.revision, action_id: action.action_id }, "Commit");
        } }),
        el("button", { text: "Cancel", on: () => row.remove() }),
      );
      card.append(row);
    } }));
    box.append(card);
  }
}

function render() {
  const device = state.device;
  $("status").textContent = state.status ? "World " + state.status.world + " · SEA-Forge " + (state.status.governed ? "governing" : "off") + " · RealityTrace " + (state.status.realitytrace ? "observing" : "off") : "";
  renderCase(state.open_case);
  renderDecisions(state.decisions);
  renderDecideCards(state.decide_cards || []);
  renderMoves(state.moves);
  renderActions(state.actions, state.frame);
  $("settings-device").textContent = device ? device.label : "Not known";
  $("settings-paired").textContent = device ? new Date(device.paired_at).toLocaleString() : "";
  $("settings-seen").textContent = device && device.last_seen ? new Date(device.last_seen).toLocaleString() : "";
}

$("jump").addEventListener("click", () => { window.scrollTo({ top: 0, behavior: "auto" }); $("jump").hidden = true; });
$("sign-in").addEventListener("click", signIn);
$("signout").addEventListener("click", async () => {
  await post("/m/api/signout", {});
  closeStream();
  state = null;
  connectScreen();
  notice("Signed out on this phone. Use your passkey to sign in again.");
});
$("settings-toggle").addEventListener("click", () => { const panel = $("settings"); panel.hidden = !panel.hidden; });
boot();
`;

export function phonePage(nonce: string): string {
  const body = `<header>
<h1>Horizon</h1>
<p id="pill" class="pill" role="status" aria-live="polite" data-state="offline">Connecting…</p>
</header>
<main id="app" tabindex="-1">
<p id="notice" class="notice" aria-live="polite"></p>
<section id="connect" hidden>
<h2>Connect to Horizon</h2>
<p>Use your passkey to continue.</p>
<p><button id="sign-in" class="primary" type="button">Use your passkey</button></p>
</section>
<section id="off" hidden><h2>Remote control is off</h2><p id="off-text" class="muted"></p></section>
<section id="home" hidden>
<p id="status" class="muted"></p>
<div id="enrolment" class="card"></div>
<div id="case"></div>
<div id="decisions"></div>
<div id="decide-cards"></div>
<div id="moves"></div>
<div id="actions"></div>
<p><button id="settings-toggle" type="button">This phone</button></p>
<section id="settings" class="card" hidden>
<p>Device: <span id="settings-device"></span></p>
<p>Paired at: <span id="settings-paired"></span></p>
<p>Last seen: <span id="settings-seen"></span></p>
<p class="muted">Stop and Replace live on the desktop. Signing out here does not turn remote control off.</p>
<p><button id="signout" class="danger" type="button">Sign out on this phone</button></p>
</section>
<button id="jump" class="jump primary" type="button" hidden>Jump to latest</button>
</section>
</main>`;
  return shell(nonce, "Horizon remote", body, PHONE_SCRIPT);
}

const PAIR_SCRIPT = `
${SHARED}
const $ = (id) => document.getElementById(id);
const say = (text, kind) => { $("notice").textContent = text; $("notice").dataset.kind = kind || ""; };
let secret = null;
const fragment = new URLSearchParams(location.hash.slice(1));
secret = fragment.get("p");
// The secret leaves the address bar before anything else runs, so it never reaches history or a referrer.
history.replaceState(null, "", "/m/pair");

async function pair() {
  if (!window.PublicKeyCredential || !navigator.credentials) return say("Passkeys are not available in this browser.", "error");
  if (!secret) return say("This link is incomplete. Scan the QR on your desktop again.", "error");
  const value = secret;
  secret = null;
  say("Preparing…");
  const redeemed = await post("/m/api/pair/redeem", { secret: value });
  if (redeemed.status !== 200) return say(messageFor(redeemed.data, "This link is not valid."), "error");
  say("Use your passkey to continue.");
  await create(redeemed.data);
}

// The redeemed ticket stays valid for two minutes, so a closed or refused prompt (Safari refuses
// one that no tap started) is retried with a button instead of a new scan.
async function create(redeemed) {
  try {
    const options = redeemed.options;
    const credential = await navigator.credentials.create({ publicKey: {
      challenge: dec(options.challenge),
      rp: options.rp,
      user: { id: dec(options.user.id), name: options.user.name, displayName: options.user.displayName },
      pubKeyCredParams: options.pubKeyCredParams,
      authenticatorSelection: options.authenticatorSelection,
      attestation: "none",
      timeout: options.timeout,
    } });
    const finished = await post("/m/api/pair/finish", { ticket: redeemed.ticket, credential: credentialJSON(credential) });
    if (finished.status === 202) return waitForOperator(finished.data.pending_id);
    if (finished.status !== 200) return say(messageFor(finished.data, "The passkey could not be registered."), "error");
    location.replace("/m");
  } catch {
    say("The passkey prompt was closed.", "error");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "primary";
    retry.textContent = "Create passkey";
    retry.addEventListener("click", () => { retry.remove(); say("Use your passkey to continue."); void create(redeemed); }, { once: true });
    $("app").append(retry);
    retry.focus();
  }
}

// The passkey is registered but no controller has authorized it yet: the phone that is already paired must
// authorize it with its own passkey. Ask again every two seconds until it is authorized, or the window ends.
async function waitForOperator(pendingId) {
  say("Waiting for your paired phone to authorize this one.");
  for (let attempt = 0; attempt < 150; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const awaited = await post("/m/api/pair/await", { pending_id: pendingId });
    if (awaited.status === 200) return location.replace("/m");
    if (awaited.status !== 202) return say(messageFor(awaited.data, "The authorization is no longer valid. Refresh the QR on your desktop and scan again."), "error");
  }
  say("Your paired phone did not authorize this one in time. Refresh the QR on your desktop and scan again.", "error");
}

pair();
`;

export function pairPage(nonce: string): string {
  const body = `<header><h1>Horizon</h1></header>
<main id="app" tabindex="-1">
<section class="card">
<h2>Create a passkey for Horizon</h2>
<p>This phone will prove it is you with a passkey each time you open remote control. The link only lets you create that passkey once.</p>
</section>
<p id="notice" class="notice" aria-live="polite"></p>
</main>`;
  return shell(nonce, "Horizon remote: pair", body, PAIR_SCRIPT);
}

const BOOTSTRAP_SCRIPT = `
${SHARED}
const $ = (id) => document.getElementById(id);
const say = (text, kind) => { $("notice").textContent = text; $("notice").dataset.kind = kind || ""; };
const fragment = new URLSearchParams(location.hash.slice(1));
let token = fragment.get("t");
// The token leaves the address bar before anything else runs, so it never reaches history or a referrer.
history.replaceState(null, "", "/m/pair-bootstrap");

async function bootstrap() {
  if (!window.PublicKeyCredential || !navigator.credentials) return say("Passkeys are not available in this browser.", "error");
  if (!token) return say("This link is incomplete. Mint a new bootstrap token on the host.", "error");
  const value = token;
  token = null;
  say("Preparing…");
  const redeemed = await post("/m/api/bootstrap/redeem", { token: value });
  if (redeemed.status !== 200) return say(messageFor(redeemed.data, "This token is not valid."), "error");
  say("Use your passkey to enrol as operator.");
  await create(redeemed.data);
}

async function create(redeemed) {
  try {
    const options = redeemed.options;
    const credential = await navigator.credentials.create({ publicKey: {
      challenge: dec(options.challenge),
      rp: options.rp,
      user: { id: dec(options.user.id), name: options.user.name, displayName: options.user.displayName },
      pubKeyCredParams: options.pubKeyCredParams,
      authenticatorSelection: options.authenticatorSelection,
      attestation: "none",
      timeout: options.timeout,
    } });
    const finished = await post("/m/api/bootstrap/finish", { ticket: redeemed.ticket, credential: credentialJSON(credential) });
    if (finished.status !== 200) return say(messageFor(finished.data, "The passkey could not be registered."), "error");
    location.replace("/m");
  } catch {
    say("The passkey prompt was closed.", "error");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "primary";
    retry.textContent = "Create passkey";
    retry.addEventListener("click", () => { retry.remove(); say("Use your passkey to continue."); void create(redeemed); }, { once: true });
    $("app").append(retry);
    retry.focus();
  }
}

bootstrap();
`;

/** The headless bootstrap page (#141 S3c): the CLI-minted token arrives in the fragment (`#t=…`) and is exchanged once for an operator passkey. */
export function pairBootstrapPage(nonce: string): string {
  const body = `<header><h1>Horizon</h1></header>
<main id="app" tabindex="-1">
<section class="card">
<h2>Enrol as operator</h2>
<p>This link came from <code>godspeed pair --bootstrap</code> on the host. It creates the operator passkey once and then stops working.</p>
</section>
<p id="notice" class="notice" aria-live="polite"></p>
</main>`;
  return shell(nonce, "Horizon remote: bootstrap", body, BOOTSTRAP_SCRIPT);
}
