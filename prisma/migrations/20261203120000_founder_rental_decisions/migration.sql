BEGIN;

-- SQL-managed, private action contract. No role or appointment is seeded.
CREATE SCHEMA founder_decision;
REVOKE ALL ON SCHEMA founder_decision FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SET LOCAL search_path = pg_catalog, founder_decision;

CREATE TABLE founder_decision.seat (
  slot smallint PRIMARY KEY CHECK (slot IN (1,2)),
  person uuid NOT NULL UNIQUE REFERENCES public."StaffPerson"(id),
  association uuid NOT NULL UNIQUE REFERENCES public."StaffAccountAssociation"(id),
  account integer NOT NULL UNIQUE REFERENCES public."User"(id),
  mandate text NOT NULL CHECK (length(trim(mandate)) BETWEEN 1 AND 500),
  operator_name name NOT NULL DEFAULT session_user,
  appointed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.revocation (
  slot smallint PRIMARY KEY REFERENCES founder_decision.seat,
  mandate text NOT NULL CHECK (length(trim(mandate)) BETWEEN 1 AND 500),
  operator_name name NOT NULL DEFAULT session_user,
  revoked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.evidence (
  dispute integer PRIMARY KEY REFERENCES public."Dispute" ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  source_table name NOT NULL DEFAULT 'Dispute'
);
CREATE TABLE founder_decision.authority_change (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account integer NOT NULL,
  session_id integer,
  cause text NOT NULL,
  database_actor name NOT NULL DEFAULT session_user,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON founder_decision.authority_change (account, session_id, id DESC);

CREATE TABLE founder_decision.decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract text NOT NULL DEFAULT 'rental-dispute-v1' CHECK (contract='rental-dispute-v1'),
  dispute integer NOT NULL REFERENCES public."Dispute",
  booking integer NOT NULL REFERENCES public."Booking",
  revision integer NOT NULL CHECK (revision>0),
  evidence_revision bigint NOT NULL,
  roster jsonb NOT NULL,
  proposer smallint NOT NULL REFERENCES founder_decision.seat,
  finding text NOT NULL CHECK (finding IN ('INSUFFICIENT_EVIDENCE','NO_ACTIONABLE_ISSUE','ISSUE_CONFIRMED')),
  outcome text NOT NULL CHECK (outcome IN ('CONTINUE_RETURN','RESUME_INSPECTION','CLOSE_RETURNED')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  notes text CHECK (length(notes)<=2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(dispute,revision)
);
CREATE TABLE founder_decision.invalidation (
  decision uuid PRIMARY KEY REFERENCES founder_decision.decision,
  evidence_revision bigint NOT NULL,
  source_table name NOT NULL,
  database_actor name NOT NULL DEFAULT session_user,
  invalidated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.vote (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision uuid NOT NULL REFERENCES founder_decision.decision,
  slot smallint NOT NULL REFERENCES founder_decision.seat,
  choice text NOT NULL CHECK (choice IN ('APPROVE','REJECT')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  session_id integer NOT NULL,
  session_epoch bigint NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(decision,slot,choice)
);
CREATE TABLE founder_decision.execution (
  decision uuid PRIMARY KEY REFERENCES founder_decision.decision,
  dispute integer NOT NULL UNIQUE REFERENCES public."Dispute",
  executor smallint NOT NULL REFERENCES founder_decision.seat,
  first_vote uuid NOT NULL REFERENCES founder_decision.vote,
  second_vote uuid NOT NULL REFERENCES founder_decision.vote,
  booking_status public."BookingStatus" NOT NULL,
  audit integer NOT NULL UNIQUE REFERENCES public."AdminAuditLog",
  executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(first_vote<>second_vote)
);

CREATE FUNCTION founder_decision.immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable founder authorization history' USING ERRCODE='23514';
END $$;
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['seat','revocation','authority_change','decision','invalidation','vote','execution'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON founder_decision.%I FOR EACH ROW EXECUTE FUNCTION founder_decision.immutable()',tbl);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON founder_decision.%I FOR EACH STATEMENT EXECUTE FUNCTION founder_decision.immutable()',tbl);
  END LOOP;
END $$;

CREATE FUNCTION founder_decision.appoint(people uuid[], associations uuid[], mandate_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE i integer;
BEGIN
  IF cardinality(people) IS DISTINCT FROM 2 OR cardinality(associations) IS DISTINCT FROM 2 OR people[1]=people[2] THEN
    RAISE EXCEPTION 'Two distinct designated humans required';
  END IF;
  LOCK TABLE seat IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS(SELECT FROM seat) THEN RAISE EXCEPTION 'Appointments already recorded'; END IF;
  FOR i IN 1..2 LOOP
    INSERT INTO seat(slot,person,association,account,mandate)
      SELECT i,p.id,a.id,u.id,mandate_ref FROM public."StaffAccountAssociation" a
      JOIN public."User" u ON u.id=a."userId"
      JOIN public."StaffPerson" p ON p.id=a."personId"
      JOIN public."StaffAuthorizationVersion" v ON v."personId"=p.id
      WHERE a.id=associations[i] AND p.id=people[i] AND a.state='VERIFIED'
        AND p.verification='VERIFIED' AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
      FOR SHARE OF u,a,p,v;
    IF NOT FOUND THEN RAISE EXCEPTION 'Verified designated active administrator required'; END IF;
  END LOOP;
END $$;
CREATE FUNCTION founder_decision.revoke_appointment(target uuid, mandate_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE target_slot smallint;
BEGIN
  SELECT slot INTO STRICT target_slot FROM seat WHERE association=target FOR UPDATE;
  INSERT INTO revocation(slot,mandate) VALUES(target_slot,mandate_ref);
END $$;

-- Session deletion/recreation and changed-then-restored credentials or roles must
-- not resurrect votes. Only affected appointed accounts enter this private ledger.
CREATE FUNCTION founder_decision.record_authority_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='User' THEN
    INSERT INTO authority_change(account,cause) SELECT OLD.id,'ACCOUNT' FROM seat WHERE account=OLD.id;
  ELSE
    INSERT INTO authority_change(account,session_id,cause)
      SELECT account,OLD.id,'SESSION' FROM seat WHERE account=OLD."userId" OR account=NEW."userId";
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER founder_account_change AFTER UPDATE ON public."User" FOR EACH ROW
  WHEN ((OLD.role, OLD."accountStatus", OLD."passwordHash") IS DISTINCT FROM (NEW.role, NEW."accountStatus", NEW."passwordHash"))
  EXECUTE FUNCTION founder_decision.record_authority_change();
CREATE TRIGGER founder_session_change AFTER UPDATE OR DELETE ON public."AuthSession" FOR EACH ROW
  EXECUTE FUNCTION founder_decision.record_authority_change();

CREATE FUNCTION founder_decision.invalidate_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  INSERT INTO invalidation(decision,evidence_revision,source_table)
    SELECT d.id,NEW.revision,NEW.source_table FROM decision d
    WHERE d.dispute=NEW.dispute AND d.evidence_revision=OLD.revision
      AND NOT EXISTS(SELECT FROM execution x WHERE x.decision=d.id)
    ON CONFLICT(decision) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER founder_evidence_invalidated AFTER UPDATE OF revision ON founder_decision.evidence
  FOR EACH ROW EXECUTE FUNCTION founder_decision.invalidate_evidence();

INSERT INTO founder_decision.evidence(dispute) SELECT id FROM public."Dispute" WHERE status='OPEN';
CREATE FUNCTION founder_decision.case_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF NEW.status='OPEN' THEN
    INSERT INTO evidence(dispute) VALUES(NEW.id) ON CONFLICT(dispute) DO UPDATE SET revision=evidence.revision+1,source_table=TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER founder_case_insert AFTER INSERT ON public."Dispute" FOR EACH ROW EXECUTE FUNCTION founder_decision.case_change();
CREATE TRIGGER founder_case_change AFTER UPDATE ON public."Dispute" FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION founder_decision.case_change();

CREATE FUNCTION founder_decision.booking_fact_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE old_key integer; new_key integer;
BEGIN
  IF TG_TABLE_NAME='Booking' THEN
    old_key:=OLD.id; new_key:=NEW.id;
  ELSIF TG_ARGV[0]='case' THEN
    UPDATE evidence SET revision=revision+1,source_table=TG_TABLE_NAME WHERE dispute IN (OLD."disputeId",NEW."disputeId");
    RETURN NULL;
  ELSE
    old_key:=OLD."bookingId"; new_key:=NEW."bookingId";
  END IF;
  UPDATE evidence e SET revision=revision+1,source_table=TG_TABLE_NAME FROM public."Dispute" d
    WHERE e.dispute=d.id AND d.status='OPEN' AND d."bookingId" IN (old_key,new_key);
  RETURN NULL;
END $$;
CREATE TRIGGER founder_booking_fact AFTER UPDATE ON public."Booking" FOR EACH ROW
 WHEN ((to_jsonb(OLD)-'updatedAt') IS DISTINCT FROM (to_jsonb(NEW)-'updatedAt'))
 EXECUTE FUNCTION founder_decision.booking_fact_change();
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['Handoff','Return','MeetupSession','MeetupCheckIn','MeetupFallback','MeetupChallenge','MeetupEvent','BookingEvidencePhoto','DevRecoveryProposal'] LOOP
    EXECUTE format('CREATE TRIGGER founder_evidence_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION founder_decision.booking_fact_change(%L)',tbl,
      CASE WHEN tbl IN ('DevConditionClaim','DevConditionEvent','DevRecoveryProposal') THEN 'case' ELSE 'booking' END);
  END LOOP;
END $$;

-- Claim head revision also advances for notice views. Original claim content
-- is immutable. Only creation and substantive events change decision evidence.
CREATE TRIGGER founder_claim_created AFTER INSERT ON public."DevConditionClaim" FOR EACH ROW
  EXECUTE FUNCTION founder_decision.booking_fact_change('case');
CREATE TRIGGER founder_claim_statement AFTER INSERT ON public."DevConditionEvent" FOR EACH ROW
  WHEN (NEW.kind <> 'NOTICE_VIEWED') EXECUTE FUNCTION founder_decision.booking_fact_change('case');
CREATE TRIGGER founder_recovery_statement AFTER INSERT ON public."DevRecoveryEvent" FOR EACH ROW
  WHEN (NEW.kind NOT IN ('NOTICE_VIEWED','OPENED')) EXECUTE FUNCTION founder_decision.booking_fact_change('case');

-- All operation parameters originate at the trusted service. The actor is always
-- derived from the presented bearer credential, never a supplied founder/slot.
CREATE FUNCTION founder_decision.current_roster() RETURNS jsonb LANGUAGE sql STABLE
 SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT CASE WHEN count(*)=2 THEN jsonb_agg(jsonb_build_object(
    'slot',s.slot,'person',s.person,'association',s.association,'account',s.account,
    'version',v.version,'accountEpoch',coalesce((SELECT max(c.id) FROM authority_change c
      WHERE c.account=s.account AND c.session_id IS NULL),0)) ORDER BY s.slot) END
  FROM seat s JOIN public."StaffPerson" p ON p.id=s.person AND p.verification='VERIFIED'
  JOIN public."StaffAccountAssociation" a ON a.id=s.association AND a."personId"=p.id
    AND a.state='VERIFIED' AND a."userId"=s.account
  JOIN public."StaffAuthorizationVersion" v ON v."personId"=p.id
  JOIN public."User" u ON u.id=s.account AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
  WHERE NOT EXISTS(SELECT FROM revocation r WHERE r.slot=s.slot)
$$;
CREATE FUNCTION founder_decision.actor_session(credential text)
RETURNS TABLE(slot smallint,account integer,session_id integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT s.slot,s.account,a.id FROM seat s JOIN public."AuthSession" a ON a."userId"=s.account
  WHERE a."tokenHash"=encode(sha256(convert_to(credential,'UTF8')),'hex')
    AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
$$;
CREATE FUNCTION founder_decision.review_is_current(v founder_decision.vote)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT EXISTS(SELECT FROM seat s JOIN public."AuthSession" a ON a."userId"=s.account
    WHERE s.slot=v.slot AND a.id=v.session_id AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
    AND v.session_epoch=coalesce((SELECT max(c.id) FROM authority_change c
      WHERE c.account=s.account AND c.session_id=a.id),0))
$$;

CREATE FUNCTION founder_decision.state(d founder_decision.decision)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
 SELECT CASE
  WHEN EXISTS(SELECT FROM execution x WHERE x.decision=d.id) THEN 'EXECUTED'
  WHEN EXISTS(SELECT FROM decision newer WHERE newer.dispute=d.dispute AND newer.revision>d.revision) THEN 'SUPERSEDED'
  WHEN EXISTS(SELECT FROM vote v WHERE v.decision=d.id AND v.choice='REJECT') THEN 'REJECTED'
  WHEN d.roster IS DISTINCT FROM current_roster() THEN 'AUTHORITY_CHANGED'
  WHEN NOT EXISTS(SELECT FROM evidence e JOIN public."Dispute" c ON c.id=e.dispute WHERE c.status='OPEN'
     AND c."bookingId"=d.booking AND e.dispute=d.dispute AND e.revision=d.evidence_revision) THEN 'EVIDENCE_CHANGED'
  WHEN EXISTS(SELECT FROM vote v WHERE v.decision=d.id AND NOT review_is_current(v)) THEN 'SESSION_CHANGED'
  WHEN (SELECT count(*) FROM vote v WHERE v.decision=d.id AND v.choice='APPROVE')=2 THEN 'READY'
  ELSE 'AWAITING_REVIEWS' END
$$;
CREATE FUNCTION founder_decision.inspect(credential text, case_id integer) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
 SELECT CASE WHEN current_roster() IS NOT NULL AND EXISTS(SELECT FROM actor_session(credential)) THEN
  jsonb_build_object('slot',(SELECT slot FROM actor_session(credential)), 'revisions',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',d.id,'revision',d.revision,'finding',d.finding,
      'outcome',d.outcome,'reason',d.reason,'notes',d.notes,'state',state(d),'proposer',d.proposer,
      'createdAt',d.created_at,'evidenceRevision',d.evidence_revision,'votes',coalesce((
        SELECT jsonb_agg(jsonb_build_object('slot',v.slot,'choice',v.choice,'reason',v.reason,
          'reviewedAt',v.reviewed_at) ORDER BY reviewed_at,id) FROM vote v WHERE v.decision=d.id
      ),'[]'::jsonb)) ORDER BY d.revision DESC) FROM decision d WHERE d.dispute=case_id),'[]'::jsonb)) END
$$;

-- Booking-first serialization is shared with rental return, case and inspection
-- writers. Identity writers do not acquire bookings. Lock associations before
-- people/versions as the inherited staff validation triggers do.
CREATE FUNCTION founder_decision.lock_context(credential text, case_id integer, decision_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE target integer;
BEGIN
  IF current_roster() IS NULL OR NOT EXISTS(SELECT FROM actor_session(credential)) THEN
    RAISE EXCEPTION 'Current founder authorization required' USING ERRCODE='F0403';
  END IF;
  SELECT "bookingId" INTO target FROM public."Dispute" WHERE id=case_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Dispute not found' USING ERRCODE='F0404'; END IF;
  PERFORM FROM public."Booking" WHERE id=target FOR UPDATE;
  PERFORM FROM public."User" u JOIN seat s ON s.account=u.id ORDER BY u.id FOR SHARE OF u;
  PERFORM FROM public."StaffAccountAssociation" a JOIN seat s ON s.association=a.id ORDER BY a.id FOR SHARE OF a;
  PERFORM FROM public."StaffPerson" p JOIN seat s ON s.person=p.id ORDER BY p.id FOR SHARE OF p;
  PERFORM FROM public."StaffAuthorizationVersion" v JOIN seat s ON s.person=v."personId" ORDER BY v."personId" FOR SHARE OF v;
  PERFORM FROM seat ORDER BY slot FOR SHARE;
  PERFORM FROM public."AuthSession" a WHERE a.id IN (
    SELECT session_id FROM actor_session(credential) UNION SELECT session_id FROM vote WHERE decision=decision_id)
    ORDER BY a.id FOR SHARE;
  PERFORM FROM public."Dispute" WHERE id=case_id AND "bookingId"=target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case changed' USING ERRCODE='F0409'; END IF;
  PERFORM FROM evidence WHERE dispute=case_id FOR UPDATE;
  IF current_roster() IS NULL OR NOT EXISTS(SELECT FROM actor_session(credential)) THEN
    RAISE EXCEPTION 'Current founder authorization required' USING ERRCODE='F0403';
  END IF;
END $$;

CREATE FUNCTION founder_decision.propose(credential text,case_id integer,previous uuid,
  finding_value text,outcome_value text,summary text,internal_notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE latest decision; new_id uuid;
BEGIN
  PERFORM lock_context(credential,case_id,NULL);
  SELECT * INTO latest FROM decision WHERE dispute=case_id ORDER BY revision DESC LIMIT 1;
  IF latest.id IS DISTINCT FROM previous THEN RAISE EXCEPTION 'Refresh the latest revision' USING ERRCODE='F0409'; END IF;
  INSERT INTO decision(dispute,booking,revision,evidence_revision,roster,proposer,finding,outcome,reason,notes)
    SELECT c.id,b.id,coalesce(latest.revision,0)+1,e.revision,current_roster(),a.slot,
      finding_value,outcome_value,trim(summary),nullif(trim(internal_notes),'')
    FROM public."Dispute" c JOIN public."Booking" b ON b.id=c."bookingId"
    JOIN evidence e ON e.dispute=c.id CROSS JOIN actor_session(credential) a
    WHERE c.id=case_id AND c.status='OPEN' AND b.status='DISPUTED' RETURNING id INTO new_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case is no longer eligible' USING ERRCODE='F0409'; END IF;
  RETURN new_id;
END $$;

-- Obtain the password snapshot only through the trusted review connection.
CREATE FUNCTION founder_decision.review_credential(credential text)
RETURNS TABLE(password_hash text,account_epoch bigint) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT u."passwordHash",coalesce((SELECT max(c.id) FROM authority_change c
    WHERE c.account=u.id AND c.session_id IS NULL),0)
  FROM actor_session(credential) a JOIN public."User" u ON u.id=a.account
  WHERE current_roster() IS NOT NULL
$$;
CREATE FUNCTION founder_decision.review(credential text,case_id integer,decision_id uuid,
  selection text,explanation text,verified_hash text,verified_epoch bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE d decision; actor record;
BEGIN
  PERFORM lock_context(credential,case_id,decision_id);
  SELECT * INTO STRICT actor FROM actor_session(credential);
  IF NOT EXISTS(SELECT FROM review_credential(credential) WHERE password_hash=verified_hash AND account_epoch=verified_epoch) THEN
    RAISE EXCEPTION 'Credential changed. Confirm again.' USING ERRCODE='F0403';
  END IF;
  SELECT * INTO d FROM decision WHERE id=decision_id AND dispute=case_id;
  IF NOT FOUND OR state(d) NOT IN ('AWAITING_REVIEWS','READY') THEN
    RAISE EXCEPTION 'Revision cannot receive reviews. Refresh the case.' USING ERRCODE='F0409';
  END IF;
  INSERT INTO vote(decision,slot,choice,reason,session_id,session_epoch)
    VALUES(d.id,actor.slot,selection,trim(explanation),actor.session_id,
      coalesce((SELECT max(c.id) FROM authority_change c WHERE c.account=actor.account AND c.session_id=actor.session_id),0))
    ON CONFLICT(decision,slot,choice) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'This review was already recorded' USING ERRCODE='F0409'; END IF;
END $$;

-- Preserve the R06 outcome predicates, including the conservative temporal
-- restriction on resuming inspection for a return submitted during this case.
CREATE FUNCTION founder_decision.apply_decision(credential text,case_id integer,decision_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,public,pg_temp AS $$
DECLARE d decision; c public."Dispute"; b public."Booking"; h public."Handoff"; r public."Return";
  actor record; x execution; first_id uuid; second_id uuid; next_status public."BookingStatus"; audit_id integer;
BEGIN
  PERFORM lock_context(credential,case_id,decision_id);
  SELECT * INTO STRICT actor FROM actor_session(credential);
  SELECT * INTO d FROM decision WHERE id=decision_id AND dispute=case_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown case revision' USING ERRCODE='F0409'; END IF;
  SELECT * INTO x FROM execution WHERE decision=d.id;
  IF NOT FOUND THEN
    IF state(d)<>'READY' THEN RAISE EXCEPTION 'Two current affirmative reviews of this revision are required' USING ERRCODE='F0409'; END IF;
    SELECT * INTO STRICT c FROM public."Dispute" WHERE id=d.dispute;
    SELECT * INTO STRICT b FROM public."Booking" WHERE id=d.booking;
    SELECT * INTO h FROM public."Handoff" WHERE "bookingId"=b.id;
    SELECT * INTO r FROM public."Return" WHERE "bookingId"=b.id;
    IF c.status<>'OPEN' OR b.status<>'DISPUTED' OR h.id IS NULL OR h."performedBy"<>b."ownerId"
       OR h."confirmedBy" IS DISTINCT FROM b."renterId" OR NOT h."ownerConditionConfirmed"
       OR NOT h."conditionConfirmed" OR h."confirmedAt" IS NULL THEN
      RAISE EXCEPTION 'Open disputed booking and valid bilateral handoff required' USING ERRCODE='F0409';
    END IF;
    IF d.outcome='CONTINUE_RETURN' THEN
      IF r.id IS NOT NULL THEN RAISE EXCEPTION 'A return already exists' USING ERRCODE='F0409'; END IF;
      next_status:='IN_USE';
    ELSE
      IF r.id IS NULL OR r."initiatedBy"<>b."renterId" OR NOT r."returnConfirmed" THEN
        RAISE EXCEPTION 'Recorded borrower return required' USING ERRCODE='F0409';
      END IF;
      IF d.outcome='RESUME_INSPECTION' THEN
        IF r."inspectedAt" IS NOT NULL OR r."confirmedBy" IS NOT NULL OR r."createdAt">c."createdAt" THEN
          RAISE EXCEPTION 'Return does not meet the existing inspection resumption requirements' USING ERRCODE='F0409';
        END IF;
        SELECT CASE WHEN "receivedAt" IS NULL THEN 'RETURN_PENDING' ELSE 'INSPECTION' END INTO STRICT next_status
          FROM public."RentalCustody" WHERE "bookingId"=b.id;
      ELSE
        IF r."inspectedBy" IS DISTINCT FROM b."ownerId" OR r."inspectedAt" IS NULL
           OR r."inspectionAccepted" IS NULL OR r."inspectionChecklist" IS NULL OR r."inspectionChecklist"='null'::jsonb THEN
          RAISE EXCEPTION 'Owner inspection evidence required' USING ERRCODE='F0409';
        END IF;
        next_status:='ADMIN_CLOSED';
      END IF;
    END IF;
    SELECT id INTO STRICT first_id FROM vote WHERE decision=d.id AND slot=1 AND choice='APPROVE';
    SELECT id INTO STRICT second_id FROM vote WHERE decision=d.id AND slot=2 AND choice='APPROVE';
    UPDATE public."Dispute" SET status='RESOLVED',"resolvedAt"=clock_timestamp() AT TIME ZONE 'UTC',
      "resolvedBy"=actor.account,finding=d.finding,"bookingOutcome"=d.outcome,"decisionSummary"=d.reason,"adminNotes"=d.notes WHERE id=c.id;
    UPDATE public."Booking" SET status=next_status,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=b.id;
    INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState")
      VALUES(actor.account,'DISPUTE_RESOLVED','DISPUTE',c.id,d.reason,
        jsonb_build_object('status','OPEN','bookingId',b.id,'bookingStatus','DISPUTED'),
        jsonb_build_object('status','RESOLVED','bookingId',b.id,'bookingStatus',next_status,'finding',d.finding,
          'outcome',d.outcome,'decisionRevision',d.id,'firstVote',first_id,'secondVote',second_id)) RETURNING id INTO audit_id;
    INSERT INTO execution(decision,dispute,executor,first_vote,second_vote,booking_status,audit)
      VALUES(d.id,c.id,actor.slot,first_id,second_id,next_status,audit_id) RETURNING * INTO x;
  END IF;
  RETURN jsonb_build_object('id',d.dispute,'status','RESOLVED','bookingStatus',x.booking_status,'auditLogId',x.audit);
END $$;

-- A legacy application can retain UPDATE permission and still cannot commit
-- its original finalization. The writer above and the fence share no bypass flag.
CREATE FUNCTION founder_decision.check_resolution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF NOT EXISTS(
    SELECT FROM execution x JOIN decision d ON d.id=x.decision AND d.dispute=x.dispute
    JOIN public."Dispute" c ON c.id=x.dispute AND c."bookingId"=d.booking
    JOIN public."Booking" b ON b.id=d.booking AND b.status=x.booking_status
    JOIN seat s ON s.slot=x.executor AND s.account=c."resolvedBy"
    JOIN evidence e ON e.dispute=c.id AND e.revision=d.evidence_revision
    JOIN vote v1 ON v1.id=x.first_vote AND v1.slot=1 AND v1.decision=d.id AND v1.choice='APPROVE'
    JOIN vote v2 ON v2.id=x.second_vote AND v2.slot=2 AND v2.decision=d.id AND v2.choice='APPROVE'
    JOIN public."AdminAuditLog" a ON a.id=x.audit AND a."targetType"='DISPUTE' AND a."targetId"=c.id
      AND a.action='DISPUTE_RESOLVED' AND a."adminId"=s.account AND a.reason=d.reason
    WHERE c.id=NEW.id AND c.status='RESOLVED' AND c.finding=d.finding AND c."decisionSummary"=d.reason
      AND c."bookingOutcome"=d.outcome AND c."adminNotes" IS NOT DISTINCT FROM d.notes AND c."resolvedAt" IS NOT NULL
      AND d.roster=current_roster() AND review_is_current(v1) AND review_is_current(v2)
      AND NOT EXISTS(SELECT FROM vote WHERE decision=d.id AND choice='REJECT')
      AND a."newState" @> jsonb_build_object('decisionRevision',d.id,'firstVote',v1.id,'secondVote',v2.id,'bookingStatus',b.status)
  ) THEN RAISE EXCEPTION 'Protected rental execution required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_resolution_fence AFTER UPDATE ON public."Dispute"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status='OPEN' AND NEW.status='RESOLVED')
  EXECUTE FUNCTION founder_decision.check_resolution();
CREATE FUNCTION founder_decision.preserve_case() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.id<>OLD.id OR NEW."bookingId"<>OLD."bookingId" OR
     (OLD.status='RESOLVED' AND
       (OLD.status,OLD."resolvedAt",OLD."resolvedBy",OLD.finding,OLD."bookingOutcome",OLD."decisionSummary",OLD."adminNotes")
       IS DISTINCT FROM (NEW.status,NEW."resolvedAt",NEW."resolvedBy",NEW.finding,NEW."bookingOutcome",NEW."decisionSummary",NEW."adminNotes")) THEN
    RAISE EXCEPTION 'Case identity and historical resolution must be preserved' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_rental_decision BEFORE UPDATE OR DELETE ON public."Dispute" FOR EACH ROW EXECUTE FUNCTION founder_decision.preserve_case();
-- Ordinary non-owner principals with existing table grants can insert open cases
-- only. Owner-only historical import remains inside the migration trust boundary.
ALTER TABLE public."Dispute" ENABLE ROW LEVEL SECURITY;
CREATE POLICY rental_case_read ON public."Dispute" FOR SELECT USING (true);
CREATE POLICY rental_case_open ON public."Dispute" FOR INSERT WITH CHECK
  (status='OPEN' AND "resolvedAt" IS NULL AND "resolvedBy" IS NULL AND finding IS NULL
   AND "bookingOutcome" IS NULL AND "decisionSummary" IS NULL AND "adminNotes" IS NULL);
CREATE POLICY rental_case_update ON public."Dispute" FOR UPDATE USING(true) WITH CHECK(true);

-- The legacy runtime can update ordinary customer credentials. A database login
-- with that privilege alone must not take over an appointed founder's password.
CREATE FUNCTION founder_decision.guard_credential() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT FROM seat WHERE account=OLD.id) AND NOT pg_has_role(session_user,current_user,'USAGE') THEN
    RAISE EXCEPTION 'Trusted credential maintenance required' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_founder_credential BEFORE UPDATE OF "passwordHash" ON public."User"
  FOR EACH ROW WHEN (OLD."passwordHash" IS DISTINCT FROM NEW."passwordHash")
  EXECUTE FUNCTION founder_decision.guard_credential();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA founder_decision FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA founder_decision FROM PUBLIC;
COMMIT;
