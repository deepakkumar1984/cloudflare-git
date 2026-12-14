import { getFakeGitStorage } from "./fake-storage";
import type { GitStorage } from "./types";
import { WorkerGitStorage } from "./worker-storage";

export function useFakeArtifacts(
  env: Pick<Env, "ARTIFACTS_FAKE" | "ENVIRONMENT">
): boolean {
  return env.ARTIFACTS_FAKE === "true" && env.ENVIRONMENT === "development";
}

export function getGitStorage(env: Env): GitStorage {
  if (useFakeArtifacts(env)) {
    return getFakeGitStorage(env.ARTIFACTS_NAMESPACE);
  }
  return new WorkerGitStorage(env.ARTIFACTS);
}

export * from "./types";
