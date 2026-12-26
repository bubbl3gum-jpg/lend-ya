import { IncidentQueue } from "@/components/theft-report";
import { InvestigationContext } from "@/components/admin/investigation-context";
import { AdminBookingDetail } from "@/components/admin/details";
import { BookingReturnCase } from "@/components/admin/trust-reviews";
import { adminRecordId, type SearchParams } from "@/lib/admin/query";
import { adminReturnCase } from "@/lib/trust/service";

async function ReturnCase({ id }: { id: string }) {
  const row = await adminReturnCase(adminRecordId(id));
  return row?.returnCase ? <BookingReturnCase key={row.bookingId} row={row} /> : null;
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
          <IncidentQueue booking={adminRecordId(id)} />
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
