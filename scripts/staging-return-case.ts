import type { Client } from "pg";
import { RETURN_GRACE_HOURS, TEST_RECOVERY_MINUTES, returnUpdateText } from "../lib/trust/policy";

// Only predefined messages can leave the Admin workspace. Keep the private
// follow-up ledger separate, including all report references and staff IDs.
export async function installReturnCases(client: Pick<Client, "query">) {
  const codes = Object.keys(returnUpdateText).map(code => `'${code}'`).join(",");
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.return_case_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      booking_id int NOT NULL REFERENCES public."Booking"(id),
      actor_id int NOT NULL REFERENCES public."User"(id),
      kind text NOT NULL CHECK (kind IN ('REQUEST_HELP',${codes})),
      recorded_at timestamptz NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS return_case_one_request
      ON manual_panel.return_case_event(booking_id) WHERE kind='REQUEST_HELP';
    CREATE INDEX IF NOT EXISTS return_case_history ON manual_panel.return_case_event(booking_id,id);
    REVOKE ALL ON manual_panel.return_case_event FROM PUBLIC, lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.return_case_status(p_token text,p_actor int,p_booking int)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $read$
      SELECT jsonb_build_object(
        'confirmedAt',d.recorded_at,
        'requestedAt',r.recorded_at,
        'contactedAt',f.contacted,
        'investigatedAt',f.investigated,
        'reportedAt',f.reported,
        'update',(SELECT jsonb_build_object('code',e.kind,'at',e.recorded_at)
          FROM manual_panel.return_case_event e WHERE e.booking_id=b.id AND e.kind<>'REQUEST_HELP'
          ORDER BY e.id DESC LIMIT 1),
        'canRequest',(
          p_actor=b."ownerId" AND s.reviewable AND r.id IS NULL
          AND statement_timestamp() >= d.recorded_at + CASE WHEN EXISTS (
            SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=b.id AND a.stage='RETURN'
              AND a.action='RENTER' AND a.developer_timing
          ) THEN interval '${TEST_RECOVERY_MINUTES} minutes' ELSE interval '${RETURN_GRACE_HOURS} hours' END
          AND NOT EXISTS (SELECT FROM manual_panel.return_plan plan WHERE plan.booking_id=b.id
            AND (plan.details->>'accepted')::boolean AND (plan.details->>'at')::timestamptz>statement_timestamp())
        ) IS TRUE
      )
      FROM manual_panel.attendance_decision d JOIN public."Booking" b ON b.id=d.booking_id
      LEFT JOIN manual_panel.attendance_schedule s ON s.booking_id=b.id AND s.stage='RETURN'
      LEFT JOIN manual_panel.return_case_event r ON r.booking_id=b.id AND r.kind='REQUEST_HELP'
      CROSS JOIN LATERAL (
        SELECT max(e.recorded_at) FILTER (WHERE e.action='CONTACTED') AS contacted,
          max(e.recorded_at) FILTER (WHERE e.action='INVESTIGATE') AS investigated,
          max(e.recorded_at) FILTER (WHERE e.action='REPORTED') AS reported
        FROM manual_panel.return_follow_up_event e WHERE e.booking_id=b.id
      ) f
      WHERE b.id=p_booking AND d.stage='RETURN' AND d.action='RENTER' AND d.subject_id=b."renterId"
        AND EXISTS (
          SELECT FROM public."AuthSession" a JOIN public."User" u ON u.id=a."userId"
          WHERE u.id=p_actor AND u."accountStatus"='ACTIVE'
            AND ((u.role='USER' AND p_actor=b."ownerId")
              OR (u.role='ADMIN' AND p_actor NOT IN (b."ownerId",b."renterId")))
            AND a."expiresAt">statement_timestamp() AT TIME ZONE 'UTC'
            AND a."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        )
    $read$;
    REVOKE ALL ON FUNCTION manual_panel.return_case_status(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.return_case_status(text,int,int) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.record_return_case(
      p_token text,p_actor int,p_booking int,p_kind text,p_previous text
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $write$
    DECLARE
      requesting boolean := p_kind='REQUEST_HELP';
      expires timestamp;
      state jsonb;
      last_update timestamptz;
      requested timestamptz;
      event_time timestamptz;
    BEGIN
      IF p_kind IS NULL OR p_kind NOT IN ('REQUEST_HELP',${codes}) OR p_previous IS NULL
        OR (requesting AND p_previous<>'') THEN RETURN 'invalid'; END IF;
      PERFORM FROM public."Booking" WHERE id=p_booking AND
        CASE WHEN requesting THEN p_actor="ownerId" ELSE p_actor NOT IN ("ownerId","renterId") END FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT a."expiresAt" INTO expires FROM public."AuthSession" a JOIN public."User" u ON u.id=a."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE'
          AND ((requesting AND u.role='USER') OR (NOT requesting AND u.role='ADMIN'))
          AND a."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF a,u;
      IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;
      state := manual_panel.return_case_status(p_token,p_actor,p_booking);
      IF state IS NULL OR NOT EXISTS (
        SELECT FROM manual_panel.attendance_schedule WHERE booking_id=p_booking AND stage='RETURN' AND reviewable
      ) THEN RETURN 'unavailable'; END IF;
      last_update := (state#>>'{update,at}')::timestamptz;
      requested := (state->>'requestedAt')::timestamptz;
      IF requesting THEN
        IF requested IS NOT NULL THEN RETURN 'replayed'; END IF;
        IF (state->>'canRequest')::boolean IS NOT TRUE THEN RETURN 'unavailable'; END IF;
      ELSE
        IF state#>>'{update,code}'=p_kind AND (requested IS NULL OR requested<last_update)
          THEN RETURN 'replayed'; END IF;
        IF p_previous<>coalesce(to_char(last_update AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'')
          THEN RETURN 'conflict'; END IF;
      END IF;
      -- Preserve a strict order even on a same-millisecond request and reply.
      event_time := greatest(date_trunc('milliseconds',clock_timestamp()),
        greatest(requested,last_update) + interval '1 millisecond');
      INSERT INTO manual_panel.return_case_event(booking_id,actor_id,kind,recorded_at)
        VALUES(p_booking,p_actor,p_kind,event_time);
      IF NOT requesting THEN
        INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
          VALUES(p_actor,'RETURN_OWNER_UPDATE','BOOKING',p_booking,'Published return update to owner',
            jsonb_build_object('stage','RETURN','update',state#>>'{update,code}'),
            jsonb_build_object('stage','RETURN','update',p_kind),event_time AT TIME ZONE 'UTC');
      END IF;
      RETURN 'created';
    END $write$;
    REVOKE ALL ON FUNCTION manual_panel.record_return_case(text,int,int,text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.record_return_case(text,int,int,text,text) TO lendya_staging_app;
  `);
}
