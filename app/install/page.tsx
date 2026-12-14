import QRCode from "qrcode";
import { HeritageSurface } from "@/components/heritage/experience";
import { readAppearance } from "@/lib/heritage/appearance";
import { readLocale } from "@/lib/i18n/server";
import { stagingOrigin } from "@/lib/staging-config";
import { InstallGuide } from "./install-guide";

export default async function InstallPage() {
  // Only encode the trusted public URL. Never include the incoming query, user or invite.
  const origin = stagingOrigin();
  const qr = origin ? await QRCode.toDataURL(origin + "/install", {
    width: 320, margin: 4, color: { dark: "#213e30" },
  }) : null;
  return (
    <HeritageSurface initialTheme={await readAppearance()} initialLocale={await readLocale()}>
      <InstallGuide qr={qr} />
    </HeritageSurface>
  );
}
