import { describe, expect, it } from "vitest";
import {
  publicGitRemote,
  resolveAppOrigin,
} from "@worker/services/public-remote";

const account = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const app = "https://git.example.com";

describe("publicGitRemote", () => {
  it("moves Artifacts remotes onto the app origin with group/project slug when provided", () => {
    expect(
      publicGitRemote(
        `https://${account}.artifacts.cloudflare.net/git/cloudflare-git/p-0123456789ab.git`,
        app,
        { groupSlug: "deesha-work", projectSlug: "ozomg" }
      )
    ).toBe(`${app}/deesha-work/ozomg.git`);
  });

  it("moves Artifacts remotes onto the app origin and keeps the path", () => {
    expect(
      publicGitRemote(
        `https://${account}.artifacts.cloudflare.net/git/cloudflare-git/p-0123456789ab.git`,
        app
      )
    ).toBe(`${app}/git/cloudflare-git/p-0123456789ab.git`);
  });

  it("leaves fake and non-Artifacts remotes alone", () => {
    expect(
      publicGitRemote(
        "https://fake-artifacts.local/git/cloudflare-git/p-0123456789ab.git",
        app
      )
    ).toBe(
      "https://fake-artifacts.local/git/cloudflare-git/p-0123456789ab.git"
    );
    expect(publicGitRemote("https://github.com/owner/repo.git", app)).toBe(
      "https://github.com/owner/repo.git"
    );
  });

  it("keeps null and malformed remotes unchanged", () => {
    expect(publicGitRemote(null, app)).toBeNull();
    expect(publicGitRemote("not a url", app)).toBe("not a url");
  });

  it("uses the request host instead of the localhost deploy default", () => {
    expect(
      resolveAppOrigin(
        "https://cloudflare-git.example.workers.dev/groups",
        "http://localhost:5173"
      )
    ).toBe("https://cloudflare-git.example.workers.dev");
    expect(
      resolveAppOrigin(
        "https://cloudflare-git.example.workers.dev/groups",
        "https://localhost:5173"
      )
    ).toBe("https://cloudflare-git.example.workers.dev");
    expect(resolveAppOrigin(undefined, "http://localhost:5173")).toBe(
      "http://localhost:5173"
    );
  });

  it("pins an explicit non-localhost HTTPS configured origin over the request host", () => {
    expect(
      resolveAppOrigin(
        "https://evil.example.com/api/v1/me",
        "https://git.example.com"
      )
    ).toBe("https://git.example.com");
    expect(
      resolveAppOrigin(
        "http://attacker.invalid/groups",
        "https://git.example.com/subpath"
      )
    ).toBe("https://git.example.com");
  });

  it("does not rewrite when the app URL is invalid", () => {
    const remote =
      "https://acct.artifacts.cloudflare.net/git/cloudflare-git/p-0123456789ab.git";
    expect(publicGitRemote(remote, "not a url")).toBe(remote);
  });
});
