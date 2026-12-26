import type { Client } from "pg";

// The owner installer runs under the same marked workspace lock as staging disputes.
export async function installIncidents(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.theft_report (
      booking_id int PRIMARY KEY REFERENCES public."Booking",
      owner_id int NOT NULL REFERENCES public."User",
      renter_id int NOT NULL REFERENCES public."User",
      state text NOT NULL CHECK(state IN ('OPEN','REVIEW','PAUSED','DISMISSED','RESOLVED')),
      revision int NOT NULL CHECK(revision>0),
      CHECK(owner_id<>renter_id)
    );
    CREATE INDEX IF NOT EXISTS theft_pause_member ON manual_panel.theft_report(renter_id) WHERE state='PAUSED';
    CREATE TABLE IF NOT EXISTS manual_panel.theft_event (
      booking_id int NOT NULL REFERENCES manual_panel.theft_report,
      revision int NOT NULL,
      actor int NOT NULL REFERENCES public."User",
      action text NOT NULL, note text NOT NULL, contact text NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(booking_id,revision)
    );
    REVOKE ALL ON manual_panel.theft_report, manual_panel.theft_event FROM PUBLIC,lendya_staging_app;

    -- Physical receipt ends this case's borrowing pause, independently of
    -- inspection, settlement, case closure and any other open investigation.
    CREATE OR REPLACE VIEW manual_panel.theft_status AS
      SELECT t.*,c."receivedAt" IS NOT NULL AND c.ambiguous IS FALSE AS received,
        (c.enrolled AND NOT c.ambiguous AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NULL
        AND c.status IN ('IN_USE','RETURN_PENDING','DISPUTED')) IS TRUE AS outstanding
      FROM manual_panel.theft_report t LEFT JOIN public."RentalCustody" c ON c."bookingId"=t.booking_id;
    REVOKE ALL ON manual_panel.theft_status FROM PUBLIC,lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.borrowing_paused(p_member int)
    RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pause$
      SELECT EXISTS(SELECT FROM manual_panel.theft_status
        WHERE renter_id=p_member AND state='PAUSED' AND NOT received)
    $pause$;
    REVOKE ALL ON FUNCTION manual_panel.borrowing_paused(int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.borrowing_paused(int) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.check_borrowing()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
    BEGIN
      IF TG_OP='INSERT' OR (OLD.status='PENDING' AND NEW.status='CONFIRMED') THEN
        -- Serialize with pause decisions, including transactions with old snapshots.
        PERFORM manual_panel.lock_wallet(NEW."renterId");
        IF manual_panel.borrowing_paused(NEW."renterId") THEN
          RAISE EXCEPTION 'Borrowing unavailable' USING ERRCODE='23514';
        END IF;
      END IF;
      RETURN NEW;
    END $guard$;
    REVOKE ALL ON FUNCTION manual_panel.check_borrowing() FROM PUBLIC,lendya_staging_app;
    DROP TRIGGER IF EXISTS staging_borrowing ON public."Booking";
    CREATE TRIGGER staging_borrowing BEFORE INSERT OR UPDATE OF status ON public."Booking"
      FOR EACH ROW EXECUTE FUNCTION manual_panel.check_borrowing();

    CREATE OR REPLACE FUNCTION manual_panel.theft_action(
      p_token text,p_actor int,p_booking int,p_revision int,p_action text,p_note text,p_contact text,p_confirm boolean)
    RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $write$
    DECLARE
      b public."Booking"%ROWTYPE; t manual_panel.theft_status%ROWTYPE;
      actor_role text; next_state text; staff boolean;
    BEGIN
      IF session_user<>'lendya_staging_app' OR current_database()<>'hustlen_test_railway_staging'
        OR EXISTS (SELECT FROM founder_decision.seat) THEN RETURN 'denied'; END IF;
      IF p_action NOT IN ('REPORT','UPDATE','RESPOND','REVIEW','PAUSE','LIFT','DISMISS','RESOLVE')
        OR length(p_note)>2000 OR p_note !~ '[^[:space:]]'
        OR length(p_contact)>1000 OR (p_action='REPORT' AND p_contact !~ '[^[:space:]]')
        OR (p_action<>'REPORT' AND p_contact<>'')
        OR (p_action IN ('REPORT','PAUSE') AND NOT p_confirm) THEN RETURN 'invalid'; END IF;
      SELECT * INTO b FROM public."Booking" WHERE id=p_booking FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT u.role::text INTO actor_role FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
          AND s."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE OF u,s;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      staff:=actor_role='ADMIN' AND p_actor NOT IN (b."ownerId",b."renterId");
      IF NOT (CASE WHEN p_action IN ('REPORT','UPDATE') THEN actor_role='USER' AND p_actor=b."ownerId"
        WHEN p_action='RESPOND' THEN actor_role='USER' AND p_actor=b."renterId" ELSE staff END)
        THEN RETURN 'denied'; END IF;
      IF p_action='REPORT' THEN
        IF p_revision<>0 OR NOT EXISTS (SELECT FROM public."RentalCustody" c WHERE c."bookingId"=p_booking
          AND c.enrolled AND NOT c.ambiguous AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NULL
          AND c.status IN ('IN_USE','RETURN_PENDING','DISPUTED')) THEN RETURN 'conflict'; END IF;
        INSERT INTO manual_panel.theft_report VALUES(p_booking,p_actor,b."renterId",'OPEN',1)
          ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RETURN 'conflict'; END IF;
      ELSE
        SELECT * INTO t FROM manual_panel.theft_status WHERE booking_id=p_booking;
        IF NOT FOUND OR t.revision<>p_revision OR t.owner_id<>b."ownerId" OR t.renter_id<>b."renterId"
          OR t.state IN ('RESOLVED','DISMISSED') THEN RETURN 'conflict'; END IF;
        next_state:=CASE
          WHEN p_action='REVIEW' AND t.state='OPEN' THEN 'REVIEW'
          WHEN p_action='PAUSE' AND t.state='REVIEW' AND t.outstanding THEN 'PAUSED'
          WHEN p_action='LIFT' AND t.state='PAUSED' THEN 'REVIEW'
          WHEN p_action='DISMISS' THEN 'DISMISSED'
          WHEN p_action='RESOLVE' AND t.state<>'OPEN' THEN 'RESOLVED'
          WHEN p_action='UPDATE' OR (p_action='RESPOND' AND t.state<>'OPEN') THEN t.state END;
        IF next_state IS NULL THEN RETURN 'conflict'; END IF;
        IF next_state<>t.state AND 'PAUSED' IN (next_state,t.state) THEN
          PERFORM manual_panel.lock_wallet(t.renter_id);
        END IF;
        UPDATE manual_panel.theft_report SET state=next_state,revision=revision+1 WHERE booking_id=p_booking;
        IF staff THEN
          INSERT INTO public."AdminAuditLog"("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
            VALUES(p_actor,'THEFT_REPORT_'||p_action,'BOOKING',p_booking,'Suspected theft report reviewed. See private case notes.',
              jsonb_build_object('state',t.state,'revision',p_revision),
              jsonb_build_object('state',next_state,'revision',p_revision+1),clock_timestamp() AT TIME ZONE 'UTC');
        END IF;
      END IF;
      INSERT INTO manual_panel.theft_event(booking_id,revision,actor,action,note,contact)
        VALUES(p_booking,p_revision+1,p_actor,p_action,p_note,p_contact);
      RETURN 'created';
    END $write$;
    REVOKE ALL ON FUNCTION manual_panel.theft_action(text,int,int,int,text,text,text,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.theft_action(text,int,int,int,text,text,text,boolean) TO lendya_staging_app;

    CREATE TABLE IF NOT EXISTS manual_panel.report_photo (
      id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, booking_id int NOT NULL, revision int NOT NULL,
      mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
      data bytea NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 5242880),
      FOREIGN KEY(booking_id,revision) REFERENCES manual_panel.theft_event
    );
    CREATE INDEX IF NOT EXISTS private_report_images ON manual_panel.report_photo(booking_id,revision);
    CREATE TABLE IF NOT EXISTS manual_panel.report_access (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, booking_id int NOT NULL REFERENCES manual_panel.theft_report,
      actor int NOT NULL REFERENCES public."User", photo int REFERENCES manual_panel.report_photo,
      accessed timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    REVOKE ALL ON manual_panel.report_photo,manual_panel.report_access FROM PUBLIC,lendya_staging_app;

    -- Filter statements inside PostgreSQL. Only a non-party reviewer sees both sides.
    CREATE OR REPLACE FUNCTION manual_panel.theft_feed(p_token text,p_actor int,p_booking int)
    RETURNS SETOF jsonb LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $read$
    BEGIN
      -- Avoid constructing a custody plan for bookings with no report.
      -- STABLE keeps this probe and the authorized read on the same snapshot.
      IF NOT EXISTS (SELECT FROM manual_panel.theft_report
          WHERE p_booking=0 OR booking_id=p_booking) THEN RETURN; END IF;
      RETURN QUERY
      WITH viewer AS (
        SELECT u.role='ADMIN' AS staff FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=p_actor AND u."accountStatus"='ACTIVE' AND session_user='lendya_staging_app'
          AND current_database()='hustlen_test_railway_staging' AND NOT EXISTS(SELECT FROM founder_decision.seat)
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
          AND s."expiresAt">statement_timestamp() AT TIME ZONE 'UTC'
      )
      SELECT jsonb_build_object('booking',t.booking_id,'state',CASE
          WHEN t.state='PAUSED' AND (t.received OR (NOT staff AND p_actor=t.owner_id)) THEN 'REVIEW' ELSE t.state END,
        'revision',t.revision,'received',t.received,'outstanding',t.outstanding,
        'latest',CASE WHEN staff THEN (SELECT jsonb_build_object('action',last.action,'at',last.recorded_at)
          FROM manual_panel.theft_event last WHERE last.booking_id=t.booking_id AND last.revision=t.revision) END,
        'events',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'at',e.recorded_at,'action',e.action,'note',e.note,'contact',e.contact,
          'photos',ARRAY(SELECT p.id FROM manual_panel.report_photo p WHERE p.booking_id=e.booking_id
            AND p.revision=e.revision ORDER BY p.id),
          'actor',CASE WHEN staff THEN e.actor END) ORDER BY e.revision)
          FROM manual_panel.theft_event e WHERE e.booking_id=t.booking_id
          AND p_booking>0 AND (staff OR e.actor=p_actor)),'[]'::jsonb))
      FROM manual_panel.theft_status t CROSS JOIN viewer
      WHERE (p_booking=0 OR t.booking_id=p_booking)
        AND ((staff AND p_actor NOT IN (t.owner_id,t.renter_id))
          OR (NOT staff AND ((p_booking>0 AND p_actor=t.owner_id)
            OR (p_actor=t.renter_id AND t.state<>'OPEN' AND EXISTS(
              SELECT FROM manual_panel.theft_event e WHERE e.booking_id=t.booking_id AND e.action='REVIEW')
              AND (p_booking>0 OR t.state IN ('REVIEW','PAUSED'))))))
      ORDER BY t.state IN ('RESOLVED','DISMISSED'), t.booking_id DESC;
    END
    $read$;
    REVOKE ALL ON FUNCTION manual_panel.theft_feed(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.theft_feed(text,int,int) TO lendya_staging_app;
  `);
}
