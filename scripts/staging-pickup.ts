import { LOCATION_POLICY } from "../lib/meetup/location";
import { AUTO_PICKUP_POINTS, REPEAT_PICKUP_POINTS, GRACE_MINUTES } from "../lib/trust/policy";

// Only primary-site acceptances opt in. No retroactive decisions on older
// bookings or the other site sharing this database. Times are UTC.
export const pickupSql = `
  CREATE TABLE IF NOT EXISTS manual_panel.pickup_policy (
    booking_id int PRIMARY KEY REFERENCES public."Booking"(id)
  );
  CREATE TABLE IF NOT EXISTS manual_panel.pickup_result (
    booking_id int PRIMARY KEY REFERENCES manual_panel.pickup_policy(booking_id),
    deadline timestamp NOT NULL,
    recorded_at timestamp NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),
    owner_id int NOT NULL REFERENCES public."User"(id),
    renter_id int NOT NULL REFERENCES public."User"(id),
    owner_points integer NOT NULL CHECK (owner_points BETWEEN 0 AND ${REPEAT_PICKUP_POINTS}),
    renter_points integer NOT NULL CHECK (renter_points BETWEEN 0 AND ${REPEAT_PICKUP_POINTS}),
    CHECK (owner_id <> renter_id AND owner_points + renter_points > 0)
  );
  CREATE INDEX IF NOT EXISTS pickup_owner_misses ON manual_panel.pickup_result(owner_id) WHERE owner_points>0;
  CREATE INDEX IF NOT EXISTS pickup_renter_misses ON manual_panel.pickup_result(renter_id) WHERE renter_points>0;

  -- A successful check is durable attendance evidence even when its QR
  -- freshness later expires. A stale check from before pickup cannot count.
  CREATE OR REPLACE VIEW manual_panel.pickup_window AS
    SELECT b.id AS booking_id, b."ownerId" AS owner_id, b."renterId" AS renter_id,
      t.deadline, checks.owner_verified, checks.renter_verified
    FROM manual_panel.pickup_policy p JOIN public."Booking" b ON b.id=p.booking_id
    CROSS JOIN LATERAL (VALUES (b."startAt" + interval '${GRACE_MINUTES} minutes')) t(deadline)
    CROSS JOIN LATERAL (
      SELECT bool_or(c.role='OWNER' AND c."userId"=b."ownerId") IS TRUE AS owner_verified,
        bool_or(c.role='BORROWER' AND c."userId"=b."renterId") IS TRUE AS renter_verified
      FROM public."MeetupCheckIn" c
      WHERE c."bookingId"=b.id AND c.purpose='PICKUP' AND c.outcome='VERIFIED'
        AND c."policyVersion"='${LOCATION_POLICY}' AND c.reason<>'TEST_LOCATION'
        AND c."expiresAt">b."startAt" AND c."createdAt"<=t.deadline
    ) checks
    WHERE b.status IN ('CONFIRMED','HANDOFF_PENDING');

  REVOKE ALL ON manual_panel.pickup_policy,manual_panel.pickup_result,manual_panel.pickup_window
    FROM PUBLIC,lendya_staging_app;
  GRANT SELECT ON manual_panel.pickup_window,manual_panel.pickup_result TO lendya_staging_app;

  CREATE OR REPLACE FUNCTION manual_panel.pickup_transition()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
  BEGIN
    IF OLD.status='PENDING' AND NEW.status='CONFIRMED'
       AND current_setting('lendya.auto_pickup',true)='on'
       AND EXISTS (SELECT FROM public."MeetupSession" WHERE "bookingId"=OLD.id) THEN
      INSERT INTO manual_panel.pickup_policy(booking_id) VALUES(OLD.id);
    ELSIF OLD.status IN ('CONFIRMED','HANDOFF_PENDING') AND NEW.status IN ('CANCELLED','IN_USE','HANDOFF_PENDING')
      AND OLD.status<>NEW.status AND NOT EXISTS (SELECT FROM manual_panel.pickup_result WHERE booking_id=OLD.id)
      AND EXISTS (SELECT FROM manual_panel.pickup_window WHERE booking_id=OLD.id
        AND deadline < clock_timestamp() AT TIME ZONE 'UTC' AND NOT (owner_verified AND renter_verified)) THEN
      -- The interval between deadline and sweep cannot be used to bypass it.
      RAISE EXCEPTION 'Pickup check-in deadline passed' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END $guard$;
  REVOKE ALL ON FUNCTION manual_panel.pickup_transition() FROM PUBLIC;
  CREATE OR REPLACE TRIGGER pickup_transition BEFORE UPDATE OF status ON public."Booking"
    FOR EACH ROW EXECUTE FUNCTION manual_panel.pickup_transition();

  CREATE OR REPLACE FUNCTION manual_panel.pickup_cost(uid integer)
  RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $cost$
    SELECT CASE WHEN EXISTS (SELECT FROM manual_panel.pickup_result
      WHERE (owner_id=uid AND owner_points>0) OR (renter_id=uid AND renter_points>0))
      THEN ${REPEAT_PICKUP_POINTS} ELSE ${AUTO_PICKUP_POINTS} END
  $cost$;
  REVOKE ALL ON FUNCTION manual_panel.pickup_cost(integer) FROM PUBLIC;

  -- No arguments: the runtime cannot supply an identity, score, clock or verdict.
  CREATE OR REPLACE FUNCTION manual_panel.expire_pickups()
  RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $expire$
  DECLARE
    bid integer;
    n integer := 0;
    cutoff timestamp := statement_timestamp() AT TIME ZONE 'UTC';
  BEGIN
    -- Serialize scoring across workers even for two different bookings by
    -- the same member. Skip any booking currently being handed over.
    IF NOT pg_try_advisory_xact_lock(73491,31) THEN RETURN 0; END IF;
    -- Most sweeps are idle. Avoid planning the custody/attendance join until
    -- there is a missed check-in candidate. Recheck everything under lock below.
    IF NOT EXISTS (
      SELECT FROM manual_panel.pickup_window
      WHERE deadline<cutoff AND NOT (owner_verified AND renter_verified)
    ) THEN RETURN 0; END IF;
    FOR bid IN
      SELECT b.id FROM public."Booking" b JOIN manual_panel.pickup_window w ON w.booking_id=b.id
      WHERE w.deadline<cutoff AND NOT (w.owner_verified AND w.renter_verified)
        AND EXISTS (SELECT FROM manual_panel.attendance_schedule s
          WHERE s.booking_id=b.id AND s.stage='PICKUP' AND s.open_dispute_id IS NULL)
      ORDER BY w.deadline,b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED
    LOOP
      -- Re-read after taking the same row lock as check-in and QR receipt.
      INSERT INTO manual_panel.pickup_result(booking_id,deadline,owner_id,renter_id,owner_points,renter_points)
        SELECT bid,w.deadline,w.owner_id,w.renter_id,
          CASE WHEN w.owner_verified THEN 0 ELSE manual_panel.pickup_cost(w.owner_id) END,
          CASE WHEN w.renter_verified THEN 0 ELSE manual_panel.pickup_cost(w.renter_id) END
        FROM manual_panel.pickup_window w JOIN manual_panel.attendance_schedule s USING(booking_id)
        WHERE w.booking_id=bid AND w.deadline<cutoff AND NOT (w.owner_verified AND w.renter_verified)
          AND s.stage='PICKUP' AND s.open_dispute_id IS NULL
          AND NOT EXISTS (SELECT FROM manual_panel.attendance_decision WHERE booking_id=bid AND stage='PICKUP')
        ON CONFLICT DO NOTHING;
      IF FOUND THEN
        UPDATE public."Booking" SET status='CANCELLED', "cancelledBy"=NULL,
          "cancelledAt"=cutoff, "updatedAt"=cutoff,
          "cancellationReason"='Both verified arrivals were required within ${GRACE_MINUTES} minutes of pickup.'
          WHERE id=bid AND status IN ('CONFIRMED','HANDOFF_PENDING');
        IF NOT FOUND THEN RAISE EXCEPTION 'Pickup changed'; END IF;
        n := n+1;
      END IF;
    END LOOP;
    RETURN n;
  END $expire$;
  REVOKE ALL ON FUNCTION manual_panel.expire_pickups() FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.expire_pickups() TO lendya_staging_app;
`;
