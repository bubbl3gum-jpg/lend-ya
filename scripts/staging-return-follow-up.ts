import type { Client } from "pg";

// Private case work is independent of trust, custody, disputes and settlement.
// Keep references out of participant projections and the general audit log.
export async function installReturnFollowUp(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.return_follow_up_event (
      booking_id int NOT NULL REFERENCES public."Booking"(id),
      action text NOT NULL CHECK(action IN ('CONTACTED','INVESTIGATE','REPORTED')),
      actor_id int NOT NULL REFERENCES public."User"(id),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      reference text,
      PRIMARY KEY (booking_id,action),
      CHECK ((action='REPORTED')=(reference IS NOT NULL)),
      CHECK (reference COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9/-]{2,63}$')
    );
    REVOKE ALL ON manual_panel.return_follow_up_event FROM PUBLIC, lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.return_follow_up_status(p_token text,p_actor int,p_booking int)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $read$
      SELECT jsonb_build_object(
        'contactedAt',max(e.recorded_at) FILTER (WHERE e.action='CONTACTED'),
        'investigatedAt',max(e.recorded_at) FILTER (WHERE e.action='INVESTIGATE'),
        'reportedAt',max(e.recorded_at) FILTER (WHERE e.action='REPORTED'),
        'reference',max(e.reference)
      )
      FROM manual_panel.return_follow_up_event e JOIN public."Booking" b ON b.id=e.booking_id
      WHERE e.booking_id=p_booking AND p_actor NOT IN (b."ownerId",b."renterId")
        AND EXISTS (
          SELECT FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
          WHERE u.id=p_actor AND u."accountStatus"='ACTIVE' AND u.role='ADMIN'
            AND s."expiresAt">statement_timestamp() AT TIME ZONE 'UTC'
            AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        )
      GROUP BY e.booking_id
    $read$;
    REVOKE ALL ON FUNCTION manual_panel.return_follow_up_status(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.return_follow_up_status(text,int,int) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.return_follow_up(
      p_token text,p_actor int,p_booking int,p_action text,p_reference text
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $write$
    DECLARE
      previous manual_panel.return_follow_up_event%ROWTYPE;
      expires timestamp;
    BEGIN
      IF p_action IS NULL OR p_action NOT IN ('CONTACTED','INVESTIGATE','REPORTED')
        OR (p_action='REPORTED')<>(p_reference IS NOT NULL)
        OR p_reference COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9/-]{2,63}$'
      THEN RETURN 'invalid'; END IF;

      PERFORM FROM public."Booking" WHERE id=p_booking AND p_actor NOT IN ("ownerId","renterId") FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT s."expiresAt" INTO expires FROM public."AuthSession" s
        JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE' AND u.role='ADMIN'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF s,u;
      IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;

      IF NOT EXISTS (
        SELECT FROM manual_panel.attendance_decision d JOIN manual_panel.attendance_schedule s USING(booking_id,stage)
        WHERE booking_id=p_booking AND stage='RETURN' AND action='RENTER' AND s.reviewable
      ) THEN RETURN 'unavailable'; END IF;
      SELECT * INTO previous FROM manual_panel.return_follow_up_event
        WHERE booking_id=p_booking AND action=p_action;
      IF FOUND THEN
        RETURN CASE WHEN previous.actor_id=p_actor AND previous.reference IS NOT DISTINCT FROM p_reference
          THEN 'replayed' ELSE 'conflict' END;
      END IF;
      IF p_action='REPORTED' AND NOT EXISTS (
        SELECT FROM manual_panel.return_follow_up_event WHERE booking_id=p_booking AND action='INVESTIGATE'
      ) THEN RETURN 'unavailable'; END IF;

      INSERT INTO manual_panel.return_follow_up_event(booking_id,action,actor_id,reference)
        VALUES(p_booking,p_action,p_actor,p_reference);
      INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
        VALUES(p_actor,'RETURN_FOLLOW_UP_' || p_action,'BOOKING',p_booking,
          CASE p_action WHEN 'CONTACTED' THEN 'Recorded contact with renter'
            WHEN 'INVESTIGATE' THEN 'Opened private non-return review'
            ELSE 'Recorded an existing police report' END,
          jsonb_build_object('stage','RETURN','action','RENTER'),
          jsonb_build_object('stage','RETURN','action',p_action),clock_timestamp() AT TIME ZONE 'UTC');
      RETURN 'created';
    END $write$;
    REVOKE ALL ON FUNCTION manual_panel.return_follow_up(text,int,int,text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.return_follow_up(text,int,int,text,text) TO lendya_staging_app;
  `);
}
