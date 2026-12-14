import type { Metadata, Viewport } from "next";
import "./globals.css";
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
  return (
    <html data-theme={await readAppearance()} lang="en" className="h-full antialiased">
      <head>
        {/* CrossOrigin is required even on the same origin for the private Railway invitation. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
