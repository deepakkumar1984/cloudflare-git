import { and, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { groups, projects } from "@db/schema";
import { SLUG_RE, configuredAppName } from "@shared/constants";
import type { AppEnv } from "@worker/env";
import {
  BodyTooLargeError,
  capBody,
  contentLengthTooLarge,
} from "@worker/lib/limited-body";

export const gitProxyRoutes = new Hono<AppEnv>();
export const projectGitProxyRoutes = new Hono<AppEnv>();

const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPO_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const ARTIFACTS_HOST = "artifacts.cloudflare.net";

const FORWARDED_REQUEST_HEADERS = [
  "authorization",
  "content-type",
  "content-length",
  "accept",
  "accept-encoding",
  "content-encoding",
  "git-protocol",
  "user-agent",
] as const;

function proxyError(
  message: string,
  status: number,
  extraHeaders?: HeadersInit
): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function artifactsRemoteUrl(remote: string | null): URL | null {
  if (!remote) return null;

  try {
    const url = new URL(remote);
    const host = url.hostname.toLowerCase();
    const isArtifacts =
      host === ARTIFACTS_HOST || host.endsWith(`.${ARTIFACTS_HOST}`);
    if (url.protocol !== "https:" || !isArtifacts) return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function validateOperation(
  c: Context<AppEnv>,
  prefix: string
):
  | { ok: true; method: "GET" | "HEAD" | "POST"; operation: string }
  | { ok: false; response: Response } {
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return { ok: false, response: proxyError("Method not allowed", 405) };
  }

  if (!c.req.path.startsWith(prefix)) {
    return { ok: false, response: proxyError("Not found", 404) };
  }
  const operation = c.req.path.slice(prefix.length);
  const supported =
    method === "POST"
      ? operation === "git-upload-pack" || operation === "git-receive-pack"
      : operation === "info/refs";
  if (!supported) {
    return { ok: false, response: proxyError("Not found", 404) };
  }

  if (!c.req.header("authorization")) {
    return {
      ok: false,
      response: proxyError("Authentication required", 401, {
        "WWW-Authenticate": `Basic realm="${configuredAppName(c.env.APP_NAME)}"`,
      }),
    };
  }

  return { ok: true, method, operation };
}

async function forwardToArtifactsRemote(
  c: Context<AppEnv>,
  method: "GET" | "HEAD" | "POST",
  operation: string,
  target: { remote: string | null; repoName: string } | undefined
): Promise<Response> {
  const remote = artifactsRemoteUrl(target?.remote ?? null);
  if (!remote || !target) return proxyError("Not found", 404);

  const remotePath = remote.pathname.replace(/\/+$/, "");
  if (!remotePath.endsWith(`/${target.repoName}.git`)) {
    return proxyError("Not found", 404);
  }

  const requestUrl = new URL(c.req.url);
  const upstream = new URL(remote.toString());
  upstream.pathname = `${remotePath}/${operation}`;
  const service = requestUrl.searchParams.get("service");
  if (service) {
    if (service !== "git-upload-pack" && service !== "git-receive-pack") {
      return proxyError("Unsupported Git service", 400);
    }
    upstream.searchParams.set("service", service);
  }

  if (contentLengthTooLarge(c.req.raw)) {
    return proxyError("Request body is too large", 413);
  }

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }

  let response: Response;
  try {
    response = await fetch(
      upstream,
      method === "POST"
        ? {
            method,
            headers,
            body: capBody(c.req.raw.body),
            redirect: "manual",
          }
        : {
            method,
            headers,
            redirect: "manual",
          }
    );
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return proxyError("Request body is too large", 413);
    }
    return proxyError("Git storage is unreachable", 502);
  }

  // Stream Artifacts' response straight back. Copying the headers preserves
  // Git's advertisement/pack content types and transport encoding.
  const responseHeaders = new Headers(response.headers);
  responseHeaders.delete("set-cookie");
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

/**
 * Legacy Artifacts-shaped Git proxy at `/git/<namespace>/<repo>.git/*`. Kept so
 * existing clones continue working alongside `/<group>/<project>.git`.
 */
async function handleLegacyGitProxy(c: Context<AppEnv>): Promise<Response> {
  const namespace = c.req.param("namespace") ?? "";
  const repoSegment = c.req.param("repo") ?? "";

  if (!NAMESPACE_RE.test(namespace) || !repoSegment.endsWith(".git")) {
    return proxyError("Not found", 404);
  }
  const repoName = repoSegment.slice(0, -4);
  if (!REPO_RE.test(repoName)) return proxyError("Not found", 404);

  // Hono does not expose the unnamed trailing wildcard as a path param, so
  // derive the Git operation from the mounted path.
  const validated = validateOperation(c, `/git/${namespace}/${repoSegment}/`);
  if (!validated.ok) return validated.response;

  if (namespace !== c.env.ARTIFACTS_NAMESPACE) {
    return proxyError("Not found", 404);
  }

  const [project] = await c
    .get("db")
    .select({ remote: projects.artifactsRemote })
    .from(projects)
    .where(
      and(
        eq(projects.artifactsNamespace, namespace),
        eq(projects.artifactsRepoName, repoName)
      )
    )
    .limit(1);

  return forwardToArtifactsRemote(
    c,
    validated.method,
    validated.operation,
    project ? { remote: project.remote, repoName } : undefined
  );
}

/**
 * Clean project-slug Git remote at `/<groupSlug>/<projectSlug>.git/*`.
 * Resolves the group and project in D1 and transparently forwards Git
 * smart-HTTP endpoints to the project's stored Artifacts remote. Artifacts
 * tokens still authenticate every request; the proxy never mints or stores
 * credentials.
 */
async function handleProjectGitProxy(c: Context<AppEnv>): Promise<Response> {
  const rawGroupSlug = c.req.param("groupSlug") ?? "";
  const repoSegment = c.req.param("repo") ?? "";
  if (!repoSegment.endsWith(".git")) {
    return proxyError("Not found", 404);
  }

  const groupSlug = rawGroupSlug.toLowerCase();
  const projectSlug = repoSegment.slice(0, -4).toLowerCase();
  if (!SLUG_RE.test(groupSlug) || !SLUG_RE.test(projectSlug)) {
    return proxyError("Not found", 404);
  }

  const validated = validateOperation(c, `/${rawGroupSlug}/${repoSegment}/`);
  if (!validated.ok) return validated.response;

  const [project] = await c
    .get("db")
    .select({
      remote: projects.artifactsRemote,
      namespace: projects.artifactsNamespace,
      repoName: projects.artifactsRepoName,
    })
    .from(projects)
    .innerJoin(groups, eq(projects.groupId, groups.id))
    .where(and(eq(groups.slug, groupSlug), eq(projects.slug, projectSlug)))
    .limit(1);

  if (!project || project.namespace !== c.env.ARTIFACTS_NAMESPACE) {
    return proxyError("Not found", 404);
  }

  return forwardToArtifactsRemote(c, validated.method, validated.operation, {
    remote: project.remote,
    repoName: project.repoName,
  });
}

gitProxyRoutes.all("/:namespace/:repo/*", handleLegacyGitProxy);
projectGitProxyRoutes.all(
  "/:groupSlug/:repo{.+\\.git}/*",
  handleProjectGitProxy
);
