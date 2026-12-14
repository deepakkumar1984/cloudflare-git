import { describe, expect, it } from "vitest";
import {
  branchSchema,
  groupCreateSchema,
  projectCreateSchema,
  tagNameSchema,
} from "@shared/schemas";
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
      "-bad",
      "--upload-pack=sh",
      "refs/heads/--evil",
    ]) {
      expect(() => validateRef(value)).toThrow();
    }
  });

  it("rejects leading-dash branch and tag names in schemas", () => {
    for (const value of ["-v1", "--upload-pack=sh", "-main"]) {
      expect(branchSchema.safeParse(value).success).toBe(false);
      expect(tagNameSchema.safeParse(value).success).toBe(false);
    }
    expect(branchSchema.safeParse("feature/-ok").success).toBe(true);
    expect(tagNameSchema.safeParse("v1.0.0-rc1").success).toBe(true);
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
