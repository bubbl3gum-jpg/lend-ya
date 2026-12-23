import type { Client } from "pg";
import { resolveBookingPolicy } from "../lib/booking-policy";

// Before the scheduled handoff only. The separate return recovery ledger
// remains authoritative once an attendance case has begun.
export async function installHandoffRequests(client: Pick<Client, "query">) {
  const { maxDurationDays } = resolveBookingPolicy(process.env);
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.handoff_request (
      id serial PRIMARY KEY,
      conversation_id int NOT NULL REFERENCES public."Conversation"(id),
      booking_id int NOT NULL REFERENCES public."Booking"(id),
      requester_id int NOT NULL REFERENCES public."User"(id),
      stage text NOT NULL CHECK (stage IN ('PICKUP','RETURN')),
      kind text NOT NULL CHECK (kind IN ('RESCHEDULE','EXTEND')),
      current_at timestamp NOT NULL,
      proposed_at timestamp NOT NULL,
      revision int NOT NULL,
      created_at timestamp NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),
      CHECK (proposed_at <> current_at AND (kind <> 'EXTEND' OR proposed_at > current_at))
    );
    CREATE INDEX IF NOT EXISTS handoff_thread ON manual_panel.handoff_request(conversation_id,id DESC);
    CREATE INDEX IF NOT EXISTS handoff_booking ON manual_panel.handoff_request(booking_id,stage);
    CREATE TABLE IF NOT EXISTS manual_panel.handoff_answer (
      request_id int PRIMARY KEY REFERENCES manual_panel.handoff_request(id),
      actor_id int NOT NULL REFERENCES public."User"(id),
      decision text NOT NULL CHECK (decision IN ('ACCEPTED','DECLINED','WITHDRAWN')),
      decided_at timestamp NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')
    );

    CREATE OR REPLACE VIEW manual_panel.handoff_slot AS
      SELECT b.id AS booking_id,b."listingId",b."ownerId",b."renterId",s.stage,
        s.due_at AS current_at,b."endAt" AS return_at,b."returnVerificationRevision" AS revision
      FROM public."Booking" b
      JOIN manual_panel.attendance_schedule s ON s.booking_id=b.id
      WHERE b."documentationContextId" IS NULL AND s.open_dispute_id IS NULL
        AND s.due_at > statement_timestamp() AT TIME ZONE 'UTC'
        AND ((s.stage='PICKUP' AND (
                (b.status='CONFIRMED' AND NOT EXISTS (SELECT FROM public."Handoff" h WHERE h."bookingId"=b.id))
                OR (b.status='HANDOFF_PENDING' AND EXISTS (
                  SELECT FROM public."Handoff" h WHERE h."bookingId"=b.id AND h."performedBy"=b."ownerId"
                    AND h."ownerConditionConfirmed" AND h."confirmedBy" IS NULL AND h."confirmedAt" IS NULL
                    AND NOT h."conditionConfirmed"))))
          OR (s.stage='RETURN' AND b.status='IN_USE' AND NOT EXISTS (
                SELECT FROM public."Return" r WHERE r."bookingId"=b.id)))
        AND NOT EXISTS (SELECT FROM manual_panel.attendance_action a
          WHERE a.booking_id=b.id AND a.stage=s.stage)
        AND NOT EXISTS (SELECT FROM public."MeetupCheckIn" g
          WHERE g."bookingId"=b.id AND g.purpose=s.stage AND g.outcome='VERIFIED')
        AND NOT EXISTS (SELECT FROM public."MeetupChallenge" q
          WHERE q."bookingId"=b.id AND q.purpose=s.stage)
        AND NOT EXISTS (SELECT FROM public."MeetupFallback" f
          WHERE f."bookingId"=b.id AND f.purpose=s.stage);
    CREATE OR REPLACE VIEW manual_panel.handoff_history AS
      SELECT r.*, a.decided_at, COALESCE(a.decision,CASE WHEN s.booking_id IS NULL OR
        r.proposed_at <= statement_timestamp() AT TIME ZONE 'UTC' THEN 'EXPIRED' ELSE 'PENDING' END) AS status
      FROM manual_panel.handoff_request r LEFT JOIN manual_panel.handoff_answer a ON a.request_id=r.id
        LEFT JOIN manual_panel.handoff_slot s ON (s.booking_id,s.stage,s.current_at,s.revision)
        =(r.booking_id,r.stage,r.current_at,r.revision);
    REVOKE ALL ON manual_panel.handoff_request,manual_panel.handoff_answer,
      manual_panel.handoff_slot,manual_panel.handoff_history FROM PUBLIC,lendya_staging_app;
    GRANT SELECT ON manual_panel.handoff_slot,manual_panel.handoff_history TO lendya_staging_app;

    -- Keep direct app writes from silently moving an existing appointment.
    CREATE OR REPLACE FUNCTION manual_panel.guard_handoff_time() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $guard$
    BEGIN
      IF current_user='lendya_staging_app' AND (OLD."startAt",OLD."endAt") IS DISTINCT FROM (NEW."startAt",NEW."endAt")
        THEN RAISE EXCEPTION 'A mutual handoff agreement is required' USING ERRCODE='42501'; END IF;
      RETURN NEW;
    END $guard$;
    DROP TRIGGER IF EXISTS guard_handoff_time ON public."Booking";
    CREATE TRIGGER guard_handoff_time BEFORE UPDATE OF "startAt","endAt" ON public."Booking"
      FOR EACH ROW EXECUTE FUNCTION manual_panel.guard_handoff_time();

    CREATE OR REPLACE FUNCTION manual_panel.request_handoff(
      p_token text,p_actor int,p_thread int,p_action text,p_request int,
      p_booking int,p_stage text,p_kind text,p_current timestamp,p_proposed timestamp
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $change$
    DECLARE
      b public."Booking"%ROWTYPE;
      slot manual_panel.handoff_slot%ROWTYPE;
      proposal manual_panel.handoff_request%ROWTYPE;
      previous manual_panel.handoff_answer%ROWTYPE;
      expires timestamp;
      at_time timestamp;
      start_at timestamp;
      end_at timestamp;
      answer text;
    BEGIN
      IF p_action IS NULL OR p_action NOT IN ('PROPOSE','ACCEPT','DECLINE','WITHDRAW') THEN RETURN 'invalid'; END IF;
      IF p_action<>'PROPOSE' THEN
        SELECT * INTO proposal FROM manual_panel.handoff_request WHERE id=p_request AND conversation_id=p_thread;
        IF NOT FOUND THEN RETURN 'denied'; END IF;
        p_booking := proposal.booking_id;
        p_current := proposal.current_at;
        p_proposed := proposal.proposed_at;
        p_stage := proposal.stage;
        p_kind := proposal.kind;
      END IF;
      SELECT * INTO b FROM public."Booking"
        WHERE id=p_booking AND p_actor IN ("ownerId","renterId") FOR NO KEY UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      PERFORM FROM public."Listing" WHERE id=b."listingId" AND "ownerId"=b."ownerId" AND NOT "adminRestricted"
        FOR NO KEY UPDATE;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      PERFORM FROM public."User" WHERE id IN (b."ownerId",b."renterId") ORDER BY id FOR UPDATE;
      PERFORM FROM public."Conversation" WHERE id=p_thread AND
        ("listingId","ownerId","borrowerId")=(b."listingId",b."ownerId",b."renterId") FOR UPDATE;
      IF NOT FOUND OR (SELECT count(*) FROM public."ConversationParticipant" cp JOIN public."User" u ON u.id=cp."userId"
          WHERE cp."conversationId"=p_thread AND u.id IN (b."ownerId",b."renterId")
            AND u."accountStatus"='ACTIVE' AND u.role='USER')<>2
        OR EXISTS (SELECT FROM public."UserBlock" WHERE ("blockerId","blockedId") IN
            ((b."ownerId",b."renterId"),(b."renterId",b."ownerId"))) THEN RETURN 'denied'; END IF;
      SELECT "expiresAt" INTO expires FROM public."AuthSession" WHERE "userId"=p_actor
        AND "tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR SHARE;
      at_time := clock_timestamp() AT TIME ZONE 'UTC';
      IF NOT FOUND OR expires<=at_time THEN RETURN 'denied'; END IF;
      IF p_action<>'PROPOSE' THEN
        IF (p_actor=proposal.requester_id) IS DISTINCT FROM (p_action='WITHDRAW') THEN RETURN 'denied'; END IF;
        answer := CASE p_action WHEN 'ACCEPT' THEN 'ACCEPTED' WHEN 'DECLINE' THEN 'DECLINED' ELSE 'WITHDRAWN' END;
        SELECT * INTO previous FROM manual_panel.handoff_answer WHERE request_id=p_request;
        IF FOUND THEN RETURN CASE WHEN previous.actor_id=p_actor AND previous.decision=answer
          THEN 'replayed' ELSE 'conflict' END; END IF;
      ELSIF p_kind IS NULL OR p_kind NOT IN ('EXTEND','RESCHEDULE') OR
          (p_kind='RESCHEDULE' AND p_actor<>b."ownerId") THEN RETURN 'denied';
      END IF;

      SELECT * INTO slot FROM manual_panel.handoff_slot WHERE booking_id=p_booking;
      IF NOT FOUND OR p_current IS DISTINCT FROM slot.current_at OR p_stage IS DISTINCT FROM slot.stage
        OR (p_action<>'PROPOSE' AND proposal.revision<>slot.revision)
        OR p_current<=at_time OR p_proposed IS NULL OR NOT isfinite(p_proposed) OR p_proposed<=at_time
        OR date_trunc('minute',p_proposed)<>p_proposed OR p_proposed=p_current OR (p_kind='EXTEND' AND p_proposed<p_current) THEN RETURN 'expired'; END IF;

      IF p_action IN ('PROPOSE','ACCEPT') THEN
        start_at := CASE WHEN p_stage='PICKUP' THEN p_proposed ELSE b."startAt" END;
        end_at := CASE WHEN p_stage='RETURN' THEN p_proposed ELSE b."endAt" END;
        IF start_at>=end_at OR end_at-start_at > interval '${maxDurationDays} days' THEN RETURN 'duration'; END IF;
        IF EXISTS (SELECT FROM public."Booking" other WHERE other.id<>p_booking AND other."listingId"=b."listingId"
          AND (other.status IN ('DISPUTED','HANDOFF_PENDING','IN_USE','RETURN_PENDING','INSPECTION')
            OR (other.status='CONFIRMED' AND other."startAt"<end_at AND other."endAt">start_at)))
          THEN RETURN 'overlap'; END IF;
      END IF;
      IF p_action='PROPOSE' THEN
        SELECT r.* INTO proposal FROM manual_panel.handoff_request r
          WHERE r.booking_id=p_booking AND r.stage=p_stage AND r.revision=slot.revision
            AND r.current_at=p_current AND r.proposed_at>at_time
            AND NOT EXISTS (SELECT FROM manual_panel.handoff_answer a WHERE a.request_id=r.id);
        IF FOUND THEN RETURN CASE WHEN proposal.requester_id=p_actor AND proposal.kind=p_kind
          AND proposal.proposed_at=p_proposed THEN 'replayed' ELSE 'conflict' END; END IF;
        INSERT INTO manual_panel.handoff_request
          (conversation_id,booking_id,requester_id,stage,kind,current_at,proposed_at,revision)
          VALUES(p_thread,p_booking,p_actor,p_stage,p_kind,p_current,p_proposed,slot.revision);
      ELSE
        INSERT INTO manual_panel.handoff_answer(request_id,actor_id,decision) VALUES(p_request,p_actor,answer);
        IF p_action='ACCEPT' THEN
          UPDATE public."Booking" SET "startAt"=start_at,"endAt"=end_at,"updatedAt"=at_time WHERE id=p_booking;
        END IF;
      END IF;
      RETURN 'created';
    END $change$;
    REVOKE ALL ON FUNCTION manual_panel.request_handoff(text,int,int,text,int,int,text,text,timestamp,timestamp) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.request_handoff(text,int,int,text,int,int,text,text,timestamp,timestamp) TO lendya_staging_app;
  `);
}
