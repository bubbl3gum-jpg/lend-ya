import { notFound } from "next/navigation";
import { ListingNoticeHistory } from "@/components/listing-notices";
import { getCurrentUser } from "@/lib/auth";

export default async function ListingNoticesPage() {
  const user = await getCurrentUser();
  if (user?.role !== "USER") notFound();
  return <ListingNoticeHistory key={user.id} viewer={user.id} />;
}
