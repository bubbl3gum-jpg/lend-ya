import { GRACE_MINUTES, RETURN_LIMIT_HOURS } from "../lib/trust/policy";
import type { Client } from "pg";

// Changing an agreed meetup never rewrites Booking.endAt, a QR receipt or a bill.
export async function installStagingReturnPlan(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.return_plan_event (
      booking_id integer NOT NULL REFERENCES public."Booking"(id),
      version integer NOT NULL CHECK(version>0),
      actor_id integer NOT NULL REFERENCES public."User"(id),
      action text NOT NULL CHECK(action IN ('PROPOSE','ACCEPT','DECLINE')),
      proposed_at timestamptz NOT NULL CHECK(isfinite(proposed_at)),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (booking_id,version)
    );
    -- Record a missed replacement separately. The first attendance decision
    -- remains the only source of trust deductions, grace and billing limits.
    CREATE TABLE IF NOT EXISTS manual_panel.return_plan_miss (
      booking_id integer NOT NULL,
      version integer NOT NULL,
      actor_id integer NOT NULL REFERENCES public."User"(id),
      reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500 AND reason ~ '[^[:space:]]'),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (booking_id,version),
      FOREIGN KEY (booking_id,version) REFERENCES manual_panel.return_plan_event(booking_id,version)
    );
    CREATE OR REPLACE VIEW manual_panel.return_plan AS
      SELECT DISTINCT ON (p.booking_id) p.booking_id, jsonb_build_object(
        'version',p.version, 'at',p.proposed_at,
        'accepted',p.action='ACCEPT' AND m.version IS NULL, 'declined',p.action='DECLINE'
      ) || CASE WHEN m.version IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('missed',true) END AS details
      FROM manual_panel.return_plan_event p LEFT JOIN manual_panel.return_plan_miss m USING (booking_id,version)
      ORDER BY p.booking_id,p.version DESC;
    REVOKE ALL ON manual_panel.return_plan_event, manual_panel.return_plan_miss, manual_panel.return_plan
      FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.return_plan TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.record_repeat_miss(
      p_token text,p_actor int,p_booking int,p_version int,p_reason text,p_both boolean
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $miss$
    DECLARE
      plan manual_panel.return_plan_event%ROWTYPE;
      previous manual_panel.return_plan_miss%ROWTYPE;
      renter int;
      expires timestamp;
    BEGIN
      IF p_both IS NOT TRUE OR p_version IS NULL OR p_version<=0
        OR p_reason IS NULL OR length(p_reason) NOT BETWEEN 1 AND 500 OR p_reason !~ '[^[:space:]]'
      THEN RETURN 'invalid'; END IF;

      -- Serialize with return receipts, disputes, decisions and plan changes.
      SELECT "renterId" INTO renter FROM public."Booking"
        WHERE id=p_booking AND p_actor NOT IN ("ownerId","renterId") FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT s."expiresAt" INTO expires FROM public."AuthSession" s
        JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE' AND u.role='ADMIN'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF s,u;
      IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;

      IF NOT EXISTS (
        SELECT FROM manual_panel.attendance_decision d JOIN manual_panel.attendance_schedule s USING (booking_id,stage)
        WHERE booking_id=p_booking AND stage='RETURN' AND d.action='RENTER' AND d.subject_id=renter
          AND s.reviewable AND s.open_dispute_id IS NULL
      ) THEN RETURN 'unavailable'; END IF;
      SELECT * INTO plan FROM manual_panel.return_plan_event
        WHERE booking_id=p_booking ORDER BY version DESC LIMIT 1;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      IF plan.version<>p_version OR plan.action<>'ACCEPT' THEN RETURN 'conflict'; END IF;
      IF plan.proposed_at + interval '${GRACE_MINUTES} minutes' > clock_timestamp()
        THEN RETURN 'unavailable'; END IF;
      SELECT * INTO previous FROM manual_panel.return_plan_miss
        WHERE booking_id=p_booking AND version=p_version;
      IF FOUND THEN
        RETURN CASE WHEN previous.actor_id=p_actor AND previous.reason=p_reason
          THEN 'replayed' ELSE 'conflict' END;
      END IF;

      INSERT INTO manual_panel.return_plan_miss(booking_id,version,actor_id,reason)
        VALUES(p_booking,p_version,p_actor,p_reason);
      -- Keep the private explanation out of the general audit log.
      INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,
        "previousState","newState","createdAt")
        VALUES(p_actor,'RETURN_PLAN_MISSED','BOOKING',p_booking,'Confirmed missed replacement after reviewing both sides',
          jsonb_build_object('stage','RETURN','version',p_version,'accepted',true),
          jsonb_build_object('stage','RETURN','version',p_version,'accepted',false,'missed',true,'bothReviewed',true),
          clock_timestamp() AT TIME ZONE 'UTC');
      RETURN 'created';
    END $miss$;
    REVOKE ALL ON FUNCTION manual_panel.record_repeat_miss(text,int,int,int,text,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.record_repeat_miss(text,int,int,int,text,boolean) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.set_return_plan(
      p_token text, p_actor int, p_booking int, p_action text, p_version int, p_at timestamptz
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $plan$
    DECLARE
      previous manual_panel.return_plan_event%ROWTYPE;
      proposer int;
      missed boolean := false;
      expires timestamp;
      deadline timestamptz;
    BEGIN
      IF p_action IS NULL OR p_action NOT IN ('PROPOSE','ACCEPT','DECLINE')
        OR p_version IS NULL OR p_version<0 OR p_version>=2147483647
        OR (p_action='PROPOSE') <> (p_at IS NOT NULL) OR NOT isfinite(p_at)
      THEN RETURN 'invalid'; END IF;
      PERFORM FROM public."Booking" WHERE id=p_booking AND p_actor IN ("ownerId","renterId") FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT s."expiresAt" INTO expires FROM public."AuthSession" s
        JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE' AND u.role='USER'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF s,u;
      IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;
      SELECT d.subject_id,CASE WHEN d.action='RENTER' THEN d.recorded_at + interval '${RETURN_LIMIT_HOURS} hours' END
        INTO proposer,deadline FROM manual_panel.attendance_decision d
        JOIN manual_panel.attendance_schedule s USING (booking_id,stage)
        WHERE booking_id=p_booking AND stage='RETURN' AND s.reviewable AND s.open_dispute_id IS NULL
          AND d.action IN ('OWNER','RENTER');
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      IF (p_action='PROPOSE') <> (p_actor=proposer) THEN RETURN 'denied'; END IF;
      SELECT * INTO previous FROM manual_panel.return_plan_event
        WHERE booking_id=p_booking ORDER BY version DESC LIMIT 1;
      IF previous.action='ACCEPT' THEN
        missed := EXISTS (SELECT FROM manual_panel.return_plan_miss
          WHERE booking_id=p_booking AND version=previous.version);
      END IF;
      IF NOT missed AND previous.version=p_version+1 AND previous.actor_id=p_actor AND previous.action=p_action
        AND (p_action<>'PROPOSE' OR previous.proposed_at=p_at)
      THEN RETURN 'replayed'; END IF;
      IF p_version<>coalesce(previous.version,0) OR (previous.action='ACCEPT' AND NOT missed)
        THEN RETURN 'conflict'; END IF;
      IF p_action='PROPOSE' THEN
        IF p_at<=clock_timestamp() THEN RETURN 'invalid'; END IF;
      ELSE
        IF previous.action IS DISTINCT FROM 'PROPOSE' THEN RETURN 'conflict'; END IF;
        IF p_action='ACCEPT' AND previous.proposed_at<=clock_timestamp() THEN RETURN 'expired'; END IF;
        p_at := previous.proposed_at;
      END IF;
      IF p_action<>'DECLINE' AND p_at>deadline THEN RETURN 'limit'; END IF;
      INSERT INTO manual_panel.return_plan_event (booking_id,version,actor_id,action,proposed_at)
        VALUES(p_booking,p_version+1,p_actor,p_action,p_at);
      RETURN 'created';
    END $plan$;
    REVOKE ALL ON FUNCTION manual_panel.set_return_plan(text,int,int,text,int,timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.set_return_plan(text,int,int,text,int,timestamptz) TO lendya_staging_app;
  `);
}
