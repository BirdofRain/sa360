import { execSync } from "node:child_process";
import type { NextConfig } from "next";

function deployCommitSha(): string | undefined {
  const fromEnv =
    process.env.SA360_BUILD_COMMIT_SHA?.trim() ||
    process.env.COMMIT_HASH?.trim() ||
    process.env.COMMIT_SHA?.trim() ||
    process.env.GIT_COMMIT?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const commitSha = deployCommitSha();

const FUNNEL_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  transpilePackages: ["@sa360/shared"],
  async headers() {
    return [
      {
        source: "/funnel/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, private, max-age=0" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          ...(process.env.NODE_ENV === "production"
            ? [{ key: "Content-Security-Policy", value: FUNNEL_CSP }]
            : []),
        ],
      },
    ];
  },
  env: {
    NEXT_PUBLIC_SA360_BUILD_COMMIT_SHA: commitSha ?? "",
    NEXT_PUBLIC_SA360_BUILD_COMMIT_SHORT: commitSha ? commitSha.slice(0, 7) : "",
  },
};

export default nextConfig;
