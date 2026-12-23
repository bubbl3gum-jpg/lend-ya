import type { Client } from "pg";
import { RETURN_GRACE_HOURS, TEST_RECOVERY_MINUTES } from "../lib/trust/policy";

// Staging proposal. No raw contact reads or general photo deletion for the app role.
export async function installReturnIdentity(client: Pick<Client, "query">) {
  await client.query(`
    CREATE OR REPLACE FUNCTION manual_panel.purge_expired_signup_photos()
    RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $purge$
    DECLARE affected integer;
    BEGIN
      DELETE FROM public."SignupPhotoPair" WHERE "consentVersion" IN ('voluntary-30d-v2','signup-30d-v2')
        AND "consentedAt" <= statement_timestamp() - interval '720 hours';
      GET DIAGNOSTICS affected = ROW_COUNT;
      RETURN affected;
    END $purge$;

    -- Old four-argument calls can read eligible photos only. No legacy
    -- overload may continue returning a phone alongside those photos.
    DROP FUNCTION IF EXISTS manual_panel.review_return_identity(text,int,int,int);
    CREATE OR REPLACE FUNCTION manual_panel.review_return_identity(
      p_token text,p_actor int,p_booking int,p_subject int,p_request text DEFAULT 'PHOTOS')
    RETURNS TABLE(phone bytea,photo boolean)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $view$
    DECLARE
      member_id int;
      session_end timestamp;
      viewed_at timestamptz;
    BEGIN
      IF p_request IS NULL OR p_request NOT IN ('PHOTOS','THEFT_DOCUMENTS') THEN RETURN; END IF;
      -- Serialize with attendance decisions, return plans and receipt writes.
      SELECT b."renterId" INTO member_id FROM public."Booking" b
        WHERE b.id=p_booking AND b."renterId"=p_subject AND b.status='IN_USE' AND p_actor NOT IN (b."ownerId",b."renterId")
        FOR UPDATE;
      IF NOT FOUND THEN RETURN; END IF;
      SELECT s."expiresAt" INTO session_end FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
        WHERE session_user='lendya_staging_app' AND u.id=p_actor AND u."accountStatus"='ACTIVE' AND u.role='ADMIN'
          AND p_token<>'' AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
          AND s."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
        FOR SHARE OF s,u;
      IF session_end IS NULL THEN RETURN; END IF;
      IF NOT EXISTS (
        SELECT FROM manual_panel.attendance_decision d
        JOIN manual_panel.attendance_schedule s USING(booking_id,stage)
        JOIN manual_panel.return_follow_up_event f ON f.booking_id=d.booking_id
        WHERE d.booking_id=p_booking AND d.stage='RETURN' AND d.action='RENTER' AND d.subject_id=member_id
          AND s.reviewable AND s.open_dispute_id IS NULL
          AND f.action='INVESTIGATE' AND f.actor_id=p_actor AND f.recorded_at BETWEEN d.recorded_at AND clock_timestamp()
          AND (p_request='PHOTOS' OR EXISTS (
            SELECT FROM manual_panel.return_follow_up_event report
            WHERE report.booking_id=p_booking AND report.action='REPORTED' AND report.reference IS NOT NULL
              AND report.recorded_at BETWEEN f.recorded_at AND clock_timestamp()
          ))
          AND clock_timestamp()>=d.recorded_at + CASE WHEN EXISTS (
            SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=d.booking_id
              AND a.stage='RETURN' AND a.action='RENTER' AND a.developer_timing
          ) THEN interval '${TEST_RECOVERY_MINUTES} minutes' ELSE interval '${RETURN_GRACE_HOURS} hours' END
          AND NOT EXISTS (SELECT FROM manual_panel.return_plan p WHERE p.booking_id=d.booking_id)
          -- A fresh arrival or fallback acknowledgement ends the silence even
          -- if its short-lived QR assurance has since expired.
          AND NOT EXISTS (
            SELECT FROM public."MeetupCheckIn" c
            WHERE c."bookingId"=d.booking_id AND c."userId"=member_id AND c.purpose='RETURN'
              AND c."createdAt">=d.recorded_at AT TIME ZONE 'UTC'
              AND (c.outcome='VERIFIED' OR (c.outcome='UNAVAILABLE' AND c.reason='TEST_LOCATION'))
          )
          AND NOT EXISTS (
            SELECT FROM public."MeetupFallback" m WHERE m."bookingId"=d.booking_id AND m.purpose='RETURN'
              AND m."borrowerAckAt">=d.recorded_at AT TIME ZONE 'UTC'
          )
      ) THEN RETURN; END IF;


      PERFORM 1 FROM public."User" u WHERE u.id=member_id AND u.role='USER'
        AND NOT EXISTS (SELECT FROM public."StaffAccountAssociation" WHERE "userId"=u.id)
        AND NOT EXISTS (SELECT FROM public."ChatReviewer" WHERE "userId"=u.id) FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;

      phone := NULL;
      photo := false;
      IF p_request='THEFT_DOCUMENTS' THEN
        SELECT r.encrypted_phone INTO phone FROM manual_panel.registration_phone r
          WHERE r.user_id=member_id AND r.version=2 FOR SHARE;
      END IF;
      viewed_at := clock_timestamp();
      IF p_request='PHOTOS' THEN
        SELECT EXISTS (SELECT FROM public."SignupPhotoPair" p WHERE p."userId"=member_id
        AND p."consentVersion" IN ('voluntary-30d-v2','signup-30d-v2')
        AND p."consentedAt"<=viewed_at AND p."consentedAt">viewed_at - interval '720 hours'
        FOR SHARE) INTO photo;
      END IF;
      IF (phone IS NULL AND NOT photo) OR session_end<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN; END IF;

      INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
        VALUES(p_actor,'RETURN_PRIVATE_RECORD_VIEWED','BOOKING',p_booking,
          CASE WHEN phone IS NULL THEN 'Private non-return investigation'
            ELSE 'Suspected theft documentation for recorded police report' END,
          jsonb_build_object('stage','RETURN'),jsonb_build_object('photo',photo,'contact',phone IS NOT NULL),
          viewed_at AT TIME ZONE 'UTC');
      IF NOT FOUND THEN RAISE EXCEPTION 'Private review requires an audit record'; END IF;
      RETURN NEXT;
    END $view$;
    REVOKE ALL ON FUNCTION manual_panel.review_return_identity(text,int,int,int,text),
      manual_panel.purge_expired_signup_photos() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.review_return_identity(text,int,int,int,text),
      manual_panel.purge_expired_signup_photos() TO lendya_staging_app;
  `);
}
