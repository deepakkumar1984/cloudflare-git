import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import {
  account,
  groups,
  projects,
  user,
  type ProvisioningState,
  type Visibility,
} from "@db/schema";
import {
  SLUG_RE,
  configuredAppName,
  isProductionEnvironment,
} from "@shared/constants";
import { canReadGit, canViewProject, canWriteGit } from "@shared/permissions";
import {
  getGitStorage,
  isArtifactsErrorCode,
  stripTokenExpiry,
  type ArtifactsToken,
} from "@worker/artifacts";
import type { AppEnv } from "@worker/env";
import {
  BodyTooLargeError,
  capBody,
  contentLengthTooLarge,
} from "@worker/lib/limited-body";
import { checkRateLimit, consumeRateLimit } from "@worker/lib/rate-limit";
import { getUserProjectRole } from "@worker/services/access";
import { recordAudit } from "@worker/services/events";

export const gitProxyRoutes = new Hono<AppEnv>();
export const projectGitProxyRoutes = new Hono<AppEnv>();

const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPO_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const ARTIFACTS_HOST = "artifacts.cloudflare.net";
const ARTIFACTS_TOKEN_RE = /^art_v\d+_[A-Za-z0-9._-]{16,}(?:\?expires=\d+)?$/;
const MAX_PASSWORD_LENGTH = 128;
const EPHEMERAL_GIT_TOKEN_TTL_SECONDS = 120;
const GIT_AUTH_RATE_WINDOW_MS = 60_000;

const FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "content-length",
  "accept",
  "accept-encoding",
  "content-encoding",
  "git-protocol",
  "user-agent",
] as const;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

interface ProxyProjectRecord {
  id: string;
  groupId: string;
  visibility: Visibility;
  groupVisibility: Visibility;
  archivedAt: Date | null;
  groupArchivedAt: Date | null;
  provisioningState: ProvisioningState;
  remote: string | null;
  namespace: string;
  repoName: string;
}

interface AuthenticatedGitUser {
  id: string;
  isAdmin: boolean;
}

type ParsedGitAuth =
  | { kind: "passthrough"; header: string }
  | { kind: "credentials"; identifier: string; password: string }
  | { kind: "invalid" };

interface ValidatedGitOperation {
  method: "GET" | "HEAD" | "POST";
  operation: string;
  service: string | null;
  scope: "read" | "write";
  authorization: string;
}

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

function authChallenge(c: Context<AppEnv>, message: string): Response {
  const realm = configuredAppName(c.env.APP_NAME).replace(/["\\\r\n]/g, "");
  return proxyError(message, 401, {
    "WWW-Authenticate": `Basic realm="${realm}"`,
  });
}

function getWaitUntil(
  c: Context<AppEnv>
): ((promise: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return (promise) => ctx.waitUntil(promise);
  } catch {
    return undefined;
  }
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

function decodeBasicAuth(
  encoded: string
): { username: string; password: string } | null {
  try {
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const decoded = utf8Decoder.decode(bytes);
    const sep = decoded.indexOf(":");
    if (sep === -1) return null;
    return {
      username: decoded.slice(0, sep),
      password: decoded.slice(sep + 1),
    };
  } catch {
    return null;
  }
}

function parseGitAuthorization(header: string): ParsedGitAuth {
  const trimmed = header.trim();
  const bearerMatch = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (bearerMatch) {
    if (!ARTIFACTS_TOKEN_RE.test(bearerMatch[1]!)) {
      return { kind: "invalid" };
    }
    return {
      kind: "passthrough",
      header: `Bearer ${stripTokenExpiry(bearerMatch[1]!)}`,
    };
  }
  const basicMatch = /^Basic\s+(\S+)$/i.exec(trimmed);
  if (!basicMatch) {
    return { kind: "invalid" };
  }
  const creds = decodeBasicAuth(basicMatch[1]!);
  if (!creds) {
    return { kind: "invalid" };
  }
  const trimmedUser = creds.username.trim();
  if (trimmedUser === "" && creds.password === "") {
    return { kind: "invalid" };
  }
  if (ARTIFACTS_TOKEN_RE.test(creds.password)) {
    return {
      kind: "passthrough",
      header: `Basic ${btoa(`x:${stripTokenExpiry(creds.password)}`)}`,
    };
  }
  if (trimmedUser === "" || trimmedUser.toLowerCase() === "x") {
    return { kind: "invalid" };
  }
  return {
    kind: "credentials",
    identifier: trimmedUser,
    password: creds.password,
  };
}

function validateOperation(
  c: Context<AppEnv>,
  prefix: string
): ({ ok: true } & ValidatedGitOperation) | { ok: false; response: Response } {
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

  const service = new URL(c.req.url).searchParams.get("service");
  if (
    service &&
    service !== "git-upload-pack" &&
    service !== "git-receive-pack"
  ) {
    return { ok: false, response: proxyError("Unsupported Git service", 400) };
  }

  if (contentLengthTooLarge(c.req.raw)) {
    return {
      ok: false,
      response: proxyError("Request body is too large", 413),
    };
  }

  const authorization = c.req.header("authorization");
  if (!authorization) {
    return {
      ok: false,
      response: authChallenge(c, "Authentication required"),
    };
  }

  const scope: "read" | "write" =
    operation === "git-receive-pack" ||
    (operation === "info/refs" && service === "git-receive-pack")
      ? "write"
      : "read";

  return { ok: true, method, operation, service, scope, authorization };
}

async function authenticateBasicUser(
  c: Context<AppEnv>,
  identifier: string,
  password: string
): Promise<
  { ok: true; user: AuthenticatedGitUser } | { ok: false; response: Response }
> {
  const db = c.get("db");
  const production = isProductionEnvironment(c.env.ENVIRONMENT);
  const normalizedIdentifier = identifier.toLowerCase();
  const ip = c.req.header("cf-connecting-ip")?.trim() || "unknown";
  const pairKey = `git-auth-fail:${ip}:${normalizedIdentifier.slice(0, 120)}`;
  const ipKey = `git-auth-fail-ip:${ip}`;
  const acctKey = `git-auth-fail-acct:${normalizedIdentifier.slice(0, 120)}`;
  const pairLimit = production ? 10 : 50;
  const ipLimit = production ? 30 : 100;
  const acctLimit = production ? 20 : 100;

  const [pairCheck, ipCheck, acctCheck] = await Promise.all([
    checkRateLimit(db, pairKey, pairLimit, GIT_AUTH_RATE_WINDOW_MS),
    checkRateLimit(db, ipKey, ipLimit, GIT_AUTH_RATE_WINDOW_MS),
    checkRateLimit(db, acctKey, acctLimit, GIT_AUTH_RATE_WINDOW_MS),
  ]);
  if (!pairCheck.allowed || !ipCheck.allowed || !acctCheck.allowed) {
    const retryAfter = Math.max(
      pairCheck.retryAfterSeconds,
      ipCheck.retryAfterSeconds,
      acctCheck.retryAfterSeconds,
      1
    );
    return {
      ok: false,
      response: proxyError(
        "Too many failed authentication attempts. Wait a minute and try again.",
        429,
        { "Retry-After": String(retryAfter) }
      ),
    };
  }

  const recordFailure = async () => {
    await Promise.all([
      consumeRateLimit(db, pairKey, pairLimit, GIT_AUTH_RATE_WINDOW_MS),
      consumeRateLimit(db, ipKey, ipLimit, GIT_AUTH_RATE_WINDOW_MS),
      consumeRateLimit(db, acctKey, acctLimit, GIT_AUTH_RATE_WINDOW_MS),
    ]);
  };

  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    await recordFailure();
    return {
      ok: false,
      response: authChallenge(c, "Invalid username or password"),
    };
  }

  const [found] = await db
    .select({
      id: user.id,
      isAdmin: user.isAdmin,
      password: account.password,
    })
    .from(user)
    .leftJoin(
      account,
      and(eq(account.userId, user.id), eq(account.providerId, "credential"))
    )
    .where(
      normalizedIdentifier.includes("@")
        ? sql`lower(${user.email}) = ${normalizedIdentifier}`
        : eq(user.username, normalizedIdentifier)
    )
    .limit(1);

  if (!found?.password) {
    await hashPassword(password).catch(() => {});
    await recordFailure();
    return {
      ok: false,
      response: authChallenge(c, "Invalid username or password"),
    };
  }

  let valid = false;
  try {
    valid = await verifyPassword({ hash: found.password, password });
  } catch {
    valid = false;
  }
  if (!valid) {
    await recordFailure();
    return {
      ok: false,
      response: authChallenge(c, "Invalid username or password"),
    };
  }

  return { ok: true, user: { id: found.id, isAdmin: found.isAdmin } };
}

function attachStreamCleanup(
  body: ReadableStream<Uint8Array> | null,
  onComplete: () => Promise<void>,
  waitUntil?: (promise: Promise<unknown>) => void
): ReadableStream<Uint8Array> | null {
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const task = onComplete().catch(() => {});
    if (waitUntil) waitUntil(task);
  };
  if (!body) {
    cleanup();
    return null;
  }
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          cleanup();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        cleanup();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        cleanup();
      }
    },
  });
}

async function proxyGitRequest(
  c: Context<AppEnv>,
  validated: ValidatedGitOperation,
  lookupProject: () => Promise<ProxyProjectRecord | undefined>
): Promise<Response> {
  const db = c.get("db");
  const production = isProductionEnvironment(c.env.ENVIRONMENT);
  const ip = c.req.header("cf-connecting-ip")?.trim() || "unknown";
  const tokenIpKey = `git-token-fail-ip:${ip}`;
  const tokenIpLimit = production ? 30 : 100;

  const checkTokenRateLimit = async (): Promise<Response | null> => {
    const check = await checkRateLimit(
      db,
      tokenIpKey,
      tokenIpLimit,
      GIT_AUTH_RATE_WINDOW_MS
    );
    if (!check.allowed) {
      return proxyError(
        "Too many failed authentication attempts. Wait a minute and try again.",
        429,
        { "Retry-After": String(Math.max(1, check.retryAfterSeconds)) }
      );
    }
    return null;
  };
  const recordTokenFailure = () =>
    consumeRateLimit(db, tokenIpKey, tokenIpLimit, GIT_AUTH_RATE_WINDOW_MS);

  const parsedAuth = parseGitAuthorization(validated.authorization);
  if (parsedAuth.kind === "invalid") {
    const blocked = await checkTokenRateLimit();
    if (blocked) return blocked;
    await recordTokenFailure();
    return authChallenge(c, "Authentication required");
  }

  let authUser: AuthenticatedGitUser | null = null;
  if (parsedAuth.kind === "credentials") {
    const authResult = await authenticateBasicUser(
      c,
      parsedAuth.identifier,
      parsedAuth.password
    );
    if (!authResult.ok) return authResult.response;
    authUser = authResult.user;
  } else {
    const blocked = await checkTokenRateLimit();
    if (blocked) return blocked;
  }

  const rejectPassthrough = async (): Promise<Response> => {
    await recordTokenFailure();
    return authChallenge(c, "Authentication required");
  };

  const project = await lookupProject();
  if (!project || project.namespace !== c.env.ARTIFACTS_NAMESPACE) {
    if (parsedAuth.kind === "passthrough") return rejectPassthrough();
    return proxyError("Not found", 404);
  }

  const remote = artifactsRemoteUrl(project.remote);
  if (!remote) {
    if (parsedAuth.kind === "passthrough") return rejectPassthrough();
    return proxyError("Not found", 404);
  }

  const remotePath = remote.pathname.replace(/\/+$/, "");
  if (!remotePath.endsWith(`/${project.repoName}.git`)) {
    if (parsedAuth.kind === "passthrough") return rejectPassthrough();
    return proxyError("Not found", 404);
  }

  let upstreamAuth: string;
  let ephemeralToken: ArtifactsToken | null = null;

  if (parsedAuth.kind === "passthrough") {
    if (
      project.provisioningState !== "ready" ||
      (validated.scope === "write" &&
        (project.archivedAt || project.groupArchivedAt))
    ) {
      return rejectPassthrough();
    }
    upstreamAuth = parsedAuth.header;
  } else {
    const role = await getUserProjectRole(db, project, authUser!);
    if (
      !canViewProject(role, project.visibility, true, project.groupVisibility)
    ) {
      return proxyError("Not found", 404);
    }
    if (validated.scope === "read") {
      if (!canReadGit(role)) {
        return proxyError(
          "You do not have permission to read this repository",
          403
        );
      }
    } else {
      if (!canWriteGit(role)) {
        return proxyError(
          "You do not have permission to push to this repository",
          403
        );
      }
      if (project.archivedAt || project.groupArchivedAt) {
        return proxyError("Archived repositories are read-only", 403);
      }
    }
    if (project.provisioningState !== "ready") {
      return proxyError("Repository is not ready", 503);
    }

    const storage = getGitStorage(c.env);
    try {
      ephemeralToken = await storage.createToken(
        project.repoName,
        validated.scope,
        EPHEMERAL_GIT_TOKEN_TTL_SECONDS
      );
    } catch (error) {
      if (isArtifactsErrorCode(error, "NOT_FOUND")) {
        return proxyError("Not found", 404);
      }
      console.error("git_proxy_token_create_failed", error);
      return proxyError("Git storage is unreachable", 502);
    }
    await recordAudit(db, {
      actorId: authUser!.id,
      projectId: project.id,
      action: "git_proxy.ephemeral_token_issued",
      detail: {
        scope: validated.scope,
        operation: validated.operation,
        tokenId: ephemeralToken.id,
      },
      ipAddress: ip === "unknown" ? null : ip,
    }).catch(() => {});
    upstreamAuth = `Bearer ${ephemeralToken.plaintext}`;
  }

  const revokeEphemeral = async () => {
    if (!ephemeralToken) return;
    await getGitStorage(c.env)
      .revokeToken(project.repoName, ephemeralToken.id)
      .catch(() => false);
  };

  const upstream = new URL(remote.toString());
  upstream.pathname = `${remotePath}/${validated.operation}`;
  if (validated.service) {
    upstream.searchParams.set("service", validated.service);
  }

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    // When wrapping the response body to revoke an ephemeral token on stream
    // completion, Fetch decompresses gzip responses on JS reads; omit
    // Accept-Encoding so upstream sends uncompressed bytes directly.
    if (ephemeralToken && name === "accept-encoding") continue;
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  headers.set("authorization", upstreamAuth);

  let response: Response;
  try {
    response = await fetch(
      upstream,
      validated.method === "POST"
        ? {
            method: validated.method,
            headers,
            body: capBody(c.req.raw.body),
            redirect: "manual",
          }
        : {
            method: validated.method,
            headers,
            redirect: "manual",
          }
    );
  } catch (error) {
    await revokeEphemeral();
    if (error instanceof BodyTooLargeError) {
      return proxyError("Request body is too large", 413);
    }
    return proxyError("Git storage is unreachable", 502);
  }

  if (response.status === 401 && parsedAuth.kind === "passthrough") {
    await response.body?.cancel().catch(() => {});
    return rejectPassthrough();
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    await revokeEphemeral();
    return proxyError("Git storage redirect refused", 502);
  }

  // Stream Artifacts' response straight back using an explicit response header
  // allowlist so unexpected upstream headers are never forwarded on this origin.
  const responseHeaders = new Headers();
  const contentType = response.headers.get("content-type");
  if (contentType) responseHeaders.set("content-type", contentType);
  if (!ephemeralToken || !response.body) {
    const contentEncoding = response.headers.get("content-encoding");
    if (contentEncoding) {
      responseHeaders.set("content-encoding", contentEncoding);
    }
    const contentLength = response.headers.get("content-length");
    if (contentLength) {
      responseHeaders.set("content-length", contentLength);
    }
  }
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  if (response.status === 401) {
    const realm = configuredAppName(c.env.APP_NAME).replace(/["\\\r\n]/g, "");
    responseHeaders.set("WWW-Authenticate", `Basic realm="${realm}"`);
  }

  const body = ephemeralToken
    ? attachStreamCleanup(response.body, revokeEphemeral, getWaitUntil(c))
    : response.body;

  return new Response(body, {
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

  return proxyGitRequest(c, validated, async () => {
    if (namespace !== c.env.ARTIFACTS_NAMESPACE) return undefined;
    const [project] = await c
      .get("db")
      .select({
        id: projects.id,
        groupId: projects.groupId,
        visibility: projects.visibility,
        groupVisibility: groups.visibility,
        archivedAt: projects.archivedAt,
        groupArchivedAt: groups.archivedAt,
        provisioningState: projects.provisioningState,
        remote: projects.artifactsRemote,
        namespace: projects.artifactsNamespace,
        repoName: projects.artifactsRepoName,
      })
      .from(projects)
      .innerJoin(groups, eq(projects.groupId, groups.id))
      .where(
        and(
          eq(projects.artifactsNamespace, namespace),
          eq(projects.artifactsRepoName, repoName)
        )
      )
      .limit(1);
    return project;
  });
}

/**
 * Clean project-slug Git remote at `/<groupSlug>/<projectSlug>.git/*`.
 * Resolves the group and project in D1 and transparently forwards Git
 * smart-HTTP endpoints to the project's stored Artifacts remote. Accepts
 * either a user's account username/email + password (verified in D1 and
 * exchanged for a short-lived, scope-matched Artifacts token) or a direct
 * Artifacts token.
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

  return proxyGitRequest(c, validated, async () => {
    const [project] = await c
      .get("db")
      .select({
        id: projects.id,
        groupId: projects.groupId,
        visibility: projects.visibility,
        groupVisibility: groups.visibility,
        archivedAt: projects.archivedAt,
        groupArchivedAt: groups.archivedAt,
        provisioningState: projects.provisioningState,
        remote: projects.artifactsRemote,
        namespace: projects.artifactsNamespace,
        repoName: projects.artifactsRepoName,
      })
      .from(projects)
      .innerJoin(groups, eq(projects.groupId, groups.id))
      .where(and(eq(groups.slug, groupSlug), eq(projects.slug, projectSlug)))
      .limit(1);
    return project;
  });
}

gitProxyRoutes.all("/:namespace/:repo/*", handleLegacyGitProxy);
projectGitProxyRoutes.all(
  "/:groupSlug/:repo{.+\\.git}/*",
  handleProjectGitProxy
);
