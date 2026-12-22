// For joint review only. Never loaded by the application or a migration.
import { onlyFixture } from "./local-staging-guard";

export const overdueSql = onlyFixture + `
  CREATE TABLE manual_panel.return_policy (
    booking_id int PRIMARY KEY REFERENCES public."Booking"(id),
    original_due_at timestamp(3) NOT NULL,
    due_at timestamp(3) NOT NULL,
    appointment_set_at timestamp(3),
    after_check_id int NOT NULL DEFAULT 0,
    revision int NOT NULL DEFAULT 0,
    proposal_at timestamp(3),
    proposed_by int REFERENCES public."User"(id),
    CHECK ((proposal_at IS NULL) = (proposed_by IS NULL)),
    renter_at timestamp(3), owner_at timestamp(3),
    renter_present boolean NOT NULL DEFAULT false, owner_present boolean NOT NULL DEFAULT false,
    renter_response_at timestamp(3), owner_response_at timestamp(3),
    reported_at timestamp(3),
    replaced_during_review boolean NOT NULL DEFAULT false,
    incident text CHECK (incident IN ('OWNER_SILENCE','RENTER_SILENCE','NEITHER')),
    escalated_at timestamp(3), resolved_at timestamp(3)
  );
  -- Preserve each reviewed appointment independently of later arrangements.
  CREATE TABLE manual_panel.return_case (
    booking_id int REFERENCES manual_panel.return_policy(booking_id) NOT NULL,
    original_due_at timestamp(3) NOT NULL, due_at timestamp(3) NOT NULL,
    renter_at timestamp(3), owner_at timestamp(3), incident text NOT NULL,
    escalated_at timestamp(3) NOT NULL, resolved_at timestamp(3),
    cleared_revision int, PRIMARY KEY(booking_id,escalated_at)
  );
  REVOKE ALL ON manual_panel.return_case FROM PUBLIC,lendya_staging_app;
  GRANT SELECT ON manual_panel.return_case TO lendya_staging_app;
  CREATE INDEX return_watch ON manual_panel.return_policy(due_at) WHERE incident IS NULL;
  CREATE TABLE manual_panel.return_action (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_id int REFERENCES manual_panel.return_policy(booking_id) NOT NULL,
    actor_id int REFERENCES public."User"(id),
    kind text NOT NULL, at timestamp(3) NOT NULL, appointment timestamp(3), reason text
  );
  CREATE INDEX return_timeline ON manual_panel.return_action(booking_id,id);
  REVOKE ALL ON manual_panel.return_policy, manual_panel.return_action FROM PUBLIC,lendya_staging_app;
  GRANT SELECT ON manual_panel.return_policy TO lendya_staging_app;
  GRANT SELECT (booking_id,actor_id,kind,at,appointment,id) ON manual_panel.return_action TO lendya_staging_app;

  -- Keep pickup and legacy rentals unchanged. Preserve statement eligibility for
  -- the agreed appointment but retire the previous late-charge/penalty writer.
  DO $schedule$
  DECLARE prior text := rtrim(pg_get_viewdef('manual_panel.attendance_schedule'::regclass), E' ;\n');
  BEGIN
    EXECUTE 'CREATE OR REPLACE VIEW manual_panel.attendance_schedule AS
      SELECT s.booking_id,s.stage,coalesce(p.due_at,s.due_at) AS due_at,
        coalesce(p.due_at + interval ''30 minutes'' <= (statement_timestamp() AT TIME ZONE ''UTC''),s.reviewable) AS reviewable,
        s.open_dispute_id
      FROM (' || prior || ') s LEFT JOIN manual_panel.return_policy p
        ON s.stage=''RETURN'' AND s.booking_id=p.booking_id';
  END $schedule$;
  CREATE FUNCTION manual_panel.guard_old_finding() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
  BEGIN
    IF NEW.stage='RETURN' AND NEW.action<>'NOTE'
      AND EXISTS (SELECT FROM manual_panel.return_policy WHERE booking_id=NEW.booking_id)
    THEN RAISE EXCEPTION 'review only for enrolled returns'; END IF;
    RETURN NEW;
  END $guard$;
  CREATE TRIGGER guard_old_finding BEFORE INSERT ON manual_panel.attendance_action
    FOR EACH ROW EXECUTE FUNCTION manual_panel.guard_old_finding();

  -- A verified arrival describes an appointment. Fresh check-ins are still
  -- required for custody. A private note never substitutes for a reply.
  CREATE FUNCTION manual_panel.review_return(bid int) RETURNS int
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $review$
  DECLARE
    b public."Booking"%ROWTYPE;
    p manual_panel.return_policy%ROWTYPE;
    now_utc timestamp(3);
    missing int;
    finding text;
    last_reply timestamp;
  BEGIN
    SELECT * INTO b FROM public."Booking" WHERE id=bid FOR UPDATE;
    SELECT * INTO p FROM manual_panel.return_policy WHERE booking_id=bid FOR UPDATE;
    now_utc:=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
    IF NOT FOUND OR p.incident IS NOT NULL OR p.due_at + interval '24 hours' > now_utc
       OR (p.renter_present AND p.owner_present)
       OR NOT EXISTS (SELECT FROM public."RentalCustody" WHERE "bookingId"=bid AND NOT ambiguous
                      AND "pickupAt" IS NOT NULL AND "receivedAt" IS NULL)
    THEN RETURN 0; END IF;

    IF p.owner_present THEN
      finding:='RENTER_SILENCE'; missing:=b."renterId"; last_reply:=p.renter_response_at;
    ELSIF p.renter_present THEN
      finding:='OWNER_SILENCE'; missing:=b."ownerId"; last_reply:=p.owner_response_at;
    ELSE
      finding:='NEITHER';
    END IF;
    IF missing IS NOT NULL THEN
      SELECT greatest(p.due_at,last_reply,max(m."createdAt")) INTO last_reply
        FROM public."ChatMessage" m JOIN public."Conversation" c ON c.id=m."conversationId"
        WHERE m."bookingId"=bid AND m."senderId"=missing AND m."createdAt" BETWEEN p.due_at AND now_utc
          AND m."deliverySequence" IS NOT NULL AND m.status IN ('ALLOWED','FLAGGED')
          AND (c."listingId",c."ownerId",c."borrowerId")=(b."listingId",b."ownerId",b."renterId");
      IF last_reply + interval '24 hours' > now_utc THEN RETURN 0; END IF;
    END IF;
    INSERT INTO manual_panel.return_case(booking_id,original_due_at,due_at,renter_at,owner_at,incident,escalated_at)
      VALUES(bid,p.original_due_at,p.due_at,p.renter_at,p.owner_at,finding,now_utc);
    UPDATE manual_panel.return_policy SET incident=finding, escalated_at=now_utc,
      revision=revision+1 WHERE booking_id=bid;
    INSERT INTO manual_panel.return_action(booking_id,kind,at,appointment,reason)
      VALUES (bid,'ESCALATE',now_utc,p.due_at,finding);
    RETURN 1;
  END $review$;

  -- A first delivered reply cannot erase a previously completed period of
  -- silence between scheduler ticks. Ignore unlinked messages and held drafts.
  CREATE FUNCTION manual_panel.review_before_reply() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $reply$
  BEGIN
    IF EXISTS (SELECT FROM manual_panel.return_policy WHERE booking_id=NEW."bookingId"
      AND incident IS NULL AND due_at+interval '24 hours' <= (clock_timestamp() AT TIME ZONE 'UTC')) THEN
      PERFORM manual_panel.review_return(NEW."bookingId");
    END IF;
    RETURN NEW;
  END $reply$;
  REVOKE ALL ON FUNCTION manual_panel.review_before_reply() FROM PUBLIC,lendya_staging_app;
  CREATE TRIGGER review_before_reply BEFORE INSERT OR UPDATE OF "deliverySequence",status ON public."ChatMessage"
    FOR EACH ROW WHEN (NEW."bookingId" IS NOT NULL AND NEW."deliverySequence" IS NOT NULL
      AND NEW.status IN ('ALLOWED','FLAGGED')) EXECUTE FUNCTION manual_panel.review_before_reply();

  CREATE FUNCTION manual_panel.sweep_returns() RETURNS int
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $sweep$
  DECLARE bid int; changed int:=0;
  BEGIN
    FOR bid IN SELECT b.id FROM manual_panel.return_policy p JOIN public."Booking" b ON b.id=p.booking_id
      WHERE p.incident IS NULL AND b.status IN ('IN_USE','RETURN_PENDING','DISPUTED')
        AND NOT (p.owner_present AND p.renter_present)
        AND p.due_at+interval '24 hours' <= (statement_timestamp() AT TIME ZONE 'UTC')
      ORDER BY b.id FOR UPDATE OF b SKIP LOCKED
    LOOP
      changed:=changed+manual_panel.review_return(bid);
    END LOOP;
    RETURN changed;
  END $sweep$;

  CREATE FUNCTION manual_panel.enrol_return() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $enrol$
  DECLARE other int;
  BEGIN
    IF TG_OP='INSERT' OR (OLD.status='PENDING' AND NEW.status='CONFIRMED') THEN
      -- Older request/accept clients cannot avoid review by omitting the
      -- preflight sweep. Do not skip a busy rental in this authoritative gate.
      FOR other IN SELECT b.id FROM public."Booking" b JOIN manual_panel.return_policy p ON p.booking_id=b.id
        WHERE b."renterId"=NEW."renterId" AND b.id<>NEW.id AND b.status IN ('IN_USE','RETURN_PENDING','DISPUTED')
          AND p.incident IS NULL AND p.due_at+interval '24 hours' <= (clock_timestamp() AT TIME ZONE 'UTC')
        ORDER BY b.id FOR UPDATE OF b NOWAIT
      LOOP
        PERFORM manual_panel.review_return(other);
      END LOOP;
      IF EXISTS (SELECT FROM manual_panel.return_policy p JOIN public."Booking" b ON b.id=p.booking_id
          WHERE b."renterId"=NEW."renterId" AND p.incident='RENTER_SILENCE' AND p.resolved_at IS NULL)
      THEN RAISE EXCEPTION 'return review required'; END IF;
    END IF;
    IF TG_OP='INSERT' THEN
      INSERT INTO manual_panel.return_policy(booking_id,original_due_at,due_at)
        VALUES(NEW.id,NEW."endAt",NEW."endAt");
    END IF;
    RETURN NEW;
  END $enrol$;
  CREATE TRIGGER enrol_return AFTER INSERT OR UPDATE OF status ON public."Booking"
    FOR EACH ROW EXECUTE FUNCTION manual_panel.enrol_return();

  CREATE FUNCTION manual_panel.return_arrival() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $arrival$
  DECLARE
    b public."Booking"%ROWTYPE;
    p manual_panel.return_policy%ROWTYPE;
    now_utc timestamp(3);
    renter boolean;
  BEGIN
    IF NOT EXISTS (SELECT FROM manual_panel.return_policy WHERE booking_id=NEW."bookingId")
      THEN RETURN NEW; END IF;
    SELECT * INTO b FROM public."Booking" WHERE id=NEW."bookingId" FOR UPDATE;
    PERFORM manual_panel.review_return(b.id);
    SELECT * INTO STRICT p FROM manual_panel.return_policy WHERE booking_id=b.id FOR UPDATE;
    now_utc:=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
    IF p.due_at>now_utc OR NEW."userId" NOT IN (b."ownerId",b."renterId") OR NOT EXISTS (
      SELECT FROM public."RentalCustody" c WHERE c."bookingId"=b.id AND NOT ambiguous
        AND "pickupAt" IS NOT NULL AND "receivedAt" IS NULL)
    THEN RAISE EXCEPTION 'return not open'; END IF;
    IF NEW.outcome<>'VERIFIED' OR NEW.reason NOT IN ('WITHIN_PILOT_AREA','LOCATION')
       OR NEW."expiresAt"<=now_utc THEN RETURN NEW; END IF;
    renter:=NEW."userId"=b."renterId";
    IF (renter AND NEW.role<>'BORROWER') OR (NOT renter AND NEW.role<>'OWNER')
      THEN RAISE EXCEPTION 'participant role mismatch'; END IF;
    IF (renter AND NOT p.renter_present) OR (NOT renter AND NOT p.owner_present) THEN
      UPDATE manual_panel.return_policy SET
        revision=revision+CASE WHEN escalated_at IS NOT NULL AND resolved_at IS NULL THEN 1 ELSE 0 END,
        renter_at=CASE WHEN renter THEN coalesce(renter_at,now_utc) ELSE renter_at END,
        owner_at=CASE WHEN NOT renter THEN coalesce(owner_at,now_utc) ELSE owner_at END,
        renter_present=renter_present OR renter, owner_present=owner_present OR NOT renter
        WHERE booking_id=b.id;
      INSERT INTO manual_panel.return_action(booking_id,actor_id,kind,at,appointment)
        VALUES(b.id,NEW."userId",'ARRIVE',now_utc,p.due_at);
    END IF;
    RETURN NEW;
  END $arrival$;
  CREATE TRIGGER return_arrival AFTER INSERT ON public."MeetupCheckIn"
    FOR EACH ROW WHEN (NEW.purpose='RETURN') EXECUTE FUNCTION manual_panel.return_arrival();

  -- Reject a stale administrative form if a participant submits a private
  -- statement or custody changes while the case is open.
  CREATE FUNCTION manual_panel.refresh_review() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $refresh$
  DECLARE bid int;
  BEGIN
    IF TG_TABLE_NAME='attendance_action' THEN bid:=NEW.booking_id;
    ELSE bid:=NEW."bookingId"; END IF;
    UPDATE manual_panel.return_policy SET revision=revision+1
      WHERE booking_id=bid AND escalated_at IS NOT NULL AND resolved_at IS NULL;
    RETURN NEW;
  END $refresh$;
  REVOKE ALL ON FUNCTION manual_panel.refresh_review() FROM PUBLIC,lendya_staging_app;
  CREATE TRIGGER refresh_review_note AFTER INSERT ON manual_panel.attendance_action
    FOR EACH ROW WHEN (NEW.stage='RETURN' AND NEW.action='NOTE') EXECUTE FUNCTION manual_panel.refresh_review();
  CREATE TRIGGER refresh_review_receipt AFTER UPDATE OF "completedAt" ON public."MeetupChallenge"
    FOR EACH ROW WHEN (NEW.purpose='RETURN' AND NEW."completedAt" IS NOT NULL AND OLD."completedAt" IS NULL)
    EXECUTE FUNCTION manual_panel.refresh_review();

  -- Old clients must not issue a QR from a superseded pair of proofs.
  CREATE FUNCTION manual_panel.guard_return_challenge() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $challenge$
  DECLARE p manual_panel.return_policy%ROWTYPE;
  BEGIN
    PERFORM FROM public."Booking" WHERE id=NEW."bookingId" FOR UPDATE;
    SELECT * INTO p FROM manual_panel.return_policy WHERE booking_id=NEW."bookingId";
    IF FOUND AND (p.due_at > (clock_timestamp() AT TIME ZONE 'UTC') OR
        least(NEW."ownerCheckId",NEW."borrowerCheckId") <= p.after_check_id)
    THEN RAISE EXCEPTION 'return appointment changed'; END IF;
    RETURN NEW;
  END $challenge$;
  REVOKE ALL ON FUNCTION manual_panel.guard_return_challenge() FROM PUBLIC,lendya_staging_app;
  CREATE TRIGGER guard_return_challenge BEFORE INSERT ON public."MeetupChallenge"
    FOR EACH ROW WHEN (NEW.purpose='RETURN') EXECUTE FUNCTION manual_panel.guard_return_challenge();

  CREATE FUNCTION manual_panel.return_actor(token text, uid int, required_role text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $actor$
  DECLARE expires timestamp;
  BEGIN
    SELECT s."expiresAt" INTO expires FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
      WHERE u.id=uid AND u."accountStatus"='ACTIVE' AND u.role::text=required_role
        AND s."tokenHash"=encode(sha256(convert_to(token,'UTF8')),'hex')
      FOR SHARE OF s,u;
    RETURN FOUND AND expires>clock_timestamp() AT TIME ZONE 'UTC';
  END $actor$;

  CREATE FUNCTION manual_panel.return_appointment(token text, uid int, bid int, rev int, op text, proposed timestamp)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $plan$
  DECLARE
    b public."Booking"%ROWTYPE;
    p manual_panel.return_policy%ROWTYPE;
    now_utc timestamp(3);
  BEGIN
    SELECT * INTO b FROM public."Booking" WHERE id=bid FOR UPDATE;
    IF NOT FOUND OR uid IS NULL OR uid NOT IN (b."renterId", b."ownerId")
       OR manual_panel.return_actor(token,uid,'USER') IS NOT TRUE THEN RETURN 'denied'; END IF;
    PERFORM manual_panel.review_return(bid);
    SELECT * INTO p FROM manual_panel.return_policy WHERE booking_id=bid FOR UPDATE;
    now_utc:=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
    IF NOT FOUND OR p.revision IS DISTINCT FROM rev OR NOT EXISTS (
        SELECT FROM public."RentalCustody" c WHERE c."bookingId"=bid AND NOT ambiguous AND enrolled
          AND "pickupAt" IS NOT NULL AND "receivedAt" IS NULL
          AND (status IN ('IN_USE','RETURN_PENDING') OR (status='DISPUTED' AND "openCase"))
      ) THEN RETURN 'conflict'; END IF;
    IF op IS NULL OR op NOT IN ('PROPOSE','ACCEPT','DECLINE','RESPOND','REPORT')
      OR (op='PROPOSE')<>(proposed IS NOT NULL) THEN RETURN 'invalid'; END IF;
    IF op='PROPOSE' THEN
      IF proposed<=now_utc OR NOT isfinite(proposed) OR proposed=p.due_at
        OR proposed>=timestamp '10000-01-01' THEN RETURN 'invalid'; END IF;
      IF p.proposal_at>now_utc AND p.proposed_by<>uid THEN RETURN 'conflict'; END IF;
      UPDATE manual_panel.return_policy SET proposal_at=proposed, proposed_by=uid WHERE booking_id=bid;
    ELSIF op IN ('ACCEPT','DECLINE') THEN
      IF p.proposal_at IS NULL OR p.proposed_by=uid OR p.proposal_at<=now_utc THEN RETURN 'conflict'; END IF;
      IF op='ACCEPT' THEN
        IF EXISTS (SELECT FROM public."MeetupChallenge" WHERE "bookingId"=bid AND purpose='RETURN'
              AND "revokedAt" IS NULL AND "consumedAt" IS NOT NULL AND "confirmationExpiresAt">now_utc)
          THEN RETURN 'conflict'; END IF;
        UPDATE public."MeetupChallenge" SET "revokedAt"=now_utc
          WHERE "bookingId"=bid AND purpose='RETURN' AND "revokedAt" IS NULL AND "completedAt" IS NULL;
        UPDATE manual_panel.return_policy SET due_at=p.proposal_at, appointment_set_at=now_utc,
          after_check_id=(SELECT coalesce(max(id),0) FROM public."MeetupCheckIn" WHERE "bookingId"=bid AND purpose='RETURN'),
          owner_present=false, renter_present=false, reported_at=NULL,
          replaced_during_review=incident IS NOT NULL AND resolved_at IS NULL,
          incident=CASE WHEN resolved_at IS NULL THEN incident END,
          escalated_at=CASE WHEN resolved_at IS NULL THEN escalated_at END, resolved_at=NULL
          WHERE booking_id=bid;
      END IF;
      UPDATE manual_panel.return_policy SET proposed_by=NULL,proposal_at=NULL WHERE booking_id=bid;
    ELSE
      IF p.due_at>now_utc THEN RETURN 'conflict'; END IF;
      IF op='REPORT' THEN
        IF uid<>b."renterId" OR NOT p.renter_present OR p.owner_present OR p.reported_at IS NOT NULL
          THEN RETURN 'conflict'; END IF;
        UPDATE manual_panel.return_policy SET reported_at=now_utc WHERE booking_id=bid;
      END IF;
    END IF;
    UPDATE manual_panel.return_policy SET revision=revision+1,
      renter_response_at=CASE WHEN uid=b."renterId" THEN now_utc ELSE renter_response_at END,
      owner_response_at=CASE WHEN uid=b."ownerId" THEN now_utc ELSE owner_response_at END
      WHERE booking_id=bid;
    INSERT INTO manual_panel.return_action(booking_id,actor_id,kind,at,appointment)
      VALUES(bid,uid,op,now_utc,CASE WHEN op IN ('DECLINE','ACCEPT') THEN p.proposal_at ELSE coalesce(proposed,p.due_at) END);
    RETURN 'created';
  END $plan$;

  CREATE FUNCTION manual_panel.clear_return_incident(token text, uid int, bid int, rev int, explanation text)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $resolve$
  DECLARE
    b public."Booking"%ROWTYPE;
    p manual_panel.return_policy%ROWTYPE;
    now_utc timestamp(3);
  BEGIN
    SELECT * INTO b FROM public."Booking" WHERE id=bid FOR UPDATE;
    IF NOT FOUND OR uid IN (b."ownerId",b."renterId") OR manual_panel.return_actor(token,uid,'ADMIN') IS NOT TRUE
      THEN RETURN 'denied'; END IF;
    IF explanation IS NULL OR length(explanation)>500 OR explanation !~ '[^[:space:]]'
      THEN RETURN 'invalid'; END IF;
    SELECT * INTO p FROM manual_panel.return_policy WHERE booking_id=bid FOR UPDATE;
    IF NOT FOUND THEN RETURN 'conflict'; END IF;
    IF EXISTS (SELECT FROM manual_panel.return_case c JOIN manual_panel.return_action a
        ON a.booking_id=c.booking_id AND a.kind='RESOLVE' AND a.at=c.resolved_at
        WHERE c.booking_id=bid AND c.cleared_revision=rev AND a.actor_id=uid AND a.reason=explanation)
      THEN RETURN 'replayed'; END IF;
    IF p.incident IS NULL THEN RETURN 'conflict'; END IF;
    IF p.revision IS DISTINCT FROM rev OR p.resolved_at IS NOT NULL THEN RETURN 'conflict'; END IF;
    now_utc:=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
    UPDATE manual_panel.return_case SET resolved_at=now_utc,cleared_revision=rev WHERE booking_id=bid AND escalated_at=p.escalated_at;
    UPDATE manual_panel.return_policy SET revision=revision+1,
      incident=CASE WHEN NOT replaced_during_review THEN incident END,
      escalated_at=CASE WHEN NOT replaced_during_review THEN escalated_at END,
      resolved_at=CASE WHEN NOT replaced_during_review THEN now_utc END,
      replaced_during_review=false WHERE booking_id=bid;
    INSERT INTO manual_panel.return_action(booking_id,actor_id,kind,at,appointment,reason)
      VALUES(bid,uid,'RESOLVE',now_utc,p.due_at,explanation);
    INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
      VALUES(uid,'RETURN_REVIEW_CLEARED','BOOKING',bid,explanation,
        jsonb_build_object('incident',p.incident,'revision',rev),
        jsonb_build_object('reviewCleared',true,'revision',rev+1),now_utc);
    IF p.replaced_during_review THEN PERFORM manual_panel.review_return(bid); END IF;
    RETURN 'created';
  END $resolve$;

  REVOKE ALL ON FUNCTION manual_panel.return_actor(text,int,text), manual_panel.enrol_return(),
    manual_panel.return_arrival(), manual_panel.guard_old_finding(), manual_panel.review_return(int),
    manual_panel.sweep_returns(), manual_panel.return_appointment(text,int,int,int,text,timestamp),
    manual_panel.clear_return_incident(text,int,int,int,text) FROM PUBLIC,lendya_staging_app;
  GRANT EXECUTE ON FUNCTION manual_panel.review_return(int), manual_panel.sweep_returns(),
    manual_panel.return_appointment(text,int,int,int,text,timestamp),
    manual_panel.clear_return_incident(text,int,int,int,text) TO lendya_staging_app;
`;
