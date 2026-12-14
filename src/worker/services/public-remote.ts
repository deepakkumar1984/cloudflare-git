const ARTIFACTS_HOST = "artifacts.cloudflare.net";

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".localhost")
  );
}

function pinnedHttpsOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || isLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Canonical application origin. When an explicit non-localhost HTTPS origin is
 * configured (APP_URL / BETTER_AUTH_URL), pin it so an untrusted Host header
 * cannot redirect trustedOrigins, clone URLs, or import callbacks. Otherwise
 * (such as the localhost default in wrangler.jsonc on a workers.dev deploy),
 * derive the origin from the incoming request.
 */
export function resolveAppOrigin(
  requestUrl: string | undefined,
  configuredUrl?: string
): string {
  return (
    pinnedHttpsOrigin(configuredUrl) ??
    originOf(requestUrl) ??
    originOf(configuredUrl) ??
    "http://localhost:5173"
  );
}

/**
 * Artifacts remotes cannot use a custom domain or project slug: the remote is
 * always `<account>.artifacts.cloudflare.net/git/<namespace>/<repo>.git`.
 * When the app has a public origin, present clone URLs on that origin instead
 * (`<origin>/<group>/<project>.git` when the project path is known); the
 * Worker's Git proxy resolves and forwards them to the Artifacts remote.
 * Fake/local remotes are left untouched.
 */
export function publicGitRemote(
  remote: string | null,
  appUrl: string,
  projectPath?: { groupSlug: string; projectSlug: string }
): string | null {
  if (!remote) return remote;

  try {
    const source = new URL(remote);
    const host = source.hostname.toLowerCase();
    const isArtifacts =
      host === ARTIFACTS_HOST || host.endsWith(`.${ARTIFACTS_HOST}`);
    if (source.protocol !== "https:" || !isArtifacts) return remote;

    const origin = new URL(appUrl).origin;
    if (projectPath) {
      return `${origin}/${encodeURIComponent(projectPath.groupSlug)}/${encodeURIComponent(projectPath.projectSlug)}.git`;
    }
    return `${origin}${source.pathname}`;
  } catch {
    return remote;
  }
}
