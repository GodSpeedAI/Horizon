/** What the desk reads from Workbench to show who would take a step: rows a fake workshop answers with. */
export function readRows(model: () => string = () => "model-a", workspaces: readonly string[] = ["", "ws-1"], sessions: readonly string[] = ["", "session-1"]) {
  return async (name: string): Promise<{ key: string; value: unknown }[]> => {
    if (name === "model-config") return [{ key: "current", value: { providerId: "p", baseURL: "http://m", model: model() } }];
    if (name === "experts") return [{ key: "current", value: { experts: new Proxy({}, { get: () => ({ name: "Builder" }) }) } }];
    if (name === "workspaces") return workspaces.map((id) => ({ key: `record/${id}`, value: { title: "web" } }));
    if (name === "sessions") return sessions.map((id) => ({ key: `local/${id}`, value: { workspaceId: workspaces.at(-1) } }));
    return [];
  };
}

/** Workbench's answer about what would run. The digest changes with anything in it, as the real one does. */
export function definitionFor(model: string, name = "Builder", workspaceId = "ws-1", instructions = "Build it well.") {
  return { digest: `${name}|${instructions}|${model}|${workspaceId}`, name, instructions, tools: ["read", "edit"], model: { providerId: "p", baseURL: "http://m", model }, workspaceId, access: "Can change files and run commands", maxSteps: 8 };
}
/** The fake's answer to "what would run"; undefined for every other request. */
export function agentAnswer(capability: string, input: unknown, model = "model-a") {
  const agent = (input as { agent?: { workspaceId?: string; sessionId?: string } } | null)?.agent;
  return capability === "case.handoff.status" && agent !== undefined ? { handoffs: [], agent: definitionFor(model, "Builder", agent.workspaceId ?? "ws-1") } : undefined;
}
