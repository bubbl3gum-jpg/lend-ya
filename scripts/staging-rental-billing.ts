import type { Client } from "pg";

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
    CREATE INDEX IF NOT EXISTS rental_terms_renter ON manual_panel.rental_terms(renter_id);
    CREATE INDEX IF NOT EXISTS rental_terms_owner ON manual_panel.rental_terms(owner_id);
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
    ALTER TABLE manual_panel.rental_bill ADD COLUMN IF NOT EXISTS owner_cutoff_at timestamp;
    ` : ""}

    -- Use verified physical receipts. Waiting on inspection or Admin never
    -- adds time. Divide only once, then round the final amount to cents.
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

    -- An approval is a single immutable event projected onto both wallets.
    -- No separate payout task can fail or run twice after a successful debit.
    CREATE OR REPLACE VIEW manual_panel.wallet_movement AS
      SELECT g.id::text AS id, g.user_id, 'GRANT'::text AS kind, g.amount, g.recorded_at,
             g.actor_id, g.reason, NULL::int AS booking_id
        FROM manual_panel.wallet_grant g
      UNION ALL
      SELECT t.booking_id || '-' || e.kind, t.renter_id,
             CASE e.kind WHEN 'ACCEPTED' THEN 'DEPOSIT_HOLD' WHEN 'RELEASED' THEN 'DEPOSIT_RELEASE' ELSE 'RENTAL_FEE' END,
             CASE e.kind WHEN 'ACCEPTED' THEN -t.deposit WHEN 'RELEASED' THEN t.deposit ELSE -i.fee END,
             e.recorded_at, e.actor_id,
             CASE e.kind WHEN 'ACCEPTED' THEN 'Refundable deposit held' WHEN 'RELEASED' THEN 'Deposit returned' ELSE 'Rental fee paid' END,
             t.booking_id
        FROM manual_panel.rental_terms t JOIN manual_panel.rental_event e USING (booking_id)
        LEFT JOIN manual_panel.rental_bill i USING (booking_id)
       WHERE e.kind = 'APPROVED' OR (e.kind IN ('ACCEPTED','RELEASED') AND t.deposit > 0)
      UNION ALL
      SELECT t.booking_id || '-PAYOUT', t.owner_id, 'OWNER_PAYOUT', i.fee, e.recorded_at, e.actor_id,
             'Rental income', t.booking_id
        FROM manual_panel.rental_terms t JOIN manual_panel.rental_event e USING (booking_id)
        JOIN manual_panel.rental_bill i USING (booking_id)
       WHERE e.kind = 'APPROVED';

    CREATE OR REPLACE FUNCTION manual_panel.wallet_available(member_id int)
    RETURNS numeric LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $balance$
      SELECT coalesce(sum(amount), 0.00) FROM manual_panel.wallet_movement WHERE user_id = member_id
    $balance$;
    REVOKE ALL ON FUNCTION manual_panel.wallet_available(int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.wallet_available(int) TO ${runtime};

    CREATE OR REPLACE VIEW manual_panel.rental_state AS
      SELECT t.booking_id, t.owner_id, t.renter_id, t.daily_price, t.quoted_hours, t.quoted_fee, t.deposit,
        c.status, c."openCase" AS disputed, c.inspected,
        (c.status = 'COMPLETED' AND c.enrolled AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NOT NULL
         AND c."inspectionAccepted" AND NOT c.ambiguous AND NOT c."openCase"
         AND (i.booking_id IS NULL OR (i.pickup_at = c."pickupAt" AND i.received_at = c."receivedAt"))
         AND b."renterId" = t.renter_id AND b."ownerId" = t.owner_id) AS clean,
        a.recorded_at IS NOT NULL AS accepted,
        a.recorded_at IS NOT NULL AND t.deposit > 0 AND r.recorded_at IS NULL AS held,
        coalesce(i.fee,t.quoted_fee) AS fee, coalesce(i.days,t.quoted_hours / 24) AS days,
        coalesce(i.extra_hours,mod(t.quoted_hours,24)) AS extra_hours, i.pickup_at, i.received_at,
        i.completed_at, p.recorded_at AS approved_at, p.actor_id AS approved_by
        ${staging ? ", i.owner_cutoff_at" : ""}
      FROM manual_panel.rental_terms t JOIN public."RentalCustody" c ON c."bookingId" = t.booking_id
        JOIN public."Booking" b ON b.id = t.booking_id
        LEFT JOIN manual_panel.rental_event a ON a.booking_id=t.booking_id AND a.kind='ACCEPTED'
        LEFT JOIN manual_panel.rental_event r ON r.booking_id=t.booking_id AND r.kind='RELEASED'
        LEFT JOIN manual_panel.rental_bill i ON i.booking_id=t.booking_id
        LEFT JOIN manual_panel.rental_event p ON p.booking_id=t.booking_id AND p.kind='APPROVED';
    GRANT SELECT ON manual_panel.wallet_movement, manual_panel.rental_state, manual_panel.wallet_member TO ${runtime};

    -- No backfill. Pending requests that predate this feature retain their
    -- original terms. Freeze the agreed daily rate independently of future listing edits.
    CREATE OR REPLACE FUNCTION manual_panel.record_rental()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $record$
    DECLARE terms manual_panel.rental_terms%ROWTYPE;
            owner_cutoff timestamp;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'PENDING' AND (SELECT count(*) FROM manual_panel.wallet_member
              WHERE id IN (NEW."ownerId", NEW."renterId")) = 2 THEN
          INSERT INTO manual_panel.rental_terms(booking_id, owner_id, renter_id, daily_price, quoted_hours, quoted_fee, deposit${staging ? ", scheduled_end_at" : ""})
            SELECT NEW.id, NEW."ownerId", NEW."renterId", NEW."dailyPrice",
                   charge.days * 24 + charge.extra_hours, charge.fee, coalesce(NEW.deposit, 0)${staging ? ', NEW."endAt"' : ""}
              FROM manual_panel.rental_charge(NEW."dailyPrice",NEW."endAt"-NEW."startAt") charge;
          IF NOT FOUND THEN RAISE EXCEPTION 'Invalid rental terms'; END IF;
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.status = OLD.status OR NEW.status NOT IN ('CONFIRMED','CANCELLED','COMPLETED') THEN RETURN NEW; END IF;
      SELECT * INTO terms FROM manual_panel.rental_terms WHERE booking_id = NEW.id;
      IF NOT FOUND THEN RETURN NEW; END IF;

      IF OLD.status = 'PENDING' AND NEW.status = 'CONFIRMED' THEN
        IF (terms.owner_id,terms.renter_id) <> (NEW."ownerId",NEW."renterId") OR
           (SELECT count(*) FROM manual_panel.wallet_member WHERE active AND id IN (terms.renter_id,terms.owner_id)) <> 2
        THEN RAISE EXCEPTION 'Rental wallet unavailable' USING ERRCODE='23514'; END IF;
        -- Every spend, refund and grant takes this member lock before
        -- reading available credit in a fresh READ COMMITTED statement.
        PERFORM pg_advisory_xact_lock(182421,terms.renter_id);
        IF manual_panel.wallet_available(terms.renter_id) < terms.deposit
        THEN RAISE EXCEPTION 'Insufficient simulated credits for deposit' USING ERRCODE='23514'; END IF;
        INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (NEW.id,'ACCEPTED');
      ELSIF (OLD.status = 'CONFIRMED' AND NEW.status = 'CANCELLED'
              AND NOT EXISTS (SELECT FROM public."Dispute" WHERE "bookingId"=NEW.id AND status='OPEN'))
         OR (OLD.status = 'INSPECTION' AND NEW.status = 'COMPLETED'
              AND EXISTS (SELECT FROM manual_panel.rental_state WHERE booking_id=NEW.id AND clean)) THEN
        IF NOT EXISTS (SELECT FROM manual_panel.rental_event WHERE booking_id=NEW.id AND kind='ACCEPTED')
          THEN RETURN NEW; END IF;
        IF NEW.status = 'CANCELLED' AND terms.deposit > 0 THEN
          PERFORM pg_advisory_xact_lock(182421,terms.renter_id);
          INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (NEW.id,'RELEASED');
        END IF;
        IF NEW.status = 'COMPLETED' THEN
          ${staging ? `
          -- Attendance decisions and completion lock the same booking. Freeze
          -- the cap once so a later correction never increases a finalized fee.
          IF EXISTS (SELECT FROM manual_panel.attendance_decision
                     WHERE booking_id=NEW.id AND stage='RETURN' AND action='OWNER'
                       AND subject_id=terms.owner_id) THEN
            owner_cutoff := coalesce(terms.scheduled_end_at, NEW."endAt");
          END IF;
          ` : ""}
          INSERT INTO manual_panel.rental_bill(booking_id,pickup_at,received_at,days,extra_hours,fee${staging ? ",owner_cutoff_at" : ""})
            SELECT NEW.id,c."pickupAt",c."receivedAt",charge.days,charge.extra_hours,charge.fee
              ${staging ? ', CASE WHEN owner_cutoff < c."receivedAt" THEN owner_cutoff END' : ""}
              FROM public."RentalCustody" c
              CROSS JOIN LATERAL manual_panel.rental_charge(terms.daily_price,
                CASE WHEN owner_cutoff < c."receivedAt"
                     THEN greatest(owner_cutoff - c."pickupAt", interval '0 seconds')
                     ELSE c."receivedAt" - c."pickupAt" END) charge
             WHERE c."bookingId"=NEW.id;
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
    LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $approve$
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
        PERFORM pg_advisory_xact_lock(182421,least(bill.renter_id,bill.owner_id));
        PERFORM pg_advisory_xact_lock(182421,greatest(bill.renter_id,bill.owner_id));
      END IF;
      SELECT s."expiresAt" INTO session_expiry FROM public."AuthSession" s
        WHERE s."userId" = p_actor AND s."tokenHash" = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
        FOR SHARE;
      IF NOT FOUND OR session_expiry <= clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN; END IF;

      IF bill.approved_at IS NOT NULL THEN
        RETURN QUERY SELECT 'replayed', bill.fee::text; RETURN;
      END IF;
      IF bill.completed_at IS NULL OR bill.clean IS NOT TRUE OR (bill.deposit > 0 AND NOT bill.held) OR NOT bill.accepted THEN
        RETURN QUERY SELECT 'unavailable', NULL::text; RETURN;
      END IF;
      IF (SELECT count(*) FROM manual_panel.wallet_member WHERE active AND id IN (bill.renter_id,bill.owner_id)) <> 2 THEN
        RETURN QUERY SELECT 'ineligible', NULL::text; RETURN;
      END IF;
      available := manual_panel.wallet_available(bill.renter_id);
      -- Only this rental's own hold can be released and used to pay it.
      IF available + bill.deposit < bill.fee THEN
        RETURN QUERY SELECT 'insufficient', NULL::text; RETURN;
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
                jsonb_build_object('billing','PAID','available',(available + bill.deposit - bill.fee)::text,
                  'amount',bill.fee::text,'renterId',bill.renter_id,'ownerId',bill.owner_id,
                  'depositReleased',bill.deposit::text,'days',bill.days,'extraHours',bill.extra_hours)
                  ${staging ? `|| CASE WHEN bill.owner_cutoff_at IS NOT NULL
                    THEN jsonb_build_object('ownerCutoffAt',bill.owner_cutoff_at AT TIME ZONE 'UTC')
                    ELSE '{}'::jsonb END` : ""},
                at_time AT TIME ZONE 'UTC');
      RETURN QUERY SELECT 'created', bill.fee::text;
    END $approve$;
    REVOKE ALL ON FUNCTION manual_panel.approve_rental(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.approve_rental(text,int,int) TO ${runtime};
  `);
}
