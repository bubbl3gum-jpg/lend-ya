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
    CREATE OR REPLACE VIEW manual_panel.return_plan AS
      SELECT DISTINCT ON (booking_id) booking_id, jsonb_build_object(
        'version',version, 'at',proposed_at, 'accepted',action='ACCEPT', 'declined',action='DECLINE'
      ) AS details
      FROM manual_panel.return_plan_event ORDER BY booking_id,version DESC;
    REVOKE ALL ON manual_panel.return_plan_event, manual_panel.return_plan FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.return_plan TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.set_return_plan(
      p_token text, p_actor int, p_booking int, p_action text, p_version int, p_at timestamptz
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $plan$
    DECLARE
      previous manual_panel.return_plan_event%ROWTYPE;
      proposer int;
      expires timestamp;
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
      SELECT d.subject_id INTO proposer FROM manual_panel.attendance_decision d
        JOIN manual_panel.attendance_schedule s USING (booking_id,stage)
        WHERE booking_id=p_booking AND stage='RETURN' AND s.reviewable AND s.open_dispute_id IS NULL
          AND d.action IN ('OWNER','RENTER');
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      IF (p_action='PROPOSE') <> (p_actor=proposer) THEN RETURN 'denied'; END IF;
      SELECT * INTO previous FROM manual_panel.return_plan_event
        WHERE booking_id=p_booking ORDER BY version DESC LIMIT 1;
      IF previous.version=p_version+1 AND previous.actor_id=p_actor AND previous.action=p_action
        AND (p_action<>'PROPOSE' OR previous.proposed_at=p_at)
      THEN RETURN 'replayed'; END IF;
      IF p_version<>coalesce(previous.version,0) OR previous.action='ACCEPT' THEN RETURN 'conflict'; END IF;
      IF p_action='PROPOSE' THEN
        IF p_at<=clock_timestamp() THEN RETURN 'invalid'; END IF;
      ELSE
        IF previous.action IS DISTINCT FROM 'PROPOSE' THEN RETURN 'conflict'; END IF;
        IF p_action='ACCEPT' AND previous.proposed_at<=clock_timestamp() THEN RETURN 'expired'; END IF;
        p_at := previous.proposed_at;
      END IF;
      INSERT INTO manual_panel.return_plan_event (booking_id,version,actor_id,action,proposed_at)
        VALUES(p_booking,p_version+1,p_actor,p_action,p_at);
      RETURN 'created';
    END $plan$;
    REVOKE ALL ON FUNCTION manual_panel.set_return_plan(text,int,int,text,int,timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.set_return_plan(text,int,int,text,int,timestamptz) TO lendya_staging_app;
  `);
}
