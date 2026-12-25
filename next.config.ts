import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import { securityHeaders } from "./lib/security-headers";

initOpenNextCloudflareForDev();

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.p5.mlaiworld.com", "127.0.0.1", "*.vercel.run", "*.p3.mlaiworld.com"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "a.espncdn.com" },
    ],
  },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
