import type { Metadata } from "next";
import "./globals.css";
import { readAppearance } from "@/lib/heritage/appearance";

export const metadata: Metadata = {
  title: "Hustlen’",
  description: "Peer-to-peer marketplace for physical item rentals.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html data-theme={await readAppearance()} lang="en" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
