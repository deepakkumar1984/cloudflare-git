import { readFileSync, writeFileSync } from "node:fs";

export const PROJECT_CONFIG_FILE = ".cloudflare-git.json";
export const WRANGLER_CONFIG_FILE = "wrangler.jsonc";
export const COMPATIBILITY_DATE = "2026-11-10";

export type ProjectConfig = {
  workerName: string;
  appName: string;
  d1Name: string;
  d1Id: string;
  artifactsNamespace: string;
  /** Public origin used when setup deploys. Local dev keeps localhost. */
  appUrl: string;
  customDomain: string | null;
  accountId: string | null;
};

export type WranglerDeployConfig = {
  name?: string;
  account_id?: string;
  routes?: Array<string | { pattern?: string; custom_domain?: boolean }>;
  vars?: Record<string, string | undefined>;
};

export type DeployConfig = {
  appUrl: string;
  appName: string | null;
  accountId: string | null;
  varOverrides: string[];
};

const RESOURCE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOST_NAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT_ID = /^[0-9a-f]{32}$/i;

export function normalizeResourceName(value: string, label: string): string {
  const name = value.trim().toLowerCase();
  if (!RESOURCE_NAME.test(name)) {
    throw new Error(
      `${label} must use lowercase letters, numbers, and hyphens, and must not start or end with a hyphen`
    );
  }
  return name;
}

export function normalizeAppName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 40) {
    throw new Error("App name must be 1–40 characters");
  }
  if (
    [...name].some(
      (char) => char.charCodeAt(0) < 32 || char === '"' || char === "\\"
    )
  ) {
    throw new Error("App name cannot contain quotes or control characters");
  }
  return name;
}

export function normalizeCustomDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/\.$/, "");
  if (!domain) return null;
  if (
    domain.includes("://") ||
    domain.includes("/") ||
    !HOST_NAME.test(domain)
  ) {
    throw new Error(
      "Custom domain must be a hostname such as git.example.com, without a scheme or path"
    );
  }
  return domain;
}

export function normalizeAppUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("App URL must be an http(s) origin");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      "App URL must be an origin, without a user, query, or hash"
    );
  }
  if (url.pathname !== "/") {
    throw new Error("App URL must not include a path");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("App URL must start with https://");
  }
  if (url.protocol === "http:" && url.hostname !== "localhost") {
    throw new Error("Only localhost may use http://");
  }
  return url.origin;
}

export function normalizeAccountId(
  value: string | null | undefined
): string | null {
  const id = value?.trim() ?? "";
  if (!id) return null;
  if (!ACCOUNT_ID.test(id))
    throw new Error("Cloudflare account id is not valid");
  return id;
}

export function normalizeD1Id(value: string): string {
  const id = value.trim().toLowerCase();
  if (!UUID.test(id)) throw new Error("D1 database id must be a UUID");
  return id;
}

export function defaultPublicUrl(
  workerName: string,
  customDomain: string | null,
  workersSubdomain: string | null
): string {
  if (customDomain) return `https://${customDomain}`;
  if (workersSubdomain) {
    return `https://${workerName}.${workersSubdomain}.workers.dev`;
  }
  return "";
}

export function parseD1CreateId(output: string): string | null {
  const matches = output.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
  );
  return matches?.at(-1)?.toLowerCase() ?? null;
}

export function workflowName(workerName: string): string {
  return `${workerName}-push-sync`;
}

export function wranglerConfigObject(
  config: ProjectConfig
): Record<string, unknown> {
  const syncName = workflowName(config.workerName);
  const object: Record<string, unknown> = {
    $schema: "node_modules/wrangler/config-schema.json",
    name: config.workerName,
  };
  if (config.accountId) object.account_id = config.accountId;
  object.main = "./src/worker/index.ts";
  object.compatibility_date = COMPATIBILITY_DATE;
  object.compatibility_flags = ["nodejs_compat"];
  object.upload_source_maps = true;
  object.workers_dev = !config.customDomain;
  object.preview_urls = false;
  object.assets = {
    not_found_handling: "single-page-application",
    run_worker_first: ["/api/*", "/git/*", "/*.git/*"],
  };
  if (config.customDomain) {
    object.routes = [{ pattern: config.customDomain, custom_domain: true }];
  }
  object.vars = {
    APP_NAME: config.appName,
    APP_URL: "http://localhost:5173",
    BETTER_AUTH_URL: "http://localhost:5173",
    ADMIN_EMAILS: "",
    ARTIFACTS_NAMESPACE: config.artifactsNamespace,
  };
  object.artifacts = [
    {
      binding: "ARTIFACTS",
      namespace: config.artifactsNamespace,
      remote: true,
    },
  ];
  object.d1_databases = [
    {
      binding: "DB",
      database_name: config.d1Name,
      database_id: config.d1Id,
      migrations_dir: "src/db/migrations",
      remote: true,
    },
  ];
  object.workflows = [
    {
      name: syncName,
      binding: "PUSH_SYNC",
      class_name: "PushSyncWorkflow",
    },
  ];
  object.triggers = {
    crons: ["*/10 * * * *"],
    events: [
      {
        type: "cf.artifacts.repo.pushed",
        filter: { namespace: config.artifactsNamespace },
        targets: [{ type: "workflow", workflow_name: syncName }],
      },
    ],
  };
  object.observability = {
    enabled: true,
    logs: { enabled: true, invocation_logs: false },
  };
  return object;
}

export function renderWranglerConfig(config: ProjectConfig): string {
  return `${JSON.stringify(wranglerConfigObject(config), null, 2)}\n`;
}

export function readProjectConfig(
  file = PROJECT_CONFIG_FILE
): ProjectConfig | null {
  try {
    const parsed = JSON.parse(
      readFileSync(file, "utf8")
    ) as Partial<ProjectConfig>;
    if (
      !parsed.workerName ||
      !parsed.d1Name ||
      !parsed.d1Id ||
      !parsed.appName
    ) {
      return null;
    }
    return {
      workerName: normalizeResourceName(parsed.workerName, "Worker name"),
      appName: normalizeAppName(parsed.appName),
      d1Name: normalizeResourceName(parsed.d1Name, "D1 database name"),
      d1Id: normalizeD1Id(parsed.d1Id),
      artifactsNamespace: normalizeResourceName(
        parsed.artifactsNamespace || parsed.workerName,
        "Artifacts namespace"
      ),
      appUrl: parsed.appUrl ? normalizeAppUrl(parsed.appUrl) : "",
      customDomain: normalizeCustomDomain(parsed.customDomain ?? ""),
      accountId: normalizeAccountId(parsed.accountId),
    };
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

export function writeProjectFiles(config: ProjectConfig): void {
  writeFileSync(PROJECT_CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  writeFileSync(WRANGLER_CONFIG_FILE, renderWranglerConfig(config));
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

export function stripJsoncComments(source: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      if (i < source.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        i++;
      }
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function stripTrailingCommas(source: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < source.length && /\s/.test(source[j]!)) j++;
      if (source[j] === "}" || source[j] === "]") {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function parseJsonc<T>(source: string): T {
  return JSON.parse(stripTrailingCommas(stripJsoncComments(source))) as T;
}

export function readWranglerConfig(
  file = WRANGLER_CONFIG_FILE
): WranglerDeployConfig | null {
  try {
    return parseJsonc<WranglerDeployConfig>(readFileSync(file, "utf8"));
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

export function publicAppOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("App URL must be an http(s) origin");
  }
  if (
    (url.protocol === "http:" || url.protocol === "https:") &&
    isLocalHostname(url.hostname)
  ) {
    return null;
  }
  return normalizeAppUrl(trimmed);
}

function customDomainOrigin(
  routes: WranglerDeployConfig["routes"]
): string | null {
  if (!Array.isArray(routes)) return null;
  for (const route of routes) {
    if (
      typeof route === "object" &&
      route !== null &&
      route.custom_domain === true &&
      typeof route.pattern === "string"
    ) {
      const domain = normalizeCustomDomain(route.pattern);
      if (domain) return `https://${domain}`;
    }
  }
  return null;
}

export function resolveDeployConfig(
  wranglerConfig: WranglerDeployConfig | null,
  projectConfig: ProjectConfig | null
): DeployConfig | null {
  const vars = wranglerConfig?.vars ?? {};
  const wranglerWorkerName = wranglerConfig?.name?.trim() || null;
  const matchingProject =
    projectConfig &&
    (!wranglerWorkerName || projectConfig.workerName === wranglerWorkerName)
      ? projectConfig
      : null;

  const wranglerAppUrl = publicAppOrigin(vars.APP_URL);
  const wranglerAuthUrl = publicAppOrigin(vars.BETTER_AUTH_URL);
  const projectAppUrl = publicAppOrigin(matchingProject?.appUrl);
  const routeAppUrl = customDomainOrigin(wranglerConfig?.routes);

  const appUrl =
    wranglerAppUrl ?? wranglerAuthUrl ?? projectAppUrl ?? routeAppUrl;
  if (!appUrl) return null;

  const wranglerAppName = vars.APP_NAME?.trim() || null;
  const appName = wranglerAppName || matchingProject?.appName || null;
  const accountId =
    normalizeAccountId(wranglerConfig?.account_id) ??
    matchingProject?.accountId ??
    null;

  const varOverrides: string[] = [];
  if (vars.APP_URL?.trim() !== appUrl) {
    varOverrides.push(`APP_URL:${appUrl}`);
  }
  if (vars.BETTER_AUTH_URL?.trim() !== appUrl) {
    varOverrides.push(`BETTER_AUTH_URL:${appUrl}`);
  }
  if (appName && wranglerAppName !== appName) {
    varOverrides.push(`APP_NAME:${appName}`);
  }

  return { appUrl, appName, accountId, varOverrides };
}
