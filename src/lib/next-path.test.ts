import { describe, expect, it } from "vitest";

import { nextPath, withNextPath } from "./next-path";

describe("nextPath", () => {
  it("keeps a path within the app, with its query", () => {
    expect(nextPath("/oauth/consent?authorization_id=abc")).toBe(
      "/oauth/consent?authorization_id=abc",
    );
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an empty value", ""],
    ["a repeated parameter", ["/account", "/locations"]],
    ["another site", "https://evil.example"],
    ["a script", "javascript:alert(1)"],
    ["a relative path", "account"],
    ["a protocol-relative address", "//evil.example"],
    ["a backslash read as a slash", "/\\evil.example"],
    ["a tab that browsers drop", "/\t/evil.example"],
    ["a dot segment that leaves two slashes", "/.//evil.example"],
    ["a parent segment that leaves two slashes", "/a/..//evil.example"],
    ["an address that can't be parsed", "//["],
  ])("falls back to the home page for %s", (_description, value) => {
    expect(nextPath(value)).toBe("/");
  });
});

describe("withNextPath", () => {
  it("adds the path to return to", () => {
    expect(withNextPath("/login", "/oauth/consent?authorization_id=abc")).toBe(
      "/login?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dabc",
    );
  });

  it("leaves the home page out, since that's the default", () => {
    expect(withNextPath("/login", "/")).toBe("/login");
  });
});
