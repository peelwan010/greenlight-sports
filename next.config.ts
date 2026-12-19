import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1", "*.vercel.run", "*.p3.mlaiworld.com"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "a.espncdn.com" },
    ],
  },
};

export default nextConfig;
