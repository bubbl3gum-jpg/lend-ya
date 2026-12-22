// Isolated upgrade proposal only. The normal installer and hosted sites do not load this file.
// Apply either export as a single owner query under the fixture provisioning lock.
import { onlyFixture } from "./local-staging-guard";

export const declineProposalSql = onlyFixture + `
  -- Existing runtime grants allow generic Booking updates and MeetupEvent inserts.
  -- Never accept either as a substitute for the narrow authenticated transition.
  CREATE OR REPLACE FUNCTION manual_panel.guard_pickup_decline()
  RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $guard$
  BEGIN
    IF current_user = 'postgres' THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
      -- Freeze only the outcome of a recorded pickup decline. Leave every
      -- ordinary pre-handoff cancellation and its metadata unchanged.
      IF OLD.status='CANCELLED' AND NOT EXISTS (
        SELECT FROM public."MeetupEvent" WHERE "bookingId"=OLD.id
          AND purpose='PICKUP' AND kind='PICKUP_DECLINED'
      ) THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'Use the pickup decline operation' USING ERRCODE='42501';
  END $guard$;
  REVOKE ALL ON FUNCTION manual_panel.guard_pickup_decline() FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE TRIGGER protect_pickup_decline BEFORE UPDATE ON public."Booking"
    FOR EACH ROW WHEN ((OLD.status='HANDOFF_PENDING' AND NEW.status='CANCELLED')
      OR (OLD.status='CANCELLED' AND
        (OLD.status,OLD."ownerId",OLD."renterId",OLD."cancelledBy",OLD."cancelledAt",OLD."cancellationReason")
        IS DISTINCT FROM
        (NEW.status,NEW."ownerId",NEW."renterId",NEW."cancelledBy",NEW."cancelledAt",NEW."cancellationReason")))
    EXECUTE FUNCTION manual_panel.guard_pickup_decline();
  CREATE OR REPLACE TRIGGER protect_decline_event BEFORE INSERT ON public."MeetupEvent"
    FOR EACH ROW WHEN (NEW.kind='PICKUP_DECLINED')
    EXECUTE FUNCTION manual_panel.guard_pickup_decline();

  -- The existing Booking version trigger uses unqualified MeetupSession.
  -- Bootstrap revokes CREATE on public before installing the wallet.
  CREATE OR REPLACE FUNCTION manual_panel.decline_pickup(
    p_token text, p_actor int, p_booking int, p_reason text, p_challenge text DEFAULT NULL
  ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $decline$
  DECLARE
    b public."Booking"%ROWTYPE;
    owner_check public."MeetupCheckIn"%ROWTYPE;
    renter_check public."MeetupCheckIn"%ROWTYPE;
    terms manual_panel.rental_terms%ROWTYPE;
    expires timestamp;
    at_time timestamp;
    check_at timestamp;
    release_hold boolean := false;
  BEGIN
    -- Same first lock as receipt, dispute and approval. Identity is derived from
    -- the authenticated session again, never from a claimed participant ID alone.
    SELECT * INTO b FROM public."Booking" WHERE id=p_booking AND "renterId"=p_actor FOR UPDATE;
    IF NOT FOUND OR b."ownerId"=p_actor THEN RETURN 'forbidden'; END IF;
    SELECT s."expiresAt" INTO expires FROM public."AuthSession" s
      JOIN public."User" u ON u.id=s."userId"
      WHERE u.id=p_actor AND u.role='USER' AND u."accountStatus"='ACTIVE'
        AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR SHARE OF s,u;
    IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'forbidden'; END IF;
    p_challenge := nullif(p_challenge,'');
    p_reason := nullif(btrim(p_reason),'');
    IF b.status='CANCELLED' AND b."cancelledBy"=p_actor AND b."cancelledAt" IS NOT NULL
      AND b."cancellationReason" IS NOT DISTINCT FROM p_reason AND EXISTS (
      SELECT FROM public."MeetupEvent" WHERE "bookingId"=b.id AND "actorId"=p_actor
        AND purpose='PICKUP' AND kind='PICKUP_DECLINED' AND "challengeId" IS NOT DISTINCT FROM p_challenge
    ) THEN RETURN 'duplicate'; END IF;

    IF b.status<>'HANDOFF_PENDING' OR b."cancelledBy" IS NOT NULL OR b."cancelledAt" IS NOT NULL
      OR coalesce(length(p_reason),0)>2000
      OR EXISTS (SELECT FROM public."Return" WHERE "bookingId"=b.id)
      OR EXISTS (SELECT FROM public."MeetupChallenge" WHERE "bookingId"=b.id AND "completedAt" IS NOT NULL)
      OR EXISTS (SELECT FROM public."MeetupEvent" WHERE "bookingId"=b.id
                   AND kind IN ('PICKUP_DECLINED','PHYSICAL_RECEIPT_ACK'))
      OR NOT EXISTS (
        SELECT FROM public."RentalCustody" c WHERE c."bookingId"=b.id
          AND c.enrolled AND c.prepared AND NOT c.ambiguous AND NOT c."openCase" AND c."pickupAt" IS NULL AND c."receivedAt" IS NULL
      ) OR NOT EXISTS (
        SELECT FROM public."Handoff" h WHERE h."bookingId"=b.id
          AND h."performedBy"=b."ownerId" AND h."ownerConditionConfirmed"
          AND h."confirmedBy" IS NULL AND h."confirmedAt" IS NULL AND NOT h."conditionConfirmed"
      ) OR NOT EXISTS (
        SELECT FROM public."BookingEvidencePhoto" e WHERE e."bookingId"=b.id
          AND e."uploaderId"=b."ownerId" AND e.stage='HANDOFF_OWNER' AND e."preparationRole"='CAMERA'
      ) THEN RETURN 'unavailable'; END IF;

    -- No amount parameter. Only a real ACCEPTED event with a positive frozen
    -- deposit can be released. Never backfill terms on a legacy booking.
    SELECT * INTO terms FROM manual_panel.rental_terms WHERE booking_id=b.id;
    IF FOUND THEN
      IF (terms.owner_id,terms.renter_id)<>(b."ownerId",b."renterId")
        OR NOT EXISTS (SELECT FROM manual_panel.rental_event WHERE booking_id=b.id AND kind='ACCEPTED')
        OR EXISTS (SELECT FROM manual_panel.rental_bill WHERE booking_id=b.id)
        OR EXISTS (SELECT FROM manual_panel.rental_event WHERE booking_id=b.id AND kind IN ('RELEASED','APPROVED'))
      THEN RETURN 'unavailable'; END IF;
      release_hold := terms.deposit>0;
      IF release_hold THEN PERFORM pg_advisory_xact_lock(182421,p_actor); END IF;
    END IF;

    -- The service validates the actual location policy and temporary centre.
    -- Bind this write to the latest two arrival records. A valid scan freezes
    -- arrival freshness at redemption but never counts as physical receipt.
    SELECT * INTO owner_check FROM public."MeetupCheckIn" WHERE "bookingId"=b.id
      AND "userId"=b."ownerId" AND purpose='PICKUP' ORDER BY id DESC LIMIT 1;
    SELECT * INTO renter_check FROM public."MeetupCheckIn" WHERE "bookingId"=b.id
      AND "userId"=p_actor AND purpose='PICKUP' ORDER BY id DESC LIMIT 1;
    IF owner_check.reason='TEST_LOCATION' OR renter_check.reason='TEST_LOCATION' THEN
      PERFORM pg_advisory_xact_lock_shared(73491,2);
    END IF;
    at_time := clock_timestamp() AT TIME ZONE 'UTC';
    IF expires<=at_time THEN RETURN 'forbidden'; END IF;
    check_at := at_time;
    IF p_challenge IS NOT NULL THEN
      SELECT c."consumedAt" INTO check_at FROM public."MeetupChallenge" c
        JOIN public."MeetupSession" s ON s."bookingId"=c."bookingId"
        WHERE c.id=p_challenge AND c."bookingId"=b.id AND c.purpose='PICKUP'
          AND c."issuerId"=b."ownerId" AND c."verifierId"=p_actor
          AND c."bookingState"=b.status::text AND c."bookingVersion"=s."bookingVersion"
          AND c."bookingUpdatedAt"=b."updatedAt" AND c."revokedAt" IS NULL AND c."completedAt" IS NULL
          AND c."consumedAt"<c."expiresAt" AND c."confirmationExpiresAt">at_time
          AND c."verificationKey" IS NOT NULL AND c."verificationHash" IS NOT NULL
          AND EXISTS (SELECT FROM public."MeetupEvent" e WHERE e."bookingId"=b.id AND e.purpose='PICKUP'
                        AND e.kind='CHALLENGE_ISSUED' AND e."actorId"=b."ownerId" AND e."challengeId"=c.id)
          AND EXISTS (SELECT FROM public."MeetupEvent" e WHERE e."bookingId"=b.id AND e.purpose='PICKUP'
                        AND e.kind='CHALLENGE_VERIFIED' AND e."actorId"=p_actor AND e."challengeId"=c.id)
          AND c."ownerCheckId"=owner_check.id AND c."borrowerCheckId"=renter_check.id;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    END IF;
    IF owner_check.id IS NULL OR renter_check.id IS NULL
      OR owner_check.role<>'OWNER' OR renter_check.role<>'BORROWER'
      OR least(owner_check."expiresAt",renter_check."expiresAt")<=check_at
      OR owner_check.outcome='OUTSIDE' OR renter_check.outcome='OUTSIDE'
      OR owner_check."policyVersion"<>renter_check."policyVersion"
      OR (
        (owner_check.reason='TEST_LOCATION' AND renter_check.reason='TEST_LOCATION'
          AND owner_check.outcome='UNAVAILABLE' AND renter_check.outcome='UNAVAILABLE'
          AND owner_check."policyVersion" ~ '^[0-9a-f]{32}$'
          AND (SELECT enabled AND (recorded_at AT TIME ZONE 'UTC')::timestamp(3) <=
                 least(owner_check."createdAt",renter_check."createdAt")
               FROM manual_panel.location_event ORDER BY id DESC LIMIT 1))
        OR (owner_check."policyVersion"='mrt-location-pilot-1'
          AND owner_check.reason<>'TEST_LOCATION' AND renter_check.reason<>'TEST_LOCATION'
          AND (
            (owner_check.outcome='VERIFIED' AND renter_check.outcome='VERIFIED')
            OR ((owner_check.outcome IN ('UNAVAILABLE','INACCURATE')
                OR renter_check.outcome IN ('UNAVAILABLE','INACCURATE'))
              AND EXISTS (SELECT FROM public."MeetupFallback" f WHERE f."bookingId"=b.id AND f.purpose='PICKUP'
                AND f."ownerCheckId"=owner_check.id AND f."borrowerCheckId"=renter_check.id
                AND f."ownerReason" IS NOT NULL AND f."borrowerReason" IS NOT NULL
                AND f."ownerAckAt"<=check_at AND f."borrowerAckAt"<=check_at AND f."expiresAt">check_at))
          ))
      ) IS NOT TRUE THEN RETURN 'unavailable'; END IF;

    UPDATE public."MeetupChallenge" SET "revokedAt"=at_time WHERE "bookingId"=b.id
      AND purpose='PICKUP' AND "revokedAt" IS NULL AND "completedAt" IS NULL;
    INSERT INTO public."MeetupEvent" ("bookingId","actorId",purpose,kind,"challengeId","createdAt")
      VALUES (b.id,p_actor,'PICKUP','PICKUP_DECLINED',p_challenge,at_time);
    IF NOT FOUND THEN RAISE EXCEPTION 'Decline audit unavailable'; END IF;
    UPDATE public."Booking" SET status='CANCELLED',"cancelledBy"=p_actor,"cancelledAt"=at_time,
      "cancellationReason"=p_reason,"updatedAt"=at_time
      WHERE id=b.id AND status='HANDOFF_PENDING';
    IF NOT FOUND THEN RAISE EXCEPTION 'Pickup state changed'; END IF;
    IF release_hold THEN
      INSERT INTO manual_panel.rental_event(booking_id,kind) VALUES (b.id,'RELEASED');
      IF NOT FOUND THEN RAISE EXCEPTION 'Deposit release unavailable'; END IF;
    END IF;
    RETURN 'created';
  END $decline$;
  REVOKE ALL ON FUNCTION manual_panel.decline_pickup(text,int,int,text,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.decline_pickup(text,int,int,text,text) TO lendya_staging_app;
`;

// Drain both proposed writers before rollback. Never undo completed declines,
// delete their audit evidence or reverse settled ledger entries.
export const rollbackDeclineProposalSql = onlyFixture + `
  DROP FUNCTION IF EXISTS manual_panel.decline_pickup(text,int,int,text,text);
  DROP TRIGGER IF EXISTS protect_pickup_decline ON public."Booking";
  DROP TRIGGER IF EXISTS protect_decline_event ON public."MeetupEvent";
  DROP FUNCTION IF EXISTS manual_panel.guard_pickup_decline();
`;
