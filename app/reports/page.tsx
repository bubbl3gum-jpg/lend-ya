import { redirect, notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { SiteHeader } from "@/components/site-header";
import { ReportCenter } from "@/components/report-center";
import { reportSession } from "@/lib/reporting";
import type { SearchParams } from "@/lib/admin/query";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (!(await getCurrentUser())) redirect("/login");
  const session = await reportSession();
  if (!session) notFound();
  if (session.admin) redirect("/admin/reports");
  return (
    <main>
      <SiteHeader />
      <div className="frame">
        <h1 className="page-title mb-4">My reports</h1>
        <ReportCenter session={session} params={await searchParams} />
      </div>
    </main>
  );
}
