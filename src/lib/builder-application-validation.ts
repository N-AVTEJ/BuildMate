export interface BuilderGitHubProfileValidationResult {
  valid: boolean;
  error?: string;
  normalizedUrl?: string;
}

export function validateBuilderGitHubProfile(
  rawUrl: unknown
): BuilderGitHubProfileValidationResult {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { valid: false, error: "GitHub profile URL is required." };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 500) {
    return { valid: false, error: "GitHub profile URL must not exceed 500 characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Enter a valid GitHub profile URL." };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, error: "GitHub profile URL must use https://." };
  }

  if (
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== "443")
  ) {
    return { valid: false, error: "GitHub profile URL must use the exact github.com host." };
  }

  const pathSegments = parsed.pathname.split("/").filter(Boolean);
  if (pathSegments.length !== 1) {
    return {
      valid: false,
      error: "Enter a profile URL in the form https://github.com/username.",
    };
  }

  let username: string;
  try {
    username = decodeURIComponent(pathSegments[0]);
  } catch {
    return { valid: false, error: "Enter a valid GitHub profile URL." };
  }

  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(username)) {
    return { valid: false, error: "Enter a valid GitHub username." };
  }

  return {
    valid: true,
    normalizedUrl: `https://github.com/${username}`,
  };
}
