import { count, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { user } from "@db/schema";
import {
  configuredAppName,
  isProductionEnvironment,
  publicSignupAllowed,
} from "@shared/constants";
import { useFakeArtifacts } from "./artifacts";
import type { AppEnv } from "./env";
import { errorResponse } from "./middleware/context";
import {
  csrfMiddleware,
  requestContext,
  requestIdMiddleware,
  securityHeaders,
  sessionMiddleware,
} from "./middleware/context";
import { mountApiRoutes } from "./routes";
import { gitProxyRoutes, projectGitProxyRoutes } from "./routes/git-proxy";
import { importProxyRoutes } from "./routes/import-proxy";
import { AppError } from "./lib/errors";
import { checkRateLimit, consumeRateLimit } from "./lib/rate-limit";

const SIGNIN_ACCOUNT_WINDOW_MS = 60_000;

async function extractSignInIdentifier(
  request: Request,
  field: "email" | "username"
): Promise<string | null> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const text = await request.clone().text();
      const value = new URLSearchParams(text).get(field)?.trim();
      return value ? value.toLowerCase().slice(0, 120) : null;
    }
    const body = (await request.clone().json()) as Record<string, unknown>;
    const value = typeof body?.[field] === "string" ? body[field].trim() : "";
    return value ? value.toLowerCase().slice(0, 120) : null;
  } catch {
    return null;
  }
}

export function createApp() {
  const app = new Hono<AppEnv>();

  const apiBodyLimit = bodyLimit({
    maxSize: 2 * 1_024 * 1_024,
    onError: (c) =>
      c.json(
        {
          error: {
            code: "TOO_LARGE",
            message: "Request body is too large",
          },
        },
        413
      ),
  });

  app.use("/api/*", requestIdMiddleware, securityHeaders, requestContext);
  app.use("/api/*", async (c, next) => {
    // import-proxy enforces its own 64 MiB Git smart-HTTP body cap.
    if (c.req.path.startsWith("/api/v1/import-proxy/")) {
      await next();
      return;
    }
    return apiBodyLimit(c, next);
  });

  app.get("/api/meta", async (c) => {
    const [existing] = await c.get("db").select({ value: count() }).from(user);
    return c.json({
      appName: configuredAppName(c.env.APP_NAME),
      signupOpen: publicSignupAllowed(
        c.env.ENVIRONMENT,
        c.env.ALLOW_PUBLIC_SIGNUP,
        (existing?.value ?? 0) > 0
      ),
    });
  });

  app.get("/api/health", async (c) => {
    try {
      await c.env.DB.prepare("select 1 as ok").first();
      const production = isProductionEnvironment(c.env.ENVIRONMENT);
      return c.json({
        ok: true,
        time: new Date().toISOString(),
        // Local and E2E checks read the adapter mode. Production stays quiet.
        ...(production
          ? {}
          : {
              environment: c.env.ENVIRONMENT,
              artifacts: useFakeArtifacts(c.env) ? "fake" : "live",
            }),
      });
    } catch (error) {
      console.error("health_check_failed", error);
      return c.json(
        { ok: false, error: { code: "DATABASE_UNAVAILABLE" } },
        503
      );
    }
  });

  // The Git smart-HTTP proxy is called by Artifacts, not by a browser, so it
  // must run before session and CSRF middleware. The opaque path token is the
  // only credential; it is short-lived and scoped to one import.
  app.route("/api/v1/import-proxy", importProxyRoutes);

  // Public clone/push URLs on the app's own domain (`/<group>/<project>.git`
  // and legacy `/git/<namespace>/<repo>.git`). Git clients authenticate with
  // HTTP Basic account credentials (exchanged for an ephemeral Artifacts token
  // after permission checks) or a direct Artifacts token, not browser sessions
  // or CSRF tokens, so this sits outside the API middleware. The proxy only
  // forwards smart-HTTP operations and validates the repository path against
  // the database.
  app.use("/git/*", requestIdMiddleware, securityHeaders, requestContext);
  app.route("/git", gitProxyRoutes);

  app.all("/api/auth/is-username-available", async (c) => {
    const [existing] = await c.get("db").select({ value: count() }).from(user);
    const signupOpen = publicSignupAllowed(
      c.env.ENVIRONMENT,
      c.env.ALLOW_PUBLIC_SIGNUP,
      (existing?.value ?? 0) > 0
    );
    if (!signupOpen) {
      const session = await c
        .get("auth")
        .api.getSession({ headers: c.req.raw.headers });
      if (!session) {
        return c.json(
          { error: { code: "SIGNUP_CLOSED", message: "Sign up is closed" } },
          403
        );
      }
    }
    return c.get("auth").handler(c.req.raw);
  });

  // Block closed signups before Better Auth checks username/email uniqueness
  // or hashes the password so closed instances never leak account existence.
  app.post("/api/auth/sign-up/email", async (c) => {
    const [existing] = await c.get("db").select({ value: count() }).from(user);
    const signupOpen = publicSignupAllowed(
      c.env.ENVIRONMENT,
      c.env.ALLOW_PUBLIC_SIGNUP,
      (existing?.value ?? 0) > 0
    );
    if (!signupOpen) {
      return c.json(
        {
          code: "SIGNUP_CLOSED",
          message: "Sign up is closed",
          error: { code: "SIGNUP_CLOSED", message: "Sign up is closed" },
        },
        403
      );
    }
    return c.get("auth").handler(c.req.raw);
  });

  // IP-independent per-account failure throttling on web sign-in, matching
  // git-proxy Basic auth so distributed spraying cannot bypass per-IP rules.
  const handleThrottledSignIn =
    (field: "email" | "username") => async (c: Context<AppEnv>) => {
      const identifier = await extractSignInIdentifier(c.req.raw, field);
      if (!identifier) {
        return c.get("auth").handler(c.req.raw);
      }
      const db = c.get("db");
      const [found] = await db
        .select({ id: user.id })
        .from(user)
        .where(
          field === "email"
            ? sql`lower(${user.email}) = ${identifier}`
            : eq(user.username, identifier)
        )
        .limit(1);
      const acctKey = found
        ? `auth-signin-acct:u:${found.id}`
        : `auth-signin-acct:raw:${identifier}`;
      const acctLimit = isProductionEnvironment(c.env.ENVIRONMENT) ? 20 : 100;
      const check = await checkRateLimit(
        db,
        acctKey,
        acctLimit,
        SIGNIN_ACCOUNT_WINDOW_MS
      );
      if (!check.allowed) {
        c.header("Retry-After", String(Math.max(1, check.retryAfterSeconds)));
        return c.json(
          {
            code: "RATE_LIMITED",
            message:
              "Too many failed sign-in attempts. Wait a minute and try again.",
            error: {
              code: "RATE_LIMITED",
              message:
                "Too many failed sign-in attempts. Wait a minute and try again.",
            },
          },
          429
        );
      }
      const response = await c.get("auth").handler(c.req.raw);
      if (response.status === 401) {
        await consumeRateLimit(
          db,
          acctKey,
          acctLimit,
          SIGNIN_ACCOUNT_WINDOW_MS
        );
      }
      return response;
    };

  app.post("/api/auth/sign-in/email", handleThrottledSignIn("email"));
  app.post("/api/auth/sign-in/username", handleThrottledSignIn("username"));

  app.all("/api/auth/*", (c) => c.get("auth").handler(c.req.raw));

  app.use("/api/v1/*", sessionMiddleware, csrfMiddleware);
  mountApiRoutes(app);

  app.all("/api/*", (c) =>
    c.json(
      { error: { code: "NOT_FOUND", message: "API route not found" } },
      404
    )
  );

  app.use(
    "/:groupSlug/:repo{.+\\.git}/*",
    requestIdMiddleware,
    securityHeaders,
    requestContext
  );
  app.route("/", projectGitProxyRoutes);

  app.onError((error, _c) => {
    if (error instanceof AppError) return errorResponse(error);
    return errorResponse(error);
  });

  return app;
}
