import { readFileSync } from "node:fs";

function stripJsoncComments(source: string): string {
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

const config = stripJsoncComments(readFileSync("wrangler.jsonc", "utf8"));

const failures: string[] = [];
if (/"ENVIRONMENT"\s*:\s*"development"/.test(config)) {
  failures.push("ENVIRONMENT=development is set in wrangler.jsonc");
}
if (/"ARTIFACTS_FAKE"\s*:\s*"true"/.test(config)) {
  failures.push("ARTIFACTS_FAKE=true is set in wrangler.jsonc");
}
if (/"GIT_PROVIDERS_FAKE"\s*:\s*"true"/.test(config)) {
  failures.push("GIT_PROVIDERS_FAKE=true is set in wrangler.jsonc");
}
if (/"preview_urls"\s*:\s*true/.test(config)) {
  failures.push(
    "preview_urls is enabled. Previews share this Worker's D1 database and secrets."
  );
}
if (
  /"custom_domain"\s*:\s*true/.test(config) &&
  /"workers_dev"\s*:\s*true/.test(config)
) {
  failures.push(
    "workers_dev is enabled alongside a custom_domain route. Set workers_dev to false to avoid exposing a second origin."
  );
}
if (/"BETTER_AUTH_SECRET"\s*:/.test(config)) {
  failures.push(
    "BETTER_AUTH_SECRET must be set via `wrangler secret put`, not in wrangler.jsonc."
  );
}
if (/"PROVIDER_TOKEN_KEY"\s*:/.test(config)) {
  failures.push(
    "PROVIDER_TOKEN_KEY must be set via `wrangler secret put`, not in wrangler.jsonc."
  );
}

if (failures.length > 0) {
  console.error("Refusing to deploy:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
