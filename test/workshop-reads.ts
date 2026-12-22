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
