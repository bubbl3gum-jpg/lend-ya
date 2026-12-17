// Local proposal only. No runtime import, deploy hook or Prisma migration.
// Apply each export as one owner query in the disposable staging cluster.
// Older clients cannot make early decisions because they cannot name a revision.
const onlyFixture = `
  DO $guard$
  BEGIN
    IF current_database() <> 'hustlen_test_railway_staging'
       OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
       OR session_user <> 'postgres' OR current_user <> session_user
       OR NOT EXISTS (
         SELECT FROM pg_database d JOIN pg_roles r ON r.rolname='lendya_staging_app'
         WHERE d.datname=current_database()
           AND shobj_description(r.oid,'pg_authid') LIKE 'lendya-staging-v1:%'
           AND shobj_description(d.oid,'pg_database')='hustlen-mrt-test:' ||
               left(encode(sha256(convert_to(shobj_description(r.oid,'pg_authid'),'UTF8')),'hex'),24)
       ) OR NOT EXISTS (
         SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'
           AND classid=82399 AND objid=1 AND objsubid=2 AND granted
       )
    THEN RAISE EXCEPTION 'Owned loopback fixture required'; END IF;
  END $guard$;
`;

export const returnProposalSql = onlyFixture + `
  CREATE TABLE IF NOT EXISTS manual_panel.return_finding_revision (
    booking_id int PRIMARY KEY REFERENCES public."Booking"(id),
    revision int NOT NULL CHECK(revision>=0)
  );
  CREATE TABLE IF NOT EXISTS manual_panel.return_finding_vote (
    booking_id int NOT NULL REFERENCES public."Booking"(id),
    revision int NOT NULL CHECK(revision>=0),
    actor_id int NOT NULL REFERENCES public."User"(id),
    finding text NOT NULL CHECK(finding IN ('OWNER','RENTER','DISMISS')),
    due_at timestamp NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(booking_id,revision,actor_id)
  );
  REVOKE ALL ON manual_panel.return_finding_revision,manual_panel.return_finding_vote
    FROM PUBLIC,lendya_staging_app;

  -- Increment even when a change restores previous terms. Never reuse a vote.
  CREATE OR REPLACE FUNCTION manual_panel.invalidate_return_finding()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $invalidate$
  DECLARE bid int;
  BEGIN
    IF TG_TABLE_NAME='Booking' THEN bid:=NEW.id;
    ELSE
      bid:=NEW.booking_id;
      PERFORM FROM public."Booking" WHERE id=bid FOR UPDATE;
    END IF;
    INSERT INTO manual_panel.return_finding_revision AS r VALUES(bid,1)
      ON CONFLICT(booking_id) DO UPDATE SET revision=r.revision+1;
    RETURN NEW;
  END $invalidate$;
  REVOKE ALL ON FUNCTION manual_panel.invalidate_return_finding() FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE TRIGGER invalidate_finding AFTER UPDATE ON public."Booking" FOR EACH ROW
    WHEN ((OLD."ownerId",OLD."renterId",OLD."listingId",OLD."meetingStationId",OLD."startAt",OLD."endAt",
           OLD."dailyPrice",OLD."totalPrice",OLD.deposit,OLD."documentationContextId",OLD.notes,
           OLD.status='DISPUTED')
      IS DISTINCT FROM
          (NEW."ownerId",NEW."renterId",NEW."listingId",NEW."meetingStationId",NEW."startAt",NEW."endAt",
           NEW."dailyPrice",NEW."totalPrice",NEW.deposit,NEW."documentationContextId",NEW.notes,
           NEW.status='DISPUTED'))
    EXECUTE FUNCTION manual_panel.invalidate_return_finding();
  CREATE OR REPLACE TRIGGER invalidate_finding AFTER INSERT ON manual_panel.return_plan_event
    FOR EACH ROW EXECUTE FUNCTION manual_panel.invalidate_return_finding();
  CREATE OR REPLACE TRIGGER invalidate_finding AFTER INSERT ON manual_panel.return_plan_miss
    FOR EACH ROW EXECUTE FUNCTION manual_panel.invalidate_return_finding();

  -- Pending appointments only. Existing post-finding plans retain their own
  -- replacement rules and do not create another initial decision or charge.
  CREATE OR REPLACE VIEW manual_panel.return_review AS
    WITH appointments AS (
      SELECT s.booking_id,b."ownerId",b."renterId",coalesce(r.revision,0) AS revision,
        CASE WHEN (p.details->>'accepted')::boolean
             THEN (p.details->>'at')::timestamptz AT TIME ZONE 'UTC' ELSE s.due_at END AS due_at
      FROM manual_panel.attendance_schedule s
      JOIN public."Booking" b ON b.id=s.booking_id
      LEFT JOIN manual_panel.return_plan p USING (booking_id)
      LEFT JOIN manual_panel.return_finding_revision r USING (booking_id)
      WHERE s.stage='RETURN' AND s.open_dispute_id IS NULL
        AND NOT EXISTS (SELECT FROM manual_panel.attendance_decision d
                        WHERE d.booking_id=s.booking_id AND d.stage='RETURN')
    )
    SELECT a.booking_id,a.due_at,a.revision,o.finding AS owner_finding,r.finding AS renter_finding,
      CASE WHEN o.finding=r.finding THEN o.finding END AS agreed,
      a.due_at+interval '24 hours' AS review_at
    FROM appointments a
    LEFT JOIN manual_panel.return_finding_vote o ON (o.booking_id,o.revision,o.actor_id,o.due_at)
      =(a.booking_id,a.revision,a."ownerId",a.due_at)
    LEFT JOIN manual_panel.return_finding_vote r ON (r.booking_id,r.revision,r.actor_id,r.due_at)
      =(a.booking_id,a.revision,a."renterId",a.due_at);
  REVOKE ALL ON manual_panel.return_review FROM PUBLIC;
  GRANT SELECT ON manual_panel.return_review TO lendya_staging_app;

  -- The investigation queue opens immediately. The existing schedule's
  -- reviewable flag still controls private statements and chat at 30 minutes.
  CREATE OR REPLACE VIEW manual_panel.attendance_queue AS
    SELECT coalesce(s.booking_id,d.booking_id) AS booking_id,stage,
      coalesce(r.due_at,s.due_at)::timestamp(3) AS due_at,s.open_dispute_id,
      d.action,d.note,d.recorded_at,
      (stage='RETURN' AND coalesce(r.due_at,s.due_at)<=statement_timestamp() AT TIME ZONE 'UTC') IS TRUE AS outstanding
    FROM (manual_panel.attendance_schedule s FULL JOIN manual_panel.attendance_decision d USING (booking_id,stage))
    LEFT JOIN manual_panel.return_review r ON r.booking_id=s.booking_id AND s.stage='RETURN'
    WHERE stage='PICKUP' AND s.reviewable OR stage='RETURN' AND coalesce(r.due_at,s.due_at)<=statement_timestamp() AT TIME ZONE 'UTC'
      OR d.action IS NOT NULL;

  CREATE OR REPLACE FUNCTION manual_panel.confirm_return_finding(
    p_token text,p_actor int,p_booking int,p_finding text,p_revision int
  ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $confirm$
  DECLARE
    current_review manual_panel.return_review%ROWTYPE;
    prior text;
    expires timestamp;
  BEGIN
    IF p_finding IS NULL OR p_finding NOT IN ('OWNER','RENTER','DISMISS')
      OR p_revision IS NULL OR p_revision<0 THEN RETURN 'invalid'; END IF;
    PERFORM FROM public."Booking" WHERE id=p_booking AND p_actor IN ("ownerId","renterId") FOR UPDATE;
    IF NOT FOUND THEN RETURN 'denied'; END IF;
    SELECT s."expiresAt" INTO expires FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
      WHERE u.id=p_actor AND u.role='USER' AND u."accountStatus"='ACTIVE'
        AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR SHARE OF s,u;
    IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;
    SELECT * INTO current_review FROM manual_panel.return_review WHERE booking_id=p_booking;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    IF p_revision<>current_review.revision THEN RETURN 'conflict'; END IF;
    IF statement_timestamp() AT TIME ZONE 'UTC'<current_review.due_at
       OR statement_timestamp() AT TIME ZONE 'UTC'>=current_review.review_at THEN RETURN 'unavailable'; END IF;
    SELECT finding INTO prior FROM manual_panel.return_finding_vote
      WHERE booking_id=p_booking AND revision=p_revision AND actor_id=p_actor;
    IF prior=p_finding THEN RETURN 'replayed'; END IF;
    IF prior IS NOT NULL THEN
      p_revision:=p_revision+1;
      INSERT INTO manual_panel.return_finding_revision VALUES(p_booking,p_revision)
        ON CONFLICT(booking_id) DO UPDATE SET revision=excluded.revision;
    END IF;
    INSERT INTO manual_panel.return_finding_vote(booking_id,revision,actor_id,finding,due_at)
      VALUES(p_booking,p_revision,p_actor,p_finding,current_review.due_at);
    RETURN 'created';
  END $confirm$;
  REVOKE ALL ON FUNCTION manual_panel.confirm_return_finding(text,int,int,text,int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.confirm_return_finding(text,int,int,text,int) TO lendya_staging_app;

  -- Keep the original audit, reversal, actor, note-snapshot and replay checks in
  -- one writer. Only this owner can call it directly after the upgrade.
  DO $upgrade$
  BEGIN
    IF to_regprocedure('manual_panel.record_attendance_v1(text,int,int,text,text,text,text)') IS NULL THEN
      ALTER FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text)
        RENAME TO record_attendance_v1;
    END IF;
  END $upgrade$;
  REVOKE ALL ON FUNCTION manual_panel.record_attendance_v1(text,int,int,text,text,text,text)
    FROM PUBLIC,lendya_staging_app;

  CREATE OR REPLACE VIEW manual_panel.attendance_stage AS
    SELECT s.booking_id,s.stage,coalesce(r.due_at,s.due_at)::timestamp(3) AS due_at,
      CASE WHEN s.stage='RETURN' THEN
        r.due_at+interval '30 minutes'<=statement_timestamp() AT TIME ZONE 'UTC'
        OR (r.agreed IS NOT NULL AND r.due_at<=statement_timestamp() AT TIME ZONE 'UTC')
      ELSE s.reviewable END AS reviewable
    FROM manual_panel.attendance_schedule s
    LEFT JOIN manual_panel.return_review r ON r.booking_id=s.booking_id AND s.stage='RETURN'
    WHERE s.open_dispute_id IS NULL AND NOT EXISTS (
      SELECT FROM manual_panel.attendance_action a
      WHERE a.booking_id=s.booking_id AND a.stage=s.stage AND a.action<>'NOTE'
    );

  -- Reinstalling an older web service must never bypass the rule. This guard
  -- survives CREATE OR REPLACE of its public procedure and fails closed.
  CREATE OR REPLACE FUNCTION manual_panel.enforce_return_review()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
  DECLARE
    r manual_panel.return_review%ROWTYPE;
    instant timestamp:=statement_timestamp() AT TIME ZONE 'UTC';
  BEGIN
    PERFORM FROM public."Booking" WHERE id=NEW.booking_id FOR UPDATE;
    SELECT * INTO r FROM manual_panel.return_review WHERE booking_id=NEW.booking_id;
    IF NOT FOUND OR instant<r.due_at OR
      (CASE WHEN NEW.action='NOTE' THEN instant<r.due_at+interval '30 minutes'
        ELSE instant<r.review_at AND r.agreed IS DISTINCT FROM NEW.action END)
    THEN RAISE EXCEPTION 'Return appointment not ready' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END $guard$;
  REVOKE ALL ON FUNCTION manual_panel.enforce_return_review() FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE TRIGGER enforce_return_review BEFORE INSERT ON manual_panel.attendance_action
    FOR EACH ROW WHEN (NEW.stage='RETURN' AND NEW.action<>'REVERSE')
    EXECUTE FUNCTION manual_panel.enforce_return_review();

  CREATE OR REPLACE FUNCTION manual_panel.review_return(
    p_token text,p_actor int,p_booking int,p_action text,p_note text,p_review text,p_revision int
  ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $review$
  DECLARE
    r manual_panel.return_review%ROWTYPE;
    expires timestamp;
    instant timestamp:=statement_timestamp() AT TIME ZONE 'UTC';
  BEGIN
    IF p_action IS NULL OR p_action NOT IN ('OWNER','RENTER','DISMISS') THEN RETURN 'invalid'; END IF;
    PERFORM FROM public."Booking" WHERE id=p_booking AND p_actor NOT IN ("ownerId","renterId") FOR UPDATE;
    IF NOT FOUND THEN RETURN 'denied'; END IF;
    SELECT s."expiresAt" INTO expires FROM public."AuthSession" s JOIN public."User" u ON u.id=s."userId"
      WHERE u.id=p_actor AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
        AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR SHARE OF s,u;
    IF NOT FOUND OR expires<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;
    SELECT * INTO r FROM manual_panel.return_review WHERE booking_id=p_booking;
    IF FOUND THEN
      IF p_revision IS NOT NULL AND p_revision<>r.revision THEN RETURN 'conflict'; END IF;
      IF instant<r.due_at THEN RETURN 'unavailable'; END IF;
      IF instant<r.review_at AND (p_revision IS NULL OR r.agreed IS DISTINCT FROM p_action)
        THEN RETURN 'waiting'; END IF;
    END IF;
    -- A decision already present must still pass the existing replay checks.
    RETURN manual_panel.record_attendance_v1(p_token,p_actor,p_booking,'RETURN',p_action,p_note,p_review);
  END $review$;
  REVOKE ALL ON FUNCTION manual_panel.review_return(text,int,int,text,text,text,int)
    FROM PUBLIC,lendya_staging_app;

  CREATE OR REPLACE FUNCTION manual_panel.decide_return_finding(
    p_token text,p_actor int,p_booking int,p_action text,p_note text,p_review text,p_revision int
  ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $decision$
  BEGIN
    IF p_revision IS NULL OR p_revision<0 THEN RETURN 'invalid'; END IF;
    RETURN manual_panel.review_return(p_token,p_actor,p_booking,p_action,p_note,p_review,p_revision);
  END $decision$;
  REVOKE ALL ON FUNCTION manual_panel.decide_return_finding(text,int,int,text,text,text,int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.decide_return_finding(text,int,int,text,text,text,int)
    TO lendya_staging_app;

  CREATE OR REPLACE FUNCTION manual_panel.record_attendance(
    p_token text,p_actor int,p_booking int,p_stage text,p_action text,p_note text,p_review text DEFAULT NULL
  ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $legacy$
  BEGIN
    IF p_stage='RETURN' AND p_action IN ('OWNER','RENTER','DISMISS') THEN
      RETURN manual_panel.review_return(p_token,p_actor,p_booking,p_action,p_note,p_review,NULL);
    END IF;
    IF p_stage='RETURN' AND p_action='NOTE' THEN
      PERFORM FROM public."Booking" WHERE id=p_booking AND p_actor IN ("ownerId","renterId") FOR UPDATE;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      IF EXISTS (SELECT FROM manual_panel.return_review WHERE booking_id=p_booking
        AND due_at+interval '30 minutes'>statement_timestamp() AT TIME ZONE 'UTC')
        THEN RETURN 'unavailable'; END IF;
    END IF;
    RETURN manual_panel.record_attendance_v1(p_token,p_actor,p_booking,p_stage,p_action,p_note,p_review);
  END $legacy$;
  REVOKE ALL ON FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text) TO lendya_staging_app;
`;

// Disposable fixtures only. Close writers before reverting. Preserve statements,
// decisions and every vote, but invalidate all signatures for a future install.
export const rollbackReturnProposalSql = onlyFixture + `
  DROP TRIGGER enforce_return_review ON manual_panel.attendance_action;
  DROP FUNCTION manual_panel.enforce_return_review();
  DROP FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text);
  ALTER FUNCTION manual_panel.record_attendance_v1(text,int,int,text,text,text,text)
    RENAME TO record_attendance;
  GRANT EXECUTE ON FUNCTION manual_panel.record_attendance(text,int,int,text,text,text,text) TO lendya_staging_app;
  DROP FUNCTION manual_panel.decide_return_finding(text,int,int,text,text,text,int);
  DROP FUNCTION manual_panel.review_return(text,int,int,text,text,text,int);
  DROP FUNCTION manual_panel.confirm_return_finding(text,int,int,text,int);
  CREATE OR REPLACE VIEW manual_panel.attendance_stage AS
    SELECT booking_id,stage,due_at,reviewable FROM manual_panel.attendance_schedule s
    WHERE s.open_dispute_id IS NULL AND NOT EXISTS (
      SELECT FROM manual_panel.attendance_action a
      WHERE a.booking_id=s.booking_id AND a.stage=s.stage AND a.action<>'NOTE'
    );
  CREATE OR REPLACE VIEW manual_panel.attendance_queue AS
    SELECT booking_id,stage,s.due_at,s.open_dispute_id,d.action,d.note,d.recorded_at,
      (s.stage='RETURN' AND s.reviewable) IS TRUE AS outstanding
    FROM manual_panel.attendance_schedule s FULL JOIN manual_panel.attendance_decision d
      USING (booking_id,stage)
    WHERE s.reviewable OR d.action IS NOT NULL;
  DROP VIEW manual_panel.return_review;
  DROP TRIGGER invalidate_finding ON public."Booking";
  DROP TRIGGER invalidate_finding ON manual_panel.return_plan_event;
  DROP TRIGGER invalidate_finding ON manual_panel.return_plan_miss;
  DROP FUNCTION manual_panel.invalidate_return_finding();
  INSERT INTO manual_panel.return_finding_revision AS r
    SELECT booking_id,max(revision)+1 FROM manual_panel.return_finding_vote GROUP BY booking_id
    ON CONFLICT(booking_id) DO UPDATE SET revision=greatest(r.revision,excluded.revision);
`;
