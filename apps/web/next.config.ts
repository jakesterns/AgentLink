import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Transpile workspace packages so Next.js can process their TypeScript
  transpilePackages: ["@agentlink/protocol"],
};

export default nextConfig;
