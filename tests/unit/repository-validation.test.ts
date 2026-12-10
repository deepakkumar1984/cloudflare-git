import { describe, expect, it } from "vitest";
import { groupCreateSchema, projectCreateSchema } from "@shared/schemas";
import { validatePath, validateRef } from "@worker/services/repository";

describe("repository path validation", () => {
  it("normalizes root and trims surrounding slashes", () => {
    expect(validatePath("")).toBe("");
    expect(validatePath("/")).toBe("");
    expect(validatePath("/src/lib/")).toBe("src/lib");
  });

  it("rejects traversal and ambiguous paths", () => {
    for (const value of [
      "../secret",
      "src/../secret",
      "src//lib",
      "./src",
      "src\\lib",
      "src/\u0000/lib",
      "src/lib/..",
    ]) {
      expect(() => validatePath(value)).toThrow();
    }
  });

  it("accepts normal branch and tag references", () => {
    expect(validateRef("main")).toBe("main");
    expect(validateRef("feature/hello-world")).toBe("feature/hello-world");
    expect(validateRef("refs/heads/release/1.0")).toBe(
      "refs/heads/release/1.0"
    );
  });

  it("rejects unsafe or malformed references", () => {
    for (const value of [
      "",
      "..",
      "feature/../main",
      "/absolute",
      "trailing/",
      "bad ref",
      "bad~ref",
      "bad:ref",
      "bad?ref",
      "bad*ref",
      "bad\\ref",
      "bad\u0000ref",
      "branch.lock",
      "branch.",
      "refs//heads/main",
      "branch@{1}",
    ]) {
      expect(() => validateRef(value)).toThrow();
    }
  });

  it("caps the number of path segments", () => {
    expect(() =>
      validatePath(Array.from({ length: 51 }, () => "a").join("/"))
    ).toThrow();
  });
});

describe("slug reservation", () => {
  it("allows non-colliding top-level route words like auth as project slugs", () => {
    expect(
      projectCreateSchema.safeParse({ slug: "auth", name: "Auth" }).success
    ).toBe(true);
    expect(
      groupCreateSchema.safeParse({ slug: "auth", name: "Auth" }).success
    ).toBe(false);
  });

  it("still reserves group-scoped subroutes as project slugs", () => {
    for (const slug of ["members", "new", "projects", "settings"]) {
      expect(projectCreateSchema.safeParse({ slug, name: "X" }).success).toBe(
        false
      );
    }
  });
});
