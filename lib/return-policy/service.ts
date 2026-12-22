import type { Prisma } from "@prisma/client";
import { RentalError } from "../rental-errors";
import type { ReturnPolicy } from "./types";

type Reader = Pick<Prisma.TransactionClient, "$queryRaw">;

export async function policyInstalled(db: Reader) {
  const [row] = await db.$queryRaw<{ installed: boolean }[]>`
    SELECT to_regclass('manual_panel.return_policy') IS NOT NULL AS installed`;
  return row.installed;
}

export async function sweepReturns(db: Reader) {
  await db.$queryRaw`SELECT manual_panel.sweep_returns()`;
}

// Sweep in an independent transaction so denying a new rental cannot undo the escalation.
export async function checkBorrowing(db: Reader, renter: number) {
  if (!await policyInstalled(db)) return;
  await sweepReturns(db);
  const [blocked] = await db.$queryRaw<{booking_id: number}[]>`
    SELECT booking_id FROM manual_panel.return_policy p JOIN "Booking" b ON b.id=p.booking_id
    WHERE b."renterId"=${renter} AND p.incident='RENTER_SILENCE' AND p.resolved_at IS NULL LIMIT 1`;
  if (blocked) throw new RentalError("New rentals are on hold during a return review. Please contact Customer Service.");
}

type Schedule = {
  now: Date; due_at: Date; original_due_at: Date; revision: number;
  proposal_at: Date | null; proposed_by: number | null; after_check_id: number;
  owner_at: Date | null; renter_at: Date | null; owner_present: boolean; renter_present: boolean;
  report_available?: boolean; reported_at: Date | null; incident: ReturnPolicy["incident"]; resolved_at: Date | null;
};

// Call under the booking lock. A missing row means the existing agreement still applies.
export async function schedule(db: Reader, id: number, review = false) {
  if (!await policyInstalled(db)) return null;
  if (review) await db.$queryRaw`SELECT manual_panel.review_return(${id}::int)`;
  const [row] = await db.$queryRaw<Schedule[]>`
    SELECT p.*, EXISTS (SELECT FROM manual_panel.return_case x WHERE x.booking_id=p.booking_id
        AND x.incident='RENTER_SILENCE') AS report_available, statement_timestamp() AT TIME ZONE 'UTC' AS now
    FROM manual_panel.return_policy p WHERE booking_id=${id}`;
  return row ?? null;
}

export function participantPolicy(row: Schedule | null, user: number, active: boolean,
  received: Date | null, pickup: Date | null): ReturnPolicy | null {
  if (!row) return null;
  const grace = +row.original_due_at + 3_600_000;
  const stopped = row.renter_at ?? received ?? row.now;
  return {
    now: row.now.toISOString(), originalDueAt: row.original_due_at.toISOString(),
    dueAt: row.due_at.toISOString(), graceEndsAt: new Date(grace).toISOString(),
    renterAt: row.renter_at?.toISOString() ?? null, ownerAt: row.owner_at?.toISOString() ?? null,
    renterPresent: row.renter_present, ownerPresent: row.owner_present, revision: row.revision,
    proposal: row.proposal_at ? { at: row.proposal_at.toISOString(), mine: row.proposed_by === user } : null,
    reportAvailable: !!row.report_available, reported: !!row.reported_at, incident: row.incident, resolved: !!row.resolved_at,
    received: !!received, canCheckIn: active && row.now >= row.due_at, canArrange: active,
    extraSeconds: pickup ? Math.max(0, Math.ceil((+stopped - Math.max(grace, +pickup)) / 1000)) : 0,
  };
}

export function checkAppointment(row: Schedule | null, input?: Record<string, unknown>) {
  if (!row) return;
  if (row.now < row.due_at) throw new RentalError("Return check-in opens at the agreed time.");
  if (input && (input.appointmentRevision !== row.revision ||
    (typeof input.timestamp === "number" && input.timestamp < +row.due_at))) {
    throw new RentalError("Check the latest return appointment and take a fresh location reading.");
  }
}

export function parseChange(input: Record<string, unknown>) {
  const { action, revision, at } = input;
  if (typeof action !== "string" || !["PROPOSE","ACCEPT","DECLINE","REPORT","RESPOND"].includes(action) ||
      typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision > 2147483647 ||
      Object.keys(input).some(k => k !== "action" && k !== "revision" && k !== "at"))
    throw new RentalError("Invalid appointment request.", 400);
  if (action === "PROPOSE") {
    if (typeof at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) ||
        !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at || at.startsWith("0000"))
      throw new RentalError("Choose a valid return time.", 400);
  } else if (at !== undefined) throw new RentalError("Only a proposal can specify a time.", 400);
  return { action, revision, time: typeof at === "string" ? new Date(at) : null };
}

export async function changeAppointment(db: Reader, token: string, user: number, id: number,
  input: Record<string, unknown>) {
  const { action, revision, time } = parseChange(input);
  if (!await policyInstalled(db)) throw new RentalError("Appointment unavailable.", 404);
  const [row] = await db.$queryRaw<{result: string}[]>`
    SELECT manual_panel.return_appointment(${token}::text,${user}::int,${id}::int,${revision}::int,
      ${action}::text,to_timestamp(${time?.getTime() ?? null}::float8 / 1000) AT TIME ZONE 'UTC') AS result`;
  if (row.result === "denied") throw new RentalError("Sign in as a participant.", 403);
  if (row.result !== "created") throw new RentalError("Refresh the booking and check the current appointment.");
  return { ok: true };
}
