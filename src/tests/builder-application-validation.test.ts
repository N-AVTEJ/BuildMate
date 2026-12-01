import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuilderApplicationsTable } from "@/components/admin/builder-applications-table";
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

  it("shows a validated GitHub profile before resume actions in the admin table", () => {
    const html = renderToStaticMarkup(
      React.createElement(BuilderApplicationsTable, {
        initialApplications: [
          {
            id: "application-1",
            name: "Applicant",
            email: "applicant@example.com",
            githubUrl: "https://github.com/octocat",
            message: null,
            status: "PENDING" as const,
            createdAt: "2026-12-01T00:00:00.000Z",
            hasResume: true,
            resumeFormat: "pdf" as const,
            resumeUrl: "resumes/applicant.pdf",
          },
        ],
      })
    );

    expect(html.indexOf("★ GitHub Profile")).toBeLessThan(html.indexOf(">View</span>"));
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
