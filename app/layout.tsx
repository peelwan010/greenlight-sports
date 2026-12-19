import type { Metadata, Viewport } from "next";
import "./globals.css";
import Shell from "@/components/Shell";

export const metadata: Metadata = {
  title: "GreenLight — Sports prediction & consistency engine",
  description: "Football and basketball markets ranked by model probability, long-run consistency, injuries, lineups, rest and connected signals. Data-backed, no guarantees.",
  applicationName: "GreenLight",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "GreenLight",
    statusBarStyle: "black",
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  themeColor: "#0e1116",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
