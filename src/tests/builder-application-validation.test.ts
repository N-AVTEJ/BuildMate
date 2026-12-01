import { describe, expect, it } from "vitest";
import { validateBuilderGitHubProfile } from "@/lib/builder-application-validation";

describe("Builder application GitHub profile validation", () => {
  it("accepts and normalizes a single GitHub profile URL", () => {
    expect(validateBuilderGitHubProfile(" https://github.com/Navtej/ ")).toEqual({
      valid: true,
      normalizedUrl: "https://github.com/Navtej",
    });
  });

  it.each([
    ["missing URL", ""],
    ["non-string URL", 42],
    ["insecure scheme", "http://github.com/octocat"],
    ["lookalike host", "https://github.com.attacker.test/octocat"],
    ["GitHub subdomain", "https://gist.github.com/octocat"],
    ["repository URL instead of profile", "https://github.com/octocat/project"],
    ["encoded slash", "https://github.com/octocat%2Fproject"],
    ["userinfo", "https://octocat@github.com/octocat"],
  ])("rejects %s", (_description, input) => {
    expect(validateBuilderGitHubProfile(input).valid).toBe(false);
  });
});
