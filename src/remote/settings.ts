/**
 * Remote settings come from the environment only (`HORIZON_REMOTE_PORT`, `HORIZON_REMOTE_PUBLIC_URL`),
 * never from `config/horizon.toml`, so the cockpit's configuration semantics are untouched.
 */
export type AuthorityProfile = "hardened" | "rootless_dev";

export interface RemoteSettings {
  /** The loopback port the phone listener binds. 0 asks the OS for one (tests). */
  readonly port: number;
  /** The public HTTPS origin a tunnel or proxy serves, or null for this machine only. */
  readonly publicUrl: string | null;
  /** Optional explicit Cell security posture (`hardened` or `rootless_dev`). */
  readonly authorityProfile?: AuthorityProfile;
  /** Explicit override (`--allow-rootless-remote`) permitting non-loopback remote binding under `rootless_dev`. */
  readonly allowRootlessRemote?: boolean;
  /** The headless bootstrap file to redeem (#141 S3c), from `HORIZON_BOOTSTRAP_FILE`, or null when unset. */
  readonly bootstrapFile?: string | null;
}

export const REMOTE_DEFAULT_PORT = 4320;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

export function isLoopbackOrigin(origin: string): boolean {
  return isLoopbackHost(new URL(origin).hostname);
}

export function allowRootlessRemoteFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.HORIZON_ALLOW_ROOTLESS_REMOTE?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function authorityProfileFromEnv(env: Record<string, string | undefined> = process.env): AuthorityProfile {
  const explicit = env.HORIZON_AUTHORITY_PROFILE?.trim();
  if (explicit === "hardened" || explicit === "rootless_dev") return explicit;
  if (explicit !== undefined && explicit !== "") {
    throw new Error(`REMOTE: HORIZON_AUTHORITY_PROFILE must be 'hardened' or 'rootless_dev', got '${explicit}'`);
  }
  const assurance = env.HORIZON_APPROVAL_ASSURANCE?.trim();
  const gwMode = env.HORIZON_GATEWAY_MODE?.trim();
  if (assurance === "INSECURE" || assurance === "unisolated-development" || gwMode === "unisolated-development") {
    return "rootless_dev";
  }
  return "hardened";
}

export function assertRemoteBindingAllowed(options: {
  readonly authorityProfile: AuthorityProfile;
  readonly publicUrl: string | null;
  readonly bindHost?: string;
  readonly allowRootlessRemote?: boolean;
}): void {
  if (options.authorityProfile !== "rootless_dev" || options.allowRootlessRemote) return;
  if (options.publicUrl !== null && !isLoopbackOrigin(options.publicUrl)) {
    throw new Error(
      `REMOTE: rootless_dev posture refuses non-loopback remote/tailscale binding (${options.publicUrl}); upgrade to a hardened gateway cell or pass --allow-rootless-remote`,
    );
  }
  if (options.bindHost !== undefined && !isLoopbackHost(options.bindHost)) {
    throw new Error(
      `REMOTE: rootless_dev posture refuses non-loopback bind_host (${options.bindHost}); upgrade to a hardened gateway cell or pass --allow-rootless-remote`,
    );
  }
}

export function remoteSettings(env: Record<string, string | undefined> = process.env): RemoteSettings {
  const rawPort = env.HORIZON_REMOTE_PORT?.trim();
  const port = rawPort === undefined || rawPort === "" ? REMOTE_DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("REMOTE: HORIZON_REMOTE_PORT must be an integer port");
  const rawUrl = env.HORIZON_REMOTE_PUBLIC_URL?.trim();
  const publicUrl = rawUrl === undefined || rawUrl === "" ? null : publicOriginOf(rawUrl);
  assertRemoteBindingAllowed({
    authorityProfile: authorityProfileFromEnv(env),
    publicUrl,
    allowRootlessRemote: allowRootlessRemoteFromEnv(env),
  });
  const rawBootstrap = env.HORIZON_BOOTSTRAP_FILE?.trim();
  return { port, publicUrl, bootstrapFile: rawBootstrap === undefined || rawBootstrap === "" ? null : rawBootstrap };
}

/** An origin only: HTTPS, or plain HTTP on localhost for testing. No path, query or credentials. */
export function publicOriginOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("REMOTE: the public URL is not a URL");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("REMOTE: the public URL must be https://");
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("REMOTE: the public URL must be an origin with no path, query or credentials");
  }
  return url.origin;
}
