import type { Client } from "pg";

// Installed under the same ownership, marker and unappointed-founder checks as
// staging disputes. The index reads the original cases without copying evidence.
export async function installReporting(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.member_report (
      id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      reporter int NOT NULL REFERENCES public."User", subject int NOT NULL REFERENCES public."User",
      category text NOT NULL CHECK(category IN ('SAFETY','SCAM','HARASSMENT','IMPERSONATION','OTHER')),
      note text NOT NULL CHECK(length(note) BETWEEN 1 AND 2000),
      filed timestamptz NOT NULL DEFAULT clock_timestamp(),
      state text NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','REVIEW','UPHELD','DISMISSED')),
      CHECK(reporter<>subject)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS member_report_pending ON manual_panel.member_report(reporter,subject,category)
      WHERE state IN ('OPEN','REVIEW');
    CREATE TABLE IF NOT EXISTS manual_panel.report_step (
      source text NOT NULL, ref int NOT NULL, version int NOT NULL, actor int NOT NULL REFERENCES public."User",
      action text NOT NULL, reason text NOT NULL, recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(source,ref,version)
    );
    CREATE TABLE IF NOT EXISTS manual_panel.report_warning (
      source text NOT NULL, ref int NOT NULL, version int NOT NULL,
      member int NOT NULL REFERENCES public."User", fabricated boolean NOT NULL, occurrence int NOT NULL,
      PRIMARY KEY(source,ref), UNIQUE(member,fabricated,occurrence),
      FOREIGN KEY(source,ref,version) REFERENCES manual_panel.report_step
    );
    REVOKE ALL ON manual_panel.member_report, manual_panel.report_step, manual_panel.report_warning FROM PUBLIC,lendya_staging_app;
    CREATE OR REPLACE FUNCTION manual_panel.report_role(tok text, actor_id int)
    RETURNS text LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $role$
      SELECT u.role::text FROM public."User" u JOIN public."AuthSession" s ON s."userId"=u.id
      WHERE session_user='lendya_staging_app' AND current_database()='hustlen_test_railway_staging'
        AND NOT EXISTS(SELECT FROM founder_decision.seat) AND u.id=actor_id AND u."accountStatus"='ACTIVE'
        AND s."expiresAt">statement_timestamp() AT TIME ZONE 'UTC'
        AND s."tokenHash"=encode(sha256(convert_to(tok,'UTF8')),'hex')
    $role$;
    REVOKE ALL ON FUNCTION manual_panel.report_role(text,int) FROM PUBLIC,lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.submit_theft(tok text,uid int,bid int,rev int,verb text,
      note text,contact text,confirmed boolean,photos jsonb)
    RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $submit$
    DECLARE outcome text; amount int;
    BEGIN
      IF jsonb_typeof(photos)<>'array' THEN RETURN 'invalid'; END IF;
      amount:=jsonb_array_length(photos);
      IF amount>3 OR (amount>0 AND verb NOT IN ('REPORT','RESPOND','UPDATE')) THEN RETURN 'invalid'; END IF;
      PERFORM FROM public."Booking" WHERE id=bid FOR UPDATE;
      IF amount>0 AND amount+(SELECT count(*) FROM manual_panel.report_photo p
          JOIN manual_panel.theft_event e USING(booking_id,revision) WHERE p.booking_id=bid AND e.actor=uid)>8
        THEN RETURN 'limit'; END IF;
      outcome:=manual_panel.theft_action(tok,uid,bid,rev,verb,note,contact,confirmed);
      IF outcome='created' THEN
        INSERT INTO manual_panel.report_photo(booking_id,revision,mime,data)
          SELECT bid,rev+1,img->>'mime',decode(img->>'data','base64') FROM jsonb_array_elements(photos) img;
      END IF;
      RETURN outcome;
    END $submit$;
    REVOKE ALL ON FUNCTION manual_panel.submit_theft(text,int,int,int,text,text,text,boolean,jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.submit_theft(text,int,int,int,text,text,text,boolean,jsonb) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.open_report_photo(tok text,uid int,pid int)
    RETURNS TABLE(content_type text,bytes bytea) LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $image$
    DECLARE bid int; kind text;
    BEGIN
      kind:=manual_panel.report_role(tok,uid);
      SELECT p.booking_id INTO bid FROM manual_panel.report_photo p JOIN manual_panel.theft_event e USING(booking_id,revision)
        JOIN manual_panel.theft_report t USING(booking_id) WHERE p.id=pid AND
        ((kind='USER' AND e.actor=uid) OR (kind='ADMIN' AND uid NOT IN (t.owner_id,t.renter_id)));
      IF NOT FOUND THEN RETURN; END IF;
      INSERT INTO manual_panel.report_access(booking_id,actor,photo) VALUES(bid,uid,pid);
      RETURN QUERY SELECT mime,data FROM manual_panel.report_photo WHERE id=pid;
    END $image$;
    REVOKE ALL ON FUNCTION manual_panel.open_report_photo(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.open_report_photo(text,int,int) TO lendya_staging_app;

    -- A factual, printable record for the owner or a non-party Admin. Never export
    -- contact details, personnel, text submissions, photos or enforcement decisions.
    CREATE OR REPLACE FUNCTION manual_panel.investigation_record(tok text,uid int,bid int)
    RETURNS jsonb LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $document$
    DECLARE result jsonb; kind text; serial bigint;
    BEGIN
      kind:=manual_panel.report_role(tok,uid);
      SELECT jsonb_build_object('booking',bid,'listing',b."listingId",'title',l.title,
        'pickup',c."pickupAt" AT TIME ZONE 'UTC','due',b."endAt" AT TIME ZONE 'UTC',
        'received',CASE WHEN NOT c.ambiguous THEN c."receivedAt" AT TIME ZONE 'UTC' END,
        'state',CASE WHEN t.state='PAUSED' THEN 'REVIEW' ELSE t.state END,'issued',clock_timestamp(),
        'events',(SELECT jsonb_agg(jsonb_build_object('action',e.action,'at',e.recorded_at) ORDER BY e.revision)
          FROM manual_panel.theft_event e WHERE e.booking_id=bid AND e.action IN ('REPORT','REVIEW','DISMISS','RESOLVE')))
        INTO result FROM manual_panel.theft_report t JOIN public."Booking" b ON b.id=t.booking_id
        JOIN public."Listing" l ON l.id=b."listingId" JOIN public."RentalCustody" c ON c."bookingId"=bid
        WHERE t.booking_id=bid AND ((kind='USER' AND uid=t.owner_id) OR
          (kind='ADMIN' AND uid NOT IN (t.owner_id,t.renter_id)));
      IF NOT FOUND THEN RETURN NULL; END IF;
      INSERT INTO manual_panel.report_access(booking_id,actor) VALUES(bid,uid) RETURNING id INTO serial;
      RETURN result||jsonb_build_object('serial',serial);
    END $document$;
    REVOKE ALL ON FUNCTION manual_panel.investigation_record(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.investigation_record(text,int,int) TO lendya_staging_app;

    CREATE OR REPLACE VIEW manual_panel.report_index AS
      SELECT 'MEMBER'::text source,id ref,reporter,subject,category,state,filed,
        state IN ('OPEN','REVIEW') pending,NULL::int assigned,
        CASE category WHEN 'SAFETY' THEN 1 WHEN 'OTHER' THEN 3 ELSE 2 END urgency
        FROM manual_panel.member_report
      UNION ALL
      SELECT 'LISTING',r.id,r."reporterId",l."ownerId",r.reason,r.status::text,r."createdAt" AT TIME ZONE 'UTC',
        r.status='OPEN',NULL,CASE r.reason WHEN 'Safety concern' THEN 1 WHEN 'Prohibited item' THEN 2 ELSE 3 END FROM public."ListingReport" r JOIN public."Listing" l ON l.id=r."listingId"
      UNION ALL
      SELECT CASE WHEN c.kind='COORDINATION' THEN 'MEETUP' ELSE 'CHAT' END,c.id,c."reporterId",
        CASE WHEN c."reporterId"=v."ownerId" THEN v."borrowerId" ELSE v."ownerId" END,
        c.category,CASE WHEN c.status='OPEN' THEN 'OPEN' WHEN c.decision='DISMISS' AND c.kind='REPORT' THEN 'DISMISSED' ELSE 'CLOSED' END,
        c."createdAt" AT TIME ZONE 'UTC',c.status='OPEN',c."assignedTo",
        CASE WHEN c.category IN ('THREATS','SAFETY_CONCERN') OR (c.kind='COORDINATION' AND c."reportReason"='SAFETY_CONCERN') THEN 1
             WHEN c.kind='REPORT' THEN 2 ELSE 3 END
      FROM public."ChatModerationCase" c JOIN public."Conversation" v ON c."conversationId"=v.id
        WHERE c.kind IN ('REPORT','COORDINATION') AND c."reporterId" IN (v."ownerId",v."borrowerId")
      UNION ALL
      SELECT 'THEFT',t.booking_id,t.owner_id,t.renter_id,'Suspected theft',
        CASE WHEN t.state='PAUSED' AND t.received THEN 'REVIEW' ELSE t.state END,
        e.recorded_at,t.state IN ('OPEN','REVIEW','PAUSED'),NULL,CASE WHEN t.received THEN 3 ELSE 2 END
        FROM manual_panel.theft_status t JOIN manual_panel.theft_event e ON e.booking_id=t.booking_id AND e.revision=1
      UNION ALL
      SELECT 'DISPUTE',d.id,d."openedBy",CASE WHEN d."openedBy"=b."ownerId" THEN b."renterId" ELSE b."ownerId" END,
        'Rental dispute',d.status::text,d."createdAt" AT TIME ZONE 'UTC',d.status='OPEN',NULL,2
        FROM public."Dispute" d JOIN public."Booking" b ON d."bookingId"=b.id;
    REVOKE ALL ON manual_panel.report_index FROM PUBLIC,lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.report_list(tok text,uid int,scope text,channel text,offset_rows int)
    RETURNS SETOF jsonb LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $list$
      WITH viewer AS (SELECT manual_panel.report_role(tok,uid) AS role_name,
        EXISTS(SELECT FROM public."ChatReviewer" WHERE "userId"=uid AND enabled) AS reviewer),
      visible AS (
        SELECT r.*,v.role_name='ADMIN' staff,
          (r.source NOT IN ('CHAT','MEETUP') OR r.assigned=uid) IS TRUE AS scoped,
          coalesce((SELECT CASE s.action WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'STANDARD' THEN 3 END
            FROM manual_panel.report_step s WHERE s.source=r.source AND s.ref=r.ref
            AND s.action IN ('URGENT','HIGH','STANDARD') ORDER BY s.version DESC LIMIT 1),r.urgency) priority
        FROM manual_panel.report_index r CROSS JOIN viewer v
        WHERE (channel='ALL' OR r.source=channel)
          AND (scope='ALL' OR (scope='OPEN' AND r.pending) OR (scope='CLOSED' AND NOT r.pending)
            OR (scope='REPEATED' AND v.role_name='ADMIN'
              AND (r.source<>'CHAT' OR r.assigned=uid)
              AND EXISTS(SELECT FROM manual_panel.report_warning flag WHERE flag.source=r.source AND flag.ref=r.ref
                AND flag.fabricated AND flag.occurrence>=2)))
          AND ((v.role_name='USER' AND uid=r.reporter) OR
            (v.role_name='ADMIN' AND uid NOT IN (r.reporter,r.subject)
              AND (r.source NOT IN ('CHAT','MEETUP') OR v.reviewer)))
      )
      SELECT jsonb_build_object('source',a.source,'ref',a.ref,'category',a.category,'filed',a.filed,
        'pending',a.pending,'state',CASE WHEN NOT staff AND a.state='PAUSED' THEN 'REVIEW' ELSE a.state END)
        || CASE WHEN staff THEN jsonb_build_object('priority',a.priority,'safety',a.urgency=1,'scoped',a.scoped,
          'assigned',a.assigned IS NOT NULL,'version',coalesce((SELECT max(s.version) FROM manual_panel.report_step s
            WHERE s.source=a.source AND s.ref=a.ref),0))
          ELSE '{}'::jsonb END
        || CASE WHEN staff AND scoped THEN jsonb_build_object(
          'reporter',CASE WHEN a.source='MEMBER' OR w.fabricated THEN a.reporter END,
          'subject',CASE WHEN a.source='MEMBER' THEN a.subject END,
          'statement',(SELECT m.note FROM manual_panel.member_report m WHERE a.source='MEMBER' AND m.id=a.ref),
          'history',(SELECT jsonb_agg(jsonb_build_object('action',s.action,'at',s.recorded,'actor',s.actor,'reason',s.reason)
             ORDER BY s.version) FROM manual_panel.report_step s WHERE s.source=a.source AND s.ref=a.ref),
          'warning',w.occurrence,'fabricated',w.fabricated,
          'strikes',CASE WHEN a.source='MEMBER' OR w.fabricated THEN
            (SELECT count(*) FROM manual_panel.report_warning f WHERE f.fabricated AND f.member=a.reporter) END)
          ELSE '{}'::jsonb END
      FROM visible a LEFT JOIN manual_panel.report_warning w USING(source,ref)
      ORDER BY CASE WHEN staff THEN a.pending END DESC, CASE WHEN staff AND a.pending THEN a.priority END,
        CASE WHEN staff AND a.pending THEN a.filed END, a.filed DESC,a.source,a.ref
      LIMIT 26 OFFSET greatest(0,offset_rows)
    $list$;
    REVOKE ALL ON FUNCTION manual_panel.report_list(text,int,text,text,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.report_list(text,int,text,text,int) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.my_warnings(tok text,uid int)
    RETURNS SETOF jsonb LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $warnings$
      SELECT jsonb_build_object('issue',CASE WHEN w.fabricated THEN 'DELIBERATELY_FALSE' ELSE m.category END,
        'number',w.occurrence,'at',s.recorded,'reference',CASE WHEN w.fabricated THEN w.source||' #'||w.ref END)
      FROM manual_panel.report_warning w JOIN manual_panel.report_step s USING(source,ref,version)
        LEFT JOIN manual_panel.member_report m ON w.source='MEMBER' AND m.id=w.ref
      WHERE w.member=uid AND manual_panel.report_role(tok,uid)='USER' ORDER BY s.recorded DESC
    $warnings$;
    REVOKE ALL ON FUNCTION manual_panel.my_warnings(text,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.my_warnings(text,int) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.report_action(tok text,uid int,channel text,item int,expected int,
      verb text,explanation text,attested boolean)
    RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $act$
    DECLARE r manual_panel.report_index%ROWTYPE; role_name text; recipient int; strike int;
    BEGIN
      IF length(explanation)>2000 OR explanation !~ '[^[:space:]]' THEN RETURN 'invalid'; END IF;
      role_name:=manual_panel.report_role(tok,uid);
      IF role_name='USER' AND channel='MEMBER' AND expected=0
        AND verb IN ('SAFETY','SCAM','HARASSMENT','IMPERSONATION','OTHER') THEN
        IF NOT attested OR uid=item OR NOT EXISTS(SELECT FROM public."User" WHERE id=item AND role='USER')
          THEN RETURN 'denied'; END IF;
        PERFORM pg_advisory_xact_lock(182431,uid);
        IF (SELECT count(*) FROM manual_panel.member_report WHERE reporter=uid
          AND filed>clock_timestamp()-interval '1 day')>=10 THEN RETURN 'limit'; END IF;
        INSERT INTO manual_panel.member_report(reporter,subject,category,note) VALUES(uid,item,verb,explanation)
          ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RETURN 'duplicate'; END IF;
        RETURN 'created';
      END IF;
      IF role_name IS DISTINCT FROM 'ADMIN' THEN RETURN 'denied'; END IF;
      -- Lock the source before checking a decision, including legacy cases.
      CASE channel
        WHEN 'MEMBER' THEN PERFORM FROM manual_panel.member_report WHERE id=item FOR UPDATE;
        WHEN 'LISTING' THEN PERFORM FROM public."ListingReport" WHERE id=item FOR UPDATE;
        WHEN 'THEFT' THEN PERFORM FROM public."Booking" WHERE id=item FOR UPDATE;
        WHEN 'DISPUTE' THEN PERFORM FROM public."Dispute" WHERE id=item FOR UPDATE;
        WHEN 'CHAT','MEETUP' THEN
          PERFORM FROM public."ChatReviewer" WHERE "userId"=uid AND enabled FOR SHARE;
          IF NOT FOUND THEN RETURN 'denied'; END IF;
          PERFORM FROM public."ChatModerationCase" WHERE id=item AND "assignedTo"=uid FOR UPDATE;
          IF NOT FOUND THEN RETURN 'denied'; END IF;
        ELSE RETURN 'invalid';
      END CASE;
      -- Recheck after waiting for the source lock, including revocation.
      PERFORM FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
        WHERE u.id=uid AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
        AND s."tokenHash"=encode(sha256(convert_to(tok,'UTF8')),'hex')
        AND s."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE OF u,s;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT * INTO r FROM manual_panel.report_index WHERE source=channel AND ref=item;
      IF NOT FOUND OR uid IN (r.reporter,r.subject) THEN RETURN 'denied'; END IF;
      IF expected<>(SELECT coalesce(max(version),0) FROM manual_panel.report_step WHERE source=channel AND ref=item)
        THEN RETURN 'conflict'; END IF;
      IF verb IN ('URGENT','HIGH','STANDARD') AND r.pending THEN
        IF r.urgency=1 AND verb<>'URGENT' THEN RETURN 'invalid'; END IF;
      ELSIF channel='MEMBER' AND ((verb='REVIEW' AND r.state='OPEN') OR
          (verb='DISMISS' AND r.pending) OR (verb='UPHOLD' AND r.state='REVIEW' AND attested)) THEN
        UPDATE manual_panel.member_report SET state=CASE verb WHEN 'DISMISS' THEN 'DISMISSED'
          WHEN 'UPHOLD' THEN 'UPHELD' ELSE 'REVIEW' END WHERE id=item;
        IF verb='UPHOLD' THEN recipient:=r.subject; END IF;
      ELSIF verb='FABRICATION' AND attested AND r.state='DISMISSED'
          AND channel IN ('MEMBER','LISTING','CHAT','THEFT') AND NOT EXISTS(
            SELECT FROM manual_panel.report_warning WHERE source=channel AND ref=item) THEN
        recipient:=r.reporter;
      ELSE RETURN 'conflict';
      END IF;
      INSERT INTO manual_panel.report_step VALUES(channel,item,expected+1,uid,verb,explanation,clock_timestamp());
      IF recipient IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(182432,recipient);
        SELECT count(*)+1 INTO strike FROM manual_panel.report_warning
          WHERE member=recipient AND fabricated=(verb='FABRICATION');
        INSERT INTO manual_panel.report_warning VALUES(channel,item,expected+1,recipient,verb='FABRICATION',strike);
      END IF;
      INSERT INTO public."AdminAuditLog"("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
        VALUES(uid,'REPORT_'||verb,CASE channel WHEN 'MEMBER' THEN 'MEMBER_REPORT' WHEN 'LISTING' THEN 'REPORT'
          WHEN 'THEFT' THEN 'BOOKING' WHEN 'DISPUTE' THEN 'DISPUTE' ELSE 'CHAT_CASE' END,item,
          'Report decision recorded. Details are restricted to the case.',
          jsonb_build_object('version',expected),jsonb_build_object('version',expected+1,'action',verb),clock_timestamp() AT TIME ZONE 'UTC');
      RETURN 'created';
    END $act$;
    REVOKE ALL ON FUNCTION manual_panel.report_action(text,int,text,int,int,text,text,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.report_action(text,int,text,int,int,text,text,boolean) TO lendya_staging_app;
  `);
}
