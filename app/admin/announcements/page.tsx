import { requireAdminPage } from "@/lib/admin/auth";
import {
  announcementDirectory,
  announcementMode,
} from "@/lib/announcements/service";
import { AnnouncementWorkspace } from "@/components/admin/announcements";
export const dynamic = "force-dynamic";
export default async function Page() {
  await requireAdminPage();
  return (
    <AnnouncementWorkspace
      rows={JSON.parse(JSON.stringify(await announcementDirectory()))}
      mode={await announcementMode()}
    />
  );
}
