import { spawnSync } from "node:child_process";
import {
  readProjectConfig,
  readWranglerConfig,
  resolveDeployConfig,
} from "./project-config";

const check = spawnSync("npx", ["tsx", "scripts/check-deploy.ts"], {
  stdio: "inherit",
});
if (check.status !== 0) process.exit(check.status ?? 1);

const config = resolveDeployConfig(readWranglerConfig(), readProjectConfig());
if (!config) {
  console.error(
    "Missing a public app URL. Run npm run setup or set an https:// APP_URL in wrangler.jsonc."
  );
  process.exit(1);
}

const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

const varArgs = config.varOverrides.flatMap((entry) => ["--var", entry]);
const extraArgs = process.argv.slice(2);
const deploy = spawnSync(
  "npx",
  ["wrangler", "deploy", ...varArgs, ...extraArgs],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      ...(config.accountId ? { CLOUDFLARE_ACCOUNT_ID: config.accountId } : {}),
    },
  }
);
process.exit(deploy.status ?? 1);
