import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";
import "./dusk-theme.css";
import "./dusk-market.css";
import "./dusk-detail.css";
import "./dusk-handoff.css";
import "./motion.css";
import "./motion-rental.css";
import "./motion-ops.css";
import { SiteMotion } from "@/components/motion/site-motion";
import { readAppearance } from "@/lib/heritage/appearance";

export const metadata: Metadata = {
  title: "Hustlen’",
  applicationName: "Hustlen’",
  // Next emits the generic mobile-web-app-capable tag. Older iOS also needs this one.
  other: { "apple-mobile-web-app-capable": "yes" },
  appleWebApp: { capable: true, title: "Hustlen’", statusBarStyle: "default" },
  icons: { apple: { url: "/icons/hustlen-180.png", sizes: "180x180", type: "image/png" } },
  description: "Peer-to-peer marketplace for physical item rentals.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
  themeColor: "#213e30",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Use only the per-document script nonce the proxy already supplies to Next.
  const policy = (await headers()).get("content-security-policy");
  const nonce = policy?.match(/'nonce-([A-Za-z0-9+/]+=*)'/)?.[1];
  return (
    <html data-theme={await readAppearance()} lang="en" className="h-full antialiased">
      <head>
        {/* CrossOrigin is required even on the same origin for the private Railway invitation. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body className="min-h-full">
        <SiteMotion nonce={nonce} />
        {children}
      </body>
    </html>
  );
}
