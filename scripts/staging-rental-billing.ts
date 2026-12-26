import { damageTables } from "./staging-damage";
import type { Client } from "pg";
import { RETURN_GRACE_HOURS, RETURN_LIMIT_HOURS, TEST_RECOVERY_MINUTES } from "../lib/trust/policy";

// Installed inside the same isolated provisioning transaction as wallet_grant.
// The runtime can read projections. Booking transitions own deposit events,
// and a session-checked approval is the only source of fee transfers.
export async function installRentalBilling(client: Pick<Client, "query">, runtime: string) {
  if (runtime !== "lendya_staging_app" && !/^professor_app_[0-9a-f]{24}$/.test(runtime))
    throw new Error("Unexpected billing role.");
  const staging = runtime === "lendya_staging_app";
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.rental_terms (
      booking_id integer PRIMARY KEY REFERENCES public."Booking"(id),
      owner_id integer NOT NULL REFERENCES public."User"(id),
      renter_id integer NOT NULL REFERENCES public."User"(id),
      daily_price numeric(12,2) NOT NULL CHECK (daily_price > 0),
      quoted_hours integer NOT NULL CHECK (quoted_hours > 0),
      quoted_fee numeric(12,2) NOT NULL CHECK (quoted_fee >= 0),
      deposit numeric(12,2) NOT NULL CHECK (deposit >= 0),
      CHECK (owner_id <> renter_id)
    );
    -- NULL means a legacy request. Never debit those members retroactively.
    ALTER TABLE manual_panel.rental_terms ADD COLUMN IF NOT EXISTS requested_at timestamptz;
    CREATE INDEX IF NOT EXISTS rental_terms_renter ON manual_panel.rental_terms(renter_id);
    CREATE INDEX IF NOT EXISTS rental_terms_owner ON manual_panel.rental_terms(owner_id);
    ${staging ? damageTables : ""}
    CREATE TABLE IF NOT EXISTS manual_panel.rental_bill (
      booking_id integer PRIMARY KEY REFERENCES manual_panel.rental_terms(booking_id),
      pickup_at timestamp NOT NULL,
      received_at timestamp NOT NULL CHECK (received_at >= pickup_at),
      completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      days int NOT NULL CHECK (days >= 0),
      extra_hours integer NOT NULL CHECK (extra_hours >= 0 AND extra_hours < 24),
      fee numeric(20,2) NOT NULL CHECK (fee >= 0)
    );

    ${staging ? `
    -- No old invoice is rewritten. Existing unbilled rentals keep their
    -- Booking end time. New requests freeze it with their agreed price.
    ALTER TABLE manual_panel.rental_terms ADD COLUMN IF NOT EXISTS scheduled_end_at timestamp;
    ALTER TABLE manual_panel.rental_bill
      ADD COLUMN IF NOT EXISTS owner_cutoff_at timestamp,
      ADD COLUMN IF NOT EXISTS late_fee numeric(20,2) CHECK (late_fee >= 0 AND late_fee <= fee),
      ADD COLUMN IF NOT EXISTS late_hours int CHECK (late_hours >= 0),
      ADD COLUMN IF NOT EXISTS late_start_at timestamp,
      ADD COLUMN IF NOT EXISTS late_end_at timestamp CHECK (late_end_at >= late_start_at),
      ADD COLUMN IF NOT EXISTS late_confirmed_at timestamp;
    ` : ""}

    -- Use verified physical receipts. Waiting on inspection or Admin never
    -- adds time. Round each duration up to an hour and its price once to cents.
    CREATE OR REPLACE FUNCTION manual_panel.rental_charge(rate numeric, elapsed interval)
    RETURNS TABLE(days int, extra_hours integer, fee numeric)
    LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog, pg_temp AS $price$
      WITH duration AS (
        SELECT ceil(extract(epoch FROM elapsed) / 3600)::int AS hours
      )
      SELECT hours / 24, mod(hours, 24), round(rate * hours / 24, 2)
        FROM duration WHERE elapsed >= interval '0 seconds' AND rate > 0
    $price$;
    REVOKE ALL ON FUNCTION manual_panel.rental_charge(numeric,interval) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.rental_charge(numeric,interval) TO ${runtime};

    ${staging ? `
    -- Preview and settlement share the exact same UTC calculation. Only the
    -- mutually accepted replacement is optional. An early receipt costs zero.
    CREATE OR REPLACE FUNCTION manual_panel.late_return_charge(
      rate numeric, deposit numeric, confirmed timestamp, cutoff timestamp, replacement timestamp, fast boolean
    ) RETURNS TABLE(starts_at timestamp, ends_at timestamp, hours integer, fee numeric)
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog, pg_temp AS $late$
      WITH bounds AS (
        SELECT confirmed + CASE WHEN fast THEN interval '${TEST_RECOVERY_MINUTES} minutes'
                                     ELSE interval '${RETURN_GRACE_HOURS} hours' END AS starts,
               least(cutoff, replacement, confirmed + interval '${RETURN_LIMIT_HOURS} hours') AS stops
         WHERE confirmed IS NOT NULL AND cutoff IS NOT NULL AND deposit >= 0
      )
      SELECT starts, greatest(starts, stops), charge.days * 24 + charge.extra_hours,
             least(charge.fee, deposit)::numeric(20,2)
      FROM bounds CROSS JOIN LATERAL manual_panel.rental_charge(
        rate, greatest(stops - starts, interval '0 seconds')
      ) charge
    $late$;
    REVOKE ALL ON FUNCTION manual_panel.late_return_charge(numeric,numeric,timestamp,timestamp,timestamp,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.late_return_charge(numeric,numeric,timestamp,timestamp,timestamp,boolean) TO ${runtime};
    -- Preserve the original call contract for normal and older previews.
    CREATE OR REPLACE FUNCTION manual_panel.late_return_charge(
      rate numeric, deposit numeric, confirmed timestamp, cutoff timestamp, replacement timestamp
    ) RETURNS TABLE(starts_at timestamp, ends_at timestamp, hours integer, fee numeric)
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog, pg_temp AS $normal$
      SELECT * FROM manual_panel.late_return_charge(rate,deposit,confirmed,cutoff,replacement,false)
    $normal$;
    REVOKE ALL ON FUNCTION manual_panel.late_return_charge(numeric,numeric,timestamp,timestamp,timestamp) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.late_return_charge(numeric,numeric,timestamp,timestamp,timestamp) TO ${runtime};
    ` : ""}

    CREATE TABLE IF NOT EXISTS manual_panel.rental_event (
      booking_id integer NOT NULL REFERENCES manual_panel.rental_terms(booking_id),
      kind text NOT NULL CHECK (kind IN ('ACCEPTED','RELEASED','APPROVED')),
      actor_id integer REFERENCES public."User"(id),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (booking_id, kind),
      CHECK ((kind = 'APPROVED') = (actor_id IS NOT NULL))
    );
    REVOKE ALL ON manual_panel.rental_terms, manual_panel.rental_bill, manual_panel.rental_event FROM PUBLIC, ${runtime};

    CREATE OR REPLACE VIEW manual_panel.wallet_member AS
      SELECT u.id, u."accountStatus" = 'ACTIVE' AS active FROM public."User" u
       WHERE u.role = 'USER'
         AND NOT EXISTS (SELECT FROM public."StaffAccountAssociation" a WHERE a."userId" = u.id)
         AND NOT EXISTS (SELECT FROM public."ChatReviewer" r WHERE r."userId" = u.id);

    -- The advisory lock orders READ COMMITTED wallet operations. The row write
    -- also rejects stale SERIALIZABLE snapshots after a concurrent wallet change.
    -- This table holds no balance. The ledger remains the only source of funds.
    CREATE TABLE IF NOT EXISTS manual_panel.wallet_fence (
      member_id integer PRIMARY KEY REFERENCES public."User"(id),
      version bigint NOT NULL DEFAULT 1
    );
    REVOKE ALL ON manual_panel.wallet_fence FROM PUBLIC, ${runtime};
    CREATE OR REPLACE FUNCTION manual_panel.lock_wallet(p_member integer)
    RETURNS void LANGUAGE plpgsql STRICT SET search_path=pg_catalog, pg_temp AS $lock$
    BEGIN
      -- Acquire the fence's foreign-key lock in the same order as grants.
      PERFORM 1 FROM public."User" WHERE id=p_member FOR KEY SHARE;
      PERFORM pg_advisory_xact_lock(182421,p_member);
      INSERT INTO manual_panel.wallet_fence AS f(member_id) VALUES (p_member)
        ON CONFLICT (member_id) DO UPDATE SET version=f.version+1;
    END $lock$;
    REVOKE ALL ON FUNCTION manual_panel.lock_wallet(integer) FROM PUBLIC, ${runtime};

    -- An approval is a single immutable event projected onto both wallets.
    -- No separate payout task can fail or run twice after a successful debit.
    CREATE OR REPLACE VIEW manual_panel.wallet_movement AS
      SELECT g.id::text AS id, g.user_id, 'GRANT'::text AS kind, g.amount, g.recorded_at,
             g.actor_id, g.reason, NULL::int AS booking_id
        FROM manual_panel.wallet_grant g
      UNION ALL
      SELECT t.booking_id || '-REQUESTED', t.renter_id, 'DEPOSIT_HOLD', -t.deposit,
             t.requested_at, NULL::integer, 'Refundable deposit held', t.booking_id
        FROM manual_panel.rental_terms t
       WHERE t.requested_at IS NOT NULL AND t.deposit > 0
      UNION ALL
      SELECT t.booking_id || '-' || e.kind, t.renter_id,
             CASE e.kind WHEN 'ACCEPTED' THEN 'DEPOSIT_HOLD' WHEN 'RELEASED' THEN 'DEPOSIT_RELEASE' ELSE 'RENTAL_FEE' END,
             CASE e.kind WHEN 'ACCEPTED' THEN -t.deposit WHEN 'RELEASED' THEN t.deposit ELSE -i.fee END,
             e.recorded_at, e.actor_id,
             CASE e.kind WHEN 'ACCEPTED' THEN 'Refundable deposit held' WHEN 'RELEASED' THEN 'Deposit returned' ELSE 'Rental fee paid' END,
             t.booking_id
        FROM manual_panel.rental_terms t JOIN manual_panel.rental_event e USING (booking_id)
        LEFT JOIN manual_panel.rental_bill i USING (booking_id)
       WHERE e.kind = 'APPROVED' OR (t.deposit > 0 AND
         (e.kind = 'RELEASED' OR (e.kind = 'ACCEPTED' AND t.requested_at IS NULL)))
      UNION ALL
      SELECT t.booking_id || '-PAYOUT', t.owner_id, 'OWNER_PAYOUT', i.fee, e.recorded_at, e.actor_id,
             'Rental income', t.booking_id
        FROM manual_panel.rental_terms t JOIN manual_panel.rental_event e USING (booking_id)
        JOIN manual_panel.rental_bill i USING (booking_id)
       WHERE e.kind = 'APPROVED'
       ${staging ? `
       UNION ALL
       SELECT t.booking_id || '-' || m.kind, m.member, m.kind, m.amount, e.recorded_at, e.actor_id,
              'Approved damage compensation',t.booking_id
         FROM manual_panel.damage_result f JOIN manual_panel.rental_terms t USING(booking_id)
         JOIN manual_panel.rental_event e USING(booking_id)
         CROSS JOIN LATERAL (VALUES(t.renter_id,'DAMAGE_DEBIT',-f.award),(t.owner_id,'DAMAGE_CREDIT',f.award))
           m(member,kind,amount)
        WHERE e.kind='APPROVED' AND f.award>0` : ""};

    CREATE OR REPLACE FUNCTION manual_panel.wallet_available(member_id int)
    RETURNS numeric LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $balance$
      SELECT coalesce(sum(amount), 0.00) FROM manual_panel.wallet_movement WHERE user_id = member_id
    $balance$;
    REVOKE ALL ON FUNCTION manual_panel.wallet_available(int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.wallet_available(int) TO ${runtime};

    CREATE OR REPLACE VIEW manual_panel.rental_state AS
      SELECT t.booking_id, t.owner_id, t.renter_id, t.daily_price, t.quoted_hours, t.quoted_fee, t.deposit,
        c.status, c."openCase" AS disputed, c.inspected,
        (${staging ? `((c.status='COMPLETED' AND c."inspectionAccepted" AND f.booking_id IS NULL)
          OR (c.status IN ('INSPECTION','COMPLETED') AND w.inspect_by<=statement_timestamp()
              AND NOT c.inspected AND NOT EXISTS (SELECT FROM manual_panel.damage_claim dc WHERE dc.booking_id=t.booking_id))
          OR (c.status='ADMIN_CLOSED' AND c.inspected AND f.booking_id IS NOT NULL))` :
          `(c.status='COMPLETED' AND c."inspectionAccepted")`} AND c.enrolled AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NOT NULL
         AND NOT c.ambiguous AND NOT c."openCase"
         AND (i.booking_id IS NULL OR (i.pickup_at = c."pickupAt" AND i.received_at = c."receivedAt"))
         AND b."renterId" = t.renter_id AND b."ownerId" = t.owner_id) AS clean,
        a.recorded_at IS NOT NULL AS accepted,
        (t.requested_at IS NOT NULL OR a.recorded_at IS NOT NULL) AND t.deposit > 0 AND r.recorded_at IS NULL AS held,
        coalesce(i.fee,t.quoted_fee) AS fee, coalesce(i.days,t.quoted_hours / 24) AS days,
        coalesce(i.extra_hours,mod(t.quoted_hours,24)) AS extra_hours, i.pickup_at, i.received_at,
        i.completed_at, p.recorded_at AS approved_at, p.actor_id AS approved_by
        ${staging ? `, i.owner_cutoff_at, i.late_fee, i.late_hours, i.late_start_at, i.late_end_at,
          coalesce(t.scheduled_end_at,b."endAt") AS scheduled_end_at, i.late_confirmed_at,
          coalesce(f.award,0.00) AS damage, w.booking_id IS NOT NULL AND NOT c.inspected AS timed_out` : ", 0.00::numeric AS damage, false AS timed_out"}
      FROM manual_panel.rental_terms t JOIN public."RentalCustody" c ON c."bookingId" = t.booking_id
        JOIN public."Booking" b ON b.id = t.booking_id
        ${staging ? `LEFT JOIN manual_panel.return_window w ON w.booking_id=t.booking_id
        LEFT JOIN manual_panel.damage_result f ON f.booking_id=t.booking_id` : ""}
        LEFT JOIN manual_panel.rental_event a ON a.booking_id=t.booking_id AND a.kind='ACCEPTED'
        LEFT JOIN manual_panel.rental_event r ON r.booking_id=t.booking_id AND r.kind='RELEASED'
        LEFT JOIN manual_panel.rental_bill i ON i.booking_id=t.booking_id
        LEFT JOIN manual_panel.rental_event p ON p.booking_id=t.booking_id AND p.kind='APPROVED';
    GRANT SELECT ON manual_panel.wallet_movement, manual_panel.rental_state, manual_panel.wallet_member TO ${runtime};

    -- No backfill. Pending requests that predate this feature retain their
    -- original terms. Freeze the agreed daily rate independently of future listing edits.
    CREATE OR REPLACE FUNCTION manual_panel.record_rental()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $record$
    DECLARE
      terms manual_panel.rental_terms%ROWTYPE;
      available numeric;
      pickup timestamp;
      receipt timestamp;
      base_end timestamp;
      ${staging ? `
      missed_by text;
      scheduled_end timestamp;
      owner_cutoff timestamp;
      replacement timestamp;
      late_confirmed timestamp;
      late_start timestamp;
      late_end timestamp;
      late_units int;
      late_cost numeric(20,2);
      ` : ""}
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'PENDING' THEN
          IF (SELECT count(*) FROM manual_panel.wallet_member
              WHERE active AND id IN (NEW."ownerId", NEW."renterId")) <> 2
          THEN RAISE EXCEPTION 'Rental wallet unavailable' USING ERRCODE='23514'; END IF;
          PERFORM manual_panel.lock_wallet(NEW."renterId");
          available := manual_panel.wallet_available(NEW."renterId");
          -- The terms row itself records the hold. Read available credit before
          -- inserting it and roll back the entire request if it cannot be funded.
          INSERT INTO manual_panel.rental_terms(booking_id, owner_id, renter_id, daily_price, quoted_hours, quoted_fee, deposit, requested_at${staging ? ", scheduled_end_at" : ""})
            SELECT NEW.id, NEW."ownerId", NEW."renterId", NEW."dailyPrice",
                   charge.days * 24 + charge.extra_hours, charge.fee, coalesce(NEW.deposit, 0), clock_timestamp()${staging ? ', NEW."endAt"' : ""}
              FROM manual_panel.rental_charge(NEW."dailyPrice",NEW."endAt"-NEW."startAt") charge
            RETURNING * INTO terms;
          IF NOT FOUND THEN RAISE EXCEPTION 'Invalid rental terms'; END IF;
          IF available < terms.deposit + terms.quoted_fee
          THEN RAISE EXCEPTION 'Insufficient simulated credits for request' USING ERRCODE='23514'; END IF;
        END IF;
        RETURN NEW;
      END IF;
      ${staging ? `
      IF NEW.status='COMPLETED' AND EXISTS(SELECT FROM manual_panel.return_window WHERE booking_id=NEW.id)
        THEN RETURN NEW; END IF;` : ""}
      IF NEW.status = OLD.status OR NEW.status NOT IN ('CONFIRMED','CANCELLED','COMPLETED'${staging ? ",'INSPECTION'" : ""}) THEN RETURN NEW; END IF;
      SELECT * INTO terms FROM manual_panel.rental_terms WHERE booking_id = NEW.id;
      IF NOT FOUND THEN RETURN NEW; END IF;

      IF OLD.status = 'PENDING' AND NEW.status = 'CONFIRMED' THEN
        IF (terms.owner_id,terms.renter_id) <> (NEW."ownerId",NEW."renterId") OR
           (SELECT count(*) FROM manual_panel.wallet_member WHERE active AND id IN (terms.renter_id,terms.owner_id)) <> 2
        THEN RAISE EXCEPTION 'Rental wallet unavailable' USING ERRCODE='23514'; END IF;
        IF terms.requested_at IS NULL THEN
          PERFORM manual_panel.lock_wallet(terms.renter_id);
          IF manual_panel.wallet_available(terms.renter_id) < terms.deposit
          THEN RAISE EXCEPTION 'Insufficient simulated credits for deposit' USING ERRCODE='23514'; END IF;
        END IF;
        INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (NEW.id,'ACCEPTED');
      ELSIF OLD.status = 'PENDING' AND NEW.status = 'CANCELLED'
            AND terms.requested_at IS NOT NULL AND terms.deposit > 0 THEN
        -- Owner rejection and renter withdrawal share this transition.
        PERFORM manual_panel.lock_wallet(terms.renter_id);
        INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (NEW.id,'RELEASED');
      ELSIF ((OLD.status = 'CONFIRMED' ${staging ? `OR (OLD.status='HANDOFF_PENDING'
                AND EXISTS (SELECT FROM manual_panel.pickup_result WHERE booking_id=NEW.id))` : ""})
              AND NEW.status = 'CANCELLED'
              AND NOT EXISTS (SELECT FROM public."Dispute" WHERE "bookingId"=NEW.id AND status='OPEN'))
         ${staging ? `OR (OLD.status='RETURN_PENDING' AND NEW.status='INSPECTION'
              AND EXISTS(SELECT FROM manual_panel.return_window WHERE booking_id=NEW.id))` : ""}
         OR (OLD.status = 'INSPECTION'  AND NEW.status = 'COMPLETED'
              AND EXISTS (SELECT FROM manual_panel.rental_state WHERE booking_id=NEW.id AND clean)) THEN
        IF NOT EXISTS (SELECT FROM manual_panel.rental_event WHERE booking_id=NEW.id AND kind='ACCEPTED')
          THEN RETURN NEW; END IF;
        IF NEW.status = 'CANCELLED' AND terms.deposit > 0 THEN
          PERFORM manual_panel.lock_wallet(terms.renter_id);
          INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (NEW.id,'RELEASED');
        END IF;
        IF NEW.status IN ('COMPLETED','INSPECTION') THEN
          SELECT c."pickupAt", c."receivedAt" INTO STRICT pickup, receipt
            FROM public."RentalCustody" c WHERE c."bookingId"=NEW.id;
          IF pickup IS NULL OR receipt IS NULL OR receipt < pickup THEN
            RAISE EXCEPTION 'Invalid rental duration';
          END IF;
          base_end := receipt;
          ${staging ? `
          -- Completion, return plans and attendance decisions lock the same
          -- booking. Freeze the price and both actual receipts together.
          SELECT d.action, CASE WHEN d.action='RENTER' THEN d.recorded_at AT TIME ZONE 'UTC' END
            INTO missed_by, late_confirmed FROM manual_panel.attendance_decision d
           WHERE d.booking_id=NEW.id AND d.stage='RETURN'
             AND ((d.action='OWNER' AND d.subject_id=terms.owner_id)
               OR (d.action='RENTER' AND d.subject_id=terms.renter_id));
          IF missed_by IS NOT NULL THEN
            scheduled_end := coalesce(terms.scheduled_end_at, NEW."endAt");
            base_end := least(receipt, scheduled_end);
            IF missed_by='OWNER' THEN
              IF base_end < receipt THEN owner_cutoff := base_end; END IF;
            ELSE
              -- A proposal does not stop billing until both members agree.
              SELECT (p.details->>'at')::timestamptz AT TIME ZONE 'UTC' INTO replacement
                FROM manual_panel.return_plan p
               WHERE p.booking_id=NEW.id AND (p.details->>'accepted')::boolean;
              SELECT charge.starts_at, charge.ends_at, charge.hours, charge.fee
                INTO STRICT late_start, late_end, late_units, late_cost
                FROM manual_panel.late_return_charge(
                  terms.daily_price, terms.deposit, late_confirmed, receipt, replacement,
                  EXISTS (SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=NEW.id
                    AND a.stage='RETURN' AND a.action='RENTER' AND a.developer_timing)
                ) charge;
            END IF;
          END IF;
          ` : ""}
          INSERT INTO manual_panel.rental_bill(booking_id,pickup_at,received_at,days,extra_hours,fee
              ${staging ? ", owner_cutoff_at, late_fee, late_hours, late_start_at, late_end_at, late_confirmed_at" : ""})
            SELECT NEW.id, pickup, receipt, charge.days, charge.extra_hours, charge.fee
              ${staging ? "+ coalesce(late_cost,0), owner_cutoff, late_cost, late_units, late_start, late_end, late_confirmed" : ""}
              FROM manual_panel.rental_charge(terms.daily_price, greatest(base_end - pickup, interval '0 seconds')) charge;
          IF NOT FOUND THEN RAISE EXCEPTION 'Missing rental duration'; END IF;
        END IF;
      END IF;
      RETURN NEW;
    END $record$;
    REVOKE ALL ON FUNCTION manual_panel.record_rental() FROM PUBLIC;
    CREATE OR REPLACE TRIGGER record_rental AFTER INSERT OR UPDATE OF status ON public."Booking"
      FOR EACH ROW EXECUTE FUNCTION manual_panel.record_rental();

    CREATE OR REPLACE FUNCTION manual_panel.approve_rental(p_token text, p_actor int, p_booking int)
    RETURNS TABLE(outcome text, fee text)
    LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $approve$
    DECLARE
      bill manual_panel.rental_state%ROWTYPE;
      available numeric;
      at_time timestamptz;
      session_expiry timestamp;
    BEGIN
      -- Use the same first lock as all custody/dispute operations. Re-read
      -- after waiting, then lock both accounts and wallets in ascending order.
      PERFORM 1 FROM public."Booking" WHERE id = p_booking FOR UPDATE;
      PERFORM 1 FROM public."User" WHERE id=p_actor AND role='ADMIN' AND "accountStatus"='ACTIVE' FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;
      SELECT * INTO bill FROM manual_panel.rental_state WHERE booking_id=p_booking;
      IF FOUND THEN
        PERFORM 1 FROM public."User" WHERE id IN (bill.renter_id,bill.owner_id) ORDER BY id FOR UPDATE;
        PERFORM manual_panel.lock_wallet(least(bill.renter_id,bill.owner_id));
        PERFORM manual_panel.lock_wallet(greatest(bill.renter_id,bill.owner_id));
      END IF;
      SELECT s."expiresAt" INTO session_expiry FROM public."AuthSession" s
        WHERE s."userId" = p_actor AND s."tokenHash" = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
        FOR SHARE;
      IF NOT FOUND OR session_expiry <= clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN; END IF;

      IF bill.approved_at IS NOT NULL THEN
        RETURN QUERY SELECT 'replayed', bill.fee::text; RETURN;
      END IF;
      IF p_actor IN (bill.owner_id,bill.renter_id) OR bill.completed_at IS NULL OR bill.clean IS NOT TRUE OR (bill.deposit > 0 AND NOT bill.held) OR NOT bill.accepted THEN
        RETURN QUERY SELECT 'unavailable', NULL::text; RETURN;
      END IF;
      IF (SELECT count(*) FROM manual_panel.wallet_member WHERE active AND id IN (bill.renter_id,bill.owner_id)) <> 2 THEN
        RETURN QUERY SELECT 'ineligible', NULL::text; RETURN;
      END IF;
      available := manual_panel.wallet_available(bill.renter_id);
      -- Only this rental's own hold can be released and used to pay it.
      IF available + bill.deposit - bill.damage < bill.fee THEN
        RETURN QUERY SELECT 'insufficient', NULL::text; RETURN;
      END IF;

      IF bill.timed_out AND bill.status='INSPECTION' THEN
        UPDATE public."Booking" SET status='COMPLETED',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=p_booking;
      END IF;
      IF bill.held THEN
        INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (p_booking,'RELEASED');
      END IF;
      INSERT INTO manual_panel.rental_event(booking_id,kind,actor_id)
        VALUES (p_booking,'APPROVED',p_actor) RETURNING recorded_at INTO at_time;
      INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,
                                         "previousState","newState","createdAt")
        VALUES (p_actor,'SIMULATED_RENTAL_APPROVED','BOOKING',p_booking,'Completed rental fee approved',
                jsonb_build_object('billing','PENDING_APPROVAL','available',available::text),
                jsonb_build_object('billing','PAID','available',(available + bill.deposit - bill.damage - bill.fee)::text,
                  'amount',bill.fee::text,'renterId',bill.renter_id,'ownerId',bill.owner_id,
                  'depositReleased',bill.deposit::text,'days',bill.days,'extraHours',bill.extra_hours)
                  || CASE WHEN bill.damage>0 OR bill.timed_out THEN jsonb_build_object(
                       'damage',bill.damage,'refund',bill.deposit-bill.damage,'inspectionExpired',bill.timed_out)
                     ELSE '{}'::jsonb END
                  ${staging ? `|| CASE WHEN bill.owner_cutoff_at IS NOT NULL
                    THEN jsonb_build_object('ownerCutoffAt',bill.owner_cutoff_at AT TIME ZONE 'UTC')
                    WHEN bill.late_fee IS NOT NULL THEN jsonb_build_object(
                      'lateFee',bill.late_fee::text,'lateHours',bill.late_hours,
                      'lateConfirmedAt',bill.late_confirmed_at AT TIME ZONE 'UTC',
                      'lateStartAt',bill.late_start_at AT TIME ZONE 'UTC',
                      'lateEndAt',bill.late_end_at AT TIME ZONE 'UTC')
                    ELSE '{}'::jsonb END` : ""},
                at_time AT TIME ZONE 'UTC');
      RETURN QUERY SELECT 'created', bill.fee::text;
    END $approve$;
    REVOKE ALL ON FUNCTION manual_panel.approve_rental(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.approve_rental(text,int,int) TO ${runtime};
  `);
}
