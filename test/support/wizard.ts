import type { HorizonApplication } from "../../src/app.ts";
import { writeWizard } from "../../src/capabilities/workspace-records.ts";

/** Marks the first-run wizard complete for the application's operator, for tests about the checklist and case form after it (#148). */
export async function completeWizard(application: HorizonApplication): Promise<void> {
  await writeWizard(application.runtime.runtime.store, {
    tenant: application.caller.tenant,
    operator: application.caller.actor.id,
    state: {
      identity: { method: "loopback_passkey", tailscale: false },
      provider: { choice: "skip_to_inspect" },
      project: { name: "default", path: "/" },
      decisions: ["identity:loopback_passkey", "tailscale:false", "provider:skip_to_inspect", "project:default"],
      completed_at: "2026-11-06T10:00:00.000Z",
    },
  });
}
