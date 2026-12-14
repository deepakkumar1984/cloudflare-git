import { describe, expect, it } from "vitest";
import { projectCreateSchema, projectUpdateSchema } from "@shared/schemas";
import { shellQuote } from "@shared/shell";

describe("shellQuote", () => {
  it("leaves simple safe tokens unquoted", () => {
    expect(shellQuote("main")).toBe("main");
    expect(shellQuote("feature/release-1.0")).toBe("feature/release-1.0");
    expect(shellQuote("https://git.deesha.tech/org/repo.git")).toBe(
      "https://git.deesha.tech/org/repo.git"
    );
  });

  it("single-quotes shell metacharacters, spaces, and single quotes", () => {
    expect(shellQuote("Authorization: Bearer art_v1_abc")).toBe(
      "'Authorization: Bearer art_v1_abc'"
    );
    expect(shellQuote("main;$(id)")).toBe("'main;$(id)'");
    expect(shellQuote("main;`whoami`")).toBe("'main;`whoami`'");
    expect(shellQuote("main'$(id)'")).toBe("'main'\\''$(id)'\\'''");
    expect(shellQuote("main|cat")).toBe("'main|cat'");
    expect(shellQuote("main\nrm -rf /")).toBe("'mainrm -rf /'");
  });
});

describe("defaultBranch validation", () => {
  it("rejects malformed defaultBranch names on create and update", () => {
    for (const bad of ["main branch", "../main", "main.lock", "main\nfoo"]) {
      expect(
        projectCreateSchema.safeParse({
          slug: "demo",
          name: "Demo",
          defaultBranch: bad,
        }).success
      ).toBe(false);
      expect(
        projectUpdateSchema.safeParse({ defaultBranch: bad }).success
      ).toBe(false);
    }
    expect(
      projectCreateSchema.safeParse({
        slug: "demo",
        name: "Demo",
        defaultBranch: "release/v1.0",
      }).success
    ).toBe(true);
  });
});
