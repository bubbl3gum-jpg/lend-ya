import { SignupPhotos } from "@/components/admin/signup-photos";
import { signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";
import { requireAdminPage } from "@/lib/admin/auth";
import { getAdminBooking } from "@/lib/admin/data";
import { AdminPanel } from "@/components/admin/ui";
import { InvestigationContext } from "@/components/admin/investigation-context";
import { AdminBookingDetail } from "@/components/admin/details";
import { BookingReturnCase } from "@/components/admin/trust-reviews";
import { adminRecordId, type SearchParams } from "@/lib/admin/query";
import { adminReturnCase } from "@/lib/trust/service";

async function ReturnCase({ id }: { id: string }) {
  const row = await adminReturnCase(adminRecordId(id));
  if (!row?.returnCase) return null;
  const admin = await requireAdminPage();
  const available = row.returnCase.investigatedAt && row.graceEndsAt &&
    row.asOf >= row.graceEndsAt && !row.reschedule && signupPhotoStorageEnabled();
  const record = available ? await getAdminBooking(row.bookingId) : null;
  return <>
    <BookingReturnCase key={row.bookingId} row={row} />
    {record && <AdminPanel title="Private return investigation">
      <SignupPhotos key={admin.id + ":" + record.id} userId={record.renter.id} viewerId={admin.id} bookingId={record.id} reported={!!row.returnCase.reportedAt} />
    </AdminPanel>}
  </>;
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  return (
    <AdminBookingDetail
      params={params}
      investigationContext={
        <>
          <ReturnCase id={id} />
          <InvestigationContext
            kind="BOOKING"
            recordId={id}
            searchParams={searchParams}
          />
        </>
      }
    />
  );
}
