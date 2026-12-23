import { installReturnCases } from "./staging-return-case";
import { installReturnFollowUp } from "./staging-return-follow-up";
import { installStagingReturnPlan } from "./staging-return-plan";
import type { Client } from "pg";
import { GRACE_MINUTES, RETURN_REVIEW_HOURS, TEST_PICKUP_MINUTES, TEST_RETURN_MINUTES, NO_SHOW_POINTS, OWNER_RETURN_POINTS, REWARD_POINTS } from "../lib/trust/policy";

// Provisioned in the same transaction as the other isolated Railway features.
// There is no grant to change a User's trustScore or edit a submitted event.
export async function installStagingTrust(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.attendance_action (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      booking_id integer NOT NULL REFERENCES public."Booking"(id),
      stage text NOT NULL CHECK (stage IN ('PICKUP','RETURN')),
      actor_id integer NOT NULL REFERENCES public."User"(id),
      action text NOT NULL CHECK (action IN ('NOTE','OWNER','RENTER','DISMISS','REVERSE')),
      subject_id integer REFERENCES public."User"(id),
      note text NOT NULL CHECK (length(note) BETWEEN 1 AND 500 AND note ~ '[^[:space:]]'),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK ((subject_id IS NOT NULL) = (action IN ('OWNER','RENTER','REVERSE')))
    );
    -- Never accelerate an existing case, even when the switch is turned on later.
    ALTER TABLE manual_panel.attendance_action
      ADD COLUMN IF NOT EXISTS developer_timing boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX IF NOT EXISTS attendance_note ON manual_panel.attendance_action
      (booking_id,stage,actor_id) WHERE action='NOTE';
    CREATE UNIQUE INDEX IF NOT EXISTS attendance_review ON manual_panel.attendance_action
      (booking_id,stage) WHERE action IN ('OWNER','RENTER','DISMISS');
    CREATE UNIQUE INDEX IF NOT EXISTS attendance_reversal ON manual_panel.attendance_action
      (booking_id,stage) WHERE action='REVERSE';

    -- Both sites opt in locally. Unbound callers keep the normal window. No pooled
    -- session flag survives the transaction. False or missing modes fail closed.
    CREATE OR REPLACE FUNCTION manual_panel.handoff_minutes(phase text)
    RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $minutes$
      SELECT CASE WHEN current_setting('lendya.handoff_tests',true)='on'
                   AND (SELECT enabled FROM manual_panel.location_event ORDER BY id DESC LIMIT 1)
        THEN CASE phase WHEN 'PICKUP' THEN ${TEST_PICKUP_MINUTES} WHEN 'RETURN' THEN ${TEST_RETURN_MINUTES}
                        ELSE ${GRACE_MINUTES} END
        ELSE ${GRACE_MINUTES} END
    $minutes$;
    REVOKE ALL ON FUNCTION manual_panel.handoff_minutes(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.handoff_minutes(text) TO lendya_staging_app;

    -- An elapsed appointment is a reason to review, never an assignment of fault.
    -- Booking and custody instants use UTC timestamp-without-zone.
    CREATE OR REPLACE VIEW manual_panel.attendance_schedule AS
      SELECT b.id AS booking_id, phase.stage, phase.due_at,
        (phase.due_at + make_interval(mins => manual_panel.handoff_minutes(phase.stage)) <=
          statement_timestamp() AT TIME ZONE 'UTC'
          -- A saved test decision keeps return coordination available after the
          -- switch is turned off. Dismissal still closes the attendance review.
          OR EXISTS (SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=b.id
            AND a.stage=phase.stage AND a.developer_timing AND
            (a.action IN ('OWNER','RENTER') OR (a.stage='RETURN' AND a.action='DISMISS')))
        ) AS reviewable,
        (SELECT d.id FROM public."Dispute" d WHERE d."bookingId"=b.id AND d.status='OPEN'
           ORDER BY d.id DESC LIMIT 1) AS open_dispute_id,
        -- Availability for statements and chat is independent of the first decision.
        phase.due_at + CASE
          WHEN phase.stage='RETURN' AND manual_panel.handoff_minutes(phase.stage)=${GRACE_MINUTES}
            THEN interval '${RETURN_REVIEW_HOURS} hours'
          ELSE make_interval(mins => manual_panel.handoff_minutes(phase.stage))
        END AS decision_at
      FROM public."Booking" b JOIN public."RentalCustody" c ON c."bookingId"=b.id
      CROSS JOIN LATERAL (VALUES (
        CASE WHEN c."pickupAt" IS NULL THEN 'PICKUP' ELSE 'RETURN' END,
        CASE WHEN c."pickupAt" IS NULL THEN b."startAt" ELSE b."endAt" END
      )) phase(stage,due_at)
      WHERE c.enrolled AND NOT c.ambiguous AND c."receivedAt" IS NULL
        AND b."ownerId" <> b."renterId"
        AND ((b.status IN ('CONFIRMED','HANDOFF_PENDING') AND c."pickupAt" IS NULL)
          OR (c."pickupAt" IS NOT NULL AND ((b.status='IN_USE' AND NOT c.submitted)
            OR (b.status='RETURN_PENDING' AND c.submitted) OR b.status='DISPUTED')));

    CREATE OR REPLACE VIEW manual_panel.attendance_stage AS
      SELECT booking_id,stage,due_at,reviewable,decision_at FROM manual_panel.attendance_schedule s
      WHERE s.open_dispute_id IS NULL AND NOT EXISTS (
        SELECT FROM manual_panel.attendance_action a
        WHERE a.booking_id=s.booking_id AND a.stage=s.stage AND a.action<>'NOTE'
      );

    CREATE OR REPLACE VIEW manual_panel.attendance_decision AS
      SELECT DISTINCT ON (booking_id,stage) booking_id,stage,actor_id,action,subject_id,note,recorded_at
      FROM manual_panel.attendance_action WHERE action<>'NOTE'
      ORDER BY booking_id,stage,id DESC;

    -- An attendance decision never clears an outstanding physical return.
    -- Open disputes go to the existing case, without a parallel judgment.
    CREATE OR REPLACE VIEW manual_panel.attendance_queue AS
      SELECT booking_id, stage, s.due_at, s.open_dispute_id, d.action,d.note,d.recorded_at,
        (s.stage='RETURN') IS TRUE AS outstanding,
        (d.action IS NULL AND s.open_dispute_id IS NULL
          AND s.decision_at<=statement_timestamp() AT TIME ZONE 'UTC') IS TRUE AS decision_ready
      FROM manual_panel.attendance_schedule s FULL JOIN manual_panel.attendance_decision d
        USING (booking_id,stage)
      WHERE (s.stage='RETURN' AND s.due_at<=statement_timestamp() AT TIME ZONE 'UTC')
         OR s.reviewable OR d.action IS NOT NULL;

    -- Approval is the same unique, immutable event used to pay both wallets.
    -- A pending bill or a failed payment is never a point. Use the billing
    -- custody checks rather than a second, stricter set of photo/location rules.
    CREATE OR REPLACE VIEW manual_panel.trust_completion AS
      SELECT r.booking_id, r.owner_id, r.renter_id, r.approved_at AT TIME ZONE 'UTC' AS at,
        CASE
          WHEN EXISTS (SELECT FROM public."Dispute" d WHERE d."bookingId"=r.booking_id) THEN 'DISPUTE'
          WHEN EXISTS (SELECT FROM manual_panel.attendance_decision a
             WHERE a.booking_id=r.booking_id AND a.action IN ('OWNER','RENTER')) THEN 'NO_SHOW'
          WHEN r.clean IS NOT TRUE OR NOT r.accepted OR r.completed_at IS NULL THEN 'INCOMPLETE'
          WHEN r.approved_at IS NULL THEN 'AWAITING_APPROVAL'
          WHEN r.held THEN 'INCOMPLETE'
          ELSE 'EARNED'
        END AS result
      FROM manual_panel.rental_state r WHERE r.status='COMPLETED';
    REVOKE ALL ON manual_panel.trust_completion FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.trust_completion TO lendya_staging_app;

    CREATE OR REPLACE VIEW manual_panel.trust_event AS
      SELECT c.booking_id, 'COMPLETE'::text AS stage, member.user_id,
        ${REWARD_POINTS}::int AS points, c.at
      FROM manual_panel.trust_completion c
      CROSS JOIN LATERAL (VALUES (c.owner_id), (c.renter_id)) member(user_id)
      WHERE c.result='EARNED'
      UNION ALL
      SELECT booking_id, stage, subject_id,
        CASE WHEN stage='RETURN' AND action='OWNER' THEN -${OWNER_RETURN_POINTS} ELSE -${NO_SHOW_POINTS} END,
        recorded_at AT TIME ZONE 'UTC'
        FROM manual_panel.attendance_decision WHERE action IN ('OWNER','RENTER')
      UNION ALL
      SELECT booking_id, 'DISPUTE', subject_id, -deduction, decided_at
        FROM manual_panel.dispute_decision WHERE action='CONFIRM';

    REVOKE ALL ON manual_panel.attendance_action, manual_panel.attendance_stage,
      manual_panel.attendance_schedule, manual_panel.attendance_queue,
      manual_panel.attendance_decision, manual_panel.trust_event FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.attendance_action, manual_panel.attendance_stage,
      manual_panel.attendance_schedule, manual_panel.attendance_queue,
      manual_panel.attendance_decision, manual_panel.trust_event TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.record_attendance(
      p_token text, p_actor int, p_booking int, p_stage text, p_action text,
      p_note text, p_review text DEFAULT NULL
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $record$
    DECLARE
      b public."Booking"%ROWTYPE;
      previous manual_panel.attendance_action%ROWTYPE;
      affected int;
      reviewed text;
      fast boolean;
      expires timestamp;
    BEGIN
      IF p_action IS NULL OR p_action NOT IN ('NOTE','OWNER','RENTER','DISMISS','REVERSE')
        OR p_stage IS NULL OR p_stage NOT IN ('PICKUP','RETURN')
        OR p_note IS NULL OR length(p_note) NOT BETWEEN 1 AND 500 OR p_note !~ '[^[:space:]]'
      THEN RETURN 'invalid'; END IF;

      -- Same booking lock as the handoff, return, cancellation and dispute writers.
      SELECT * INTO b FROM public."Booking" WHERE id=p_booking FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      IF p_action='NOTE' AND p_actor NOT IN (b."ownerId",b."renterId") THEN RETURN 'denied'; END IF;
      IF p_action<>'NOTE' AND p_actor IN (b."ownerId",b."renterId") THEN RETURN 'denied'; END IF;

      SELECT s."expiresAt" INTO expires FROM public."AuthSession" s
        JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE'
          AND ((p_action='NOTE' AND u.role='USER') OR (p_action<>'NOTE' AND u.role='ADMIN'))
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF s,u;
      IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;

      IF p_action='NOTE' THEN
        SELECT * INTO previous FROM manual_panel.attendance_action
          WHERE booking_id=p_booking AND stage=p_stage AND actor_id=p_actor AND action='NOTE';
        IF FOUND THEN
          RETURN CASE WHEN previous.note=p_note THEN 'replayed' ELSE 'conflict' END;
        END IF;
      ELSE
        SELECT * INTO previous FROM manual_panel.attendance_action
          WHERE booking_id=p_booking AND stage=p_stage AND action<>'NOTE' ORDER BY id DESC LIMIT 1;
        IF FOUND THEN
          IF previous.action=p_action AND previous.actor_id=p_actor AND previous.note=p_note THEN
            RETURN 'replayed';
          END IF;
          IF p_action<>'REVERSE' OR previous.action NOT IN ('OWNER','RENTER') THEN
            RETURN 'conflict';
          END IF;
          affected := previous.subject_id;
        ELSIF p_action='REVERSE' THEN RETURN 'unavailable'; END IF;
      END IF;

      IF p_action<>'REVERSE' AND NOT EXISTS (
        SELECT FROM manual_panel.attendance_stage WHERE booking_id=p_booking AND stage=p_stage AND reviewable
      ) THEN RETURN 'unavailable'; END IF;

      -- Recheck under the booking lock for both services, including older callers.
      -- Replays and reversals of existing decisions retain their original effect.
      IF p_action IN ('OWNER','RENTER','DISMISS') AND NOT EXISTS (
        SELECT FROM manual_panel.attendance_stage WHERE booking_id=p_booking AND stage=p_stage
          AND decision_at<=statement_timestamp() AT TIME ZONE 'UTC'
      ) THEN RETURN 'waiting'; END IF;

      fast := manual_panel.handoff_minutes(p_stage) < ${GRACE_MINUTES};
      IF p_action IN ('OWNER','RENTER') THEN
        -- Notes are immutable and single-use, so this snapshot detects either
        -- side submitting a new statement while the Admin form was open.
        SELECT 'both:' || count(*) FILTER (WHERE actor_id=b."ownerId")::text
                      || count(*) FILTER (WHERE actor_id=b."renterId")::text INTO reviewed
          FROM manual_panel.attendance_action WHERE booking_id=p_booking AND stage=p_stage AND action='NOTE';
        -- A form rendered under normal terms cannot authorize a fast charge.
        IF fast THEN reviewed := reviewed || ':test'; END IF;
        IF p_review IS DISTINCT FROM reviewed THEN RETURN 'conflict'; END IF;
        affected := CASE WHEN p_action='OWNER' THEN b."ownerId" ELSE b."renterId" END;
      END IF;

      INSERT INTO manual_panel.attendance_action (booking_id,stage,actor_id,action,subject_id,note,developer_timing)
        VALUES(p_booking,p_stage,p_actor,p_action,affected,p_note,fast);
      IF p_action<>'NOTE' THEN
        INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,
          "previousState","newState","createdAt")
        VALUES (p_actor,'HANDOFF_ATTENDANCE_' || p_action,'BOOKING',p_booking,p_note,
          jsonb_build_object('stage',p_stage,'decision',previous.action),
          jsonb_build_object('stage',p_stage,'decision',p_action,'memberId',affected,'review',reviewed),
          clock_timestamp() AT TIME ZONE 'UTC');
      END IF;
      RETURN 'created';
    END $record$;
    REVOKE ALL ON FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text) TO lendya_staging_app;
  `);
  await installStagingReturnPlan(client);
  await installReturnFollowUp(client);
  await installReturnCases(client);
}
