BEGIN;
SET LOCAL search_path=pg_catalog,founder_decision,pg_temp;

CREATE TABLE founder_decision.successor (
  generation bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slot smallint NOT NULL REFERENCES seat,
  person uuid NOT NULL UNIQUE REFERENCES public."StaffPerson",
  association uuid NOT NULL UNIQUE REFERENCES public."StaffAccountAssociation",
  account integer NOT NULL UNIQUE REFERENCES public."User",
  mandate text NOT NULL CHECK(length(trim(mandate)) BETWEEN 1 AND 500),
  operator_name name NOT NULL DEFAULT session_user,
  appointed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.departure (
  association uuid PRIMARY KEY REFERENCES public."StaffAccountAssociation",
  person uuid NOT NULL UNIQUE REFERENCES public."StaffPerson",
  slot smallint NOT NULL REFERENCES seat,
  generation bigint NOT NULL,
  reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  mandate text CHECK(length(trim(mandate)) BETWEEN 1 AND 500),
  accounts integer[] NOT NULL,
  revoked_paths jsonb NOT NULL,
  external_status text NOT NULL DEFAULT 'UNVERIFIED' CHECK(external_status='UNVERIFIED'),
  operator_name name NOT NULL DEFAULT session_user,
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.departure_replay (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  association uuid NOT NULL REFERENCES departure,
  operator_name name NOT NULL DEFAULT session_user,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE VIEW founder_decision.latest_seat AS
  SELECT DISTINCT ON (slot) slot, generation, person, association, account FROM (
    SELECT slot,0::bigint AS generation,person,association,account FROM seat
    UNION ALL SELECT slot,generation,person,association,account FROM successor
  ) assignments ORDER BY slot,generation DESC;

CREATE FUNCTION founder_decision.depart(target uuid, explanation text, mandate_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE assignment latest_seat; aliases integer[]; links uuid[]; existing departure;
BEGIN
  -- Readers acquire this before account/session locks. Operators never lock bookings.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Founder operations require READ COMMITTED';
  END IF;
  LOCK TABLE seat IN EXCLUSIVE MODE;
  SELECT * INTO existing FROM departure WHERE association=target;
  IF FOUND THEN
    IF (existing.reason,existing.mandate) IS DISTINCT FROM (explanation,mandate_ref) THEN
      RAISE EXCEPTION 'Departure already recorded with different provenance';
    END IF;
    INSERT INTO departure_replay(association) VALUES(target);
    RETURN;
  END IF;
  SELECT * INTO STRICT assignment FROM latest_seat WHERE association=target;
  LOCK TABLE public."StaffAccountAssociation", public."ChatReviewer" IN SHARE ROW EXCLUSIVE MODE;
  SELECT array_agg("userId" ORDER BY "userId"),array_agg(id ORDER BY id) INTO aliases,links
    FROM public."StaffAccountAssociation" WHERE "personId"=assignment.person AND ("verifiedAt" IS NOT NULL OR id=target);
  PERFORM FROM public."User" WHERE id=ANY(aliases) ORDER BY id FOR UPDATE;
  PERFORM FROM public."StaffPerson" WHERE id=assignment.person FOR UPDATE;
  INSERT INTO departure(association,person,slot,generation,reason,mandate,accounts,revoked_paths)
    VALUES(target,assignment.person,assignment.slot,assignment.generation,explanation,mandate_ref,aliases,jsonb_build_object(
      'adminAccounts',(SELECT count(*) FROM public."User" WHERE id=ANY(aliases) AND role='ADMIN'),
      'chatReviewers',(SELECT count(*) FROM public."ChatReviewer" WHERE "userId"=ANY(aliases) AND enabled),
      'memberships',(SELECT count(*) FROM public."StaffMembership" WHERE "personId"=assignment.person AND state IN ('DRAFT','ACTIVE','SUSPENDED')),
      'grants',(SELECT count(*) FROM public."StaffCapabilityGrant" g JOIN public."StaffMembership" m ON m.id=g."membershipId"
        WHERE m."personId"=assignment.person AND g.state IN ('DRAFT','ACTIVE')),
      'sessionsAtInspection',(SELECT count(*) FROM public."AuthSession" WHERE "userId"=ANY(aliases)),
      'credentialKeysAtInspection',(SELECT count(*) FROM public."StaffMfaCredential" WHERE "associationId"=ANY(links) AND "revokedAt" IS NULL)
    ));
  IF assignment.generation=0 THEN
    INSERT INTO revocation(slot,mandate) VALUES(assignment.slot,coalesce(mandate_ref,explanation)) ON CONFLICT DO NOTHING;
  END IF;
  UPDATE public."User" SET role='USER' WHERE id=ANY(aliases) AND role='ADMIN';
  UPDATE public."ChatReviewer" SET enabled=false WHERE "userId"=ANY(aliases) AND enabled;
  UPDATE public."StaffSessionBinding" SET state='REVOKED',"revokedAt"=clock_timestamp()
    WHERE "associationId"=ANY(links) AND state='PENDING';
  UPDATE public."StaffStepUpRecord" SET state='REVOKED',"revokedAt"=clock_timestamp()
    WHERE "associationId"=ANY(links) AND state='PENDING';
  UPDATE public."StaffMfaChallenge" SET state='CANCELLED' WHERE "associationId"=ANY(links) AND state='PENDING';
  UPDATE public."StaffMfaCredential" SET "revokedAt"=clock_timestamp() WHERE "associationId"=ANY(links) AND "revokedAt" IS NULL;
  UPDATE public."StaffCapabilityGrant" SET state='REVOKED'
    WHERE "membershipId" IN (SELECT id FROM public."StaffMembership" WHERE "personId"=assignment.person)
    AND state IN ('DRAFT','ACTIVE');
  UPDATE public."StaffMembership" SET state='REVOKED' WHERE "personId"=assignment.person AND state IN ('DRAFT','ACTIVE','SUSPENDED');
  UPDATE public."StaffAccountAssociation" SET state='REVOKED' WHERE "personId"=assignment.person AND state<>'REVOKED';
  UPDATE public."StaffPerson" SET verification='REVOKED' WHERE id=assignment.person AND verification='VERIFIED';
  DELETE FROM public."AuthSession" WHERE "userId"=ANY(aliases);
END $$;

CREATE OR REPLACE FUNCTION founder_decision.revoke_appointment(target uuid, mandate_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF mandate_ref IS NULL OR length(trim(mandate_ref)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Appointment revocation mandate required';
  END IF;
  PERFORM depart(target,'Founder appointment revoked',mandate_ref);
END $$;

CREATE FUNCTION founder_decision.replace_founder(departed uuid,new_association uuid,mandate_ref text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE assigned smallint; result bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Founder operations require READ COMMITTED';
  END IF;
  LOCK TABLE seat IN EXCLUSIVE MODE;
  SELECT s.slot INTO STRICT assigned FROM latest_seat s JOIN departure d USING(association)
    WHERE s.association=departed;
  INSERT INTO successor(slot,person,association,account,mandate)
    SELECT assigned,p.id,a.id,u.id,mandate_ref FROM public."StaffAccountAssociation" a
    JOIN public."StaffPerson" p ON p.id=a."personId" JOIN public."User" u ON u.id=a."userId"
    JOIN public."StaffAuthorizationVersion" v ON v."personId"=p.id
    WHERE a.id=new_association AND a.state='VERIFIED' AND p.verification='VERIFIED'
      AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
      AND NOT EXISTS(SELECT FROM latest_seat s WHERE s.person=p.id OR s.account=u.id)
      AND NOT EXISTS(SELECT FROM departure d WHERE d.person=p.id OR u.id=ANY(d.accounts))
    FOR SHARE OF u,a,p,v RETURNING generation INTO STRICT result;
  RETURN result;
END $$;

CREATE FUNCTION founder_decision.guard_departure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    IF TG_TABLE_NAME='User' THEN
      IF NEW.role='ADMIN' THEN RAISE EXCEPTION 'Admin assignment requires READ COMMITTED'; END IF;
    ELSIF TG_TABLE_NAME='ChatReviewer' THEN
      IF NEW.enabled THEN RAISE EXCEPTION 'Reviewer assignment requires READ COMMITTED'; END IF;
    ELSE
      IF NEW.state='VERIFIED' THEN RAISE EXCEPTION 'Staff association requires READ COMMITTED'; END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME='User' THEN
    IF NEW.role='ADMIN' AND EXISTS(SELECT FROM departure WHERE NEW.id=ANY(accounts)) THEN
      RAISE EXCEPTION 'Departed account cannot hold Admin authority';
    END IF;
  ELSIF TG_TABLE_NAME='ChatReviewer' THEN
    IF NEW.enabled AND EXISTS(SELECT FROM departure WHERE NEW."userId"=ANY(accounts)) THEN
      RAISE EXCEPTION 'Departed account cannot moderate';
    END IF;
  ELSIF (TG_OP='INSERT' OR NEW.state<>'REVOKED') AND EXISTS(SELECT FROM departure WHERE person=NEW."personId") THEN
    RAISE EXCEPTION 'Departed person cannot receive account associations';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER departure_admin BEFORE INSERT OR UPDATE OF role ON public."User"
  FOR EACH ROW EXECUTE FUNCTION founder_decision.guard_departure();
CREATE TRIGGER departure_reviewer BEFORE INSERT OR UPDATE ON public."ChatReviewer"
  FOR EACH ROW EXECUTE FUNCTION founder_decision.guard_departure();
CREATE TRIGGER departure_association BEFORE INSERT OR UPDATE ON public."StaffAccountAssociation"
  FOR EACH ROW EXECUTE FUNCTION founder_decision.guard_departure();
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['successor','departure','departure_replay'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON founder_decision.%I FOR EACH ROW EXECUTE FUNCTION founder_decision.immutable()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON founder_decision.%I FOR EACH STATEMENT EXECUTE FUNCTION founder_decision.immutable()',t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION founder_decision.record_authority_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='User' THEN
    INSERT INTO authority_change(account,cause) SELECT OLD.id,'ACCOUNT' FROM latest_seat WHERE account=OLD.id;
  ELSE
    INSERT INTO authority_change(account,session_id,cause)
      SELECT account,OLD.id,'SESSION' FROM latest_seat WHERE account=OLD."userId" OR account=NEW."userId";
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION founder_decision.current_roster() RETURNS jsonb LANGUAGE sql STABLE
 SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT CASE WHEN count(*)=2 THEN jsonb_agg(jsonb_build_object(
    'slot',s.slot,'person',s.person,'association',s.association,'account',s.account,
    'version',v.version,'accountEpoch',coalesce((SELECT max(c.id) FROM authority_change c
      WHERE c.account=s.account AND c.session_id IS NULL),0)) || CASE WHEN s.generation=0 THEN '{}'::jsonb ELSE jsonb_build_object('generation',s.generation) END ORDER BY s.slot) END
  FROM latest_seat s JOIN public."StaffPerson" p ON p.id=s.person AND p.verification='VERIFIED'
  JOIN public."StaffAccountAssociation" a ON a.id=s.association AND a."personId"=p.id
    AND a.state='VERIFIED' AND a."userId"=s.account
  JOIN public."StaffAuthorizationVersion" v ON v."personId"=p.id
  JOIN public."User" u ON u.id=s.account AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
  WHERE NOT EXISTS(SELECT FROM revocation r WHERE r.slot=s.slot AND s.generation=0)
    AND NOT EXISTS(SELECT FROM departure d WHERE d.association=s.association)
$$;

CREATE OR REPLACE FUNCTION founder_decision.actor_session(credential text)
RETURNS TABLE(slot smallint,account integer,session_id integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT s.slot,s.account,a.id FROM latest_seat s JOIN public."AuthSession" a ON a."userId"=s.account
  WHERE a."tokenHash"=encode(sha256(convert_to(credential,'UTF8')),'hex')
    AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
$$;

CREATE OR REPLACE FUNCTION founder_decision.review_is_current(v founder_decision.vote)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT EXISTS(SELECT FROM latest_seat s JOIN public."AuthSession" a ON a."userId"=s.account
    WHERE s.slot=v.slot AND a.id=v.session_id AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
    AND v.session_epoch=coalesce((SELECT max(c.id) FROM authority_change c
      WHERE c.account=s.account AND c.session_id=a.id),0))
$$;

CREATE OR REPLACE FUNCTION founder_decision.lock_context(credential text, case_id integer, decision_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE target integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Founder operations require READ COMMITTED';
  END IF;
  LOCK TABLE seat IN ROW SHARE MODE;
  IF current_roster() IS NULL OR NOT EXISTS(SELECT FROM actor_session(credential)) THEN
    RAISE EXCEPTION 'Current founder authorization required' USING ERRCODE='F0403';
  END IF;
  SELECT "bookingId" INTO target FROM public."Dispute" WHERE id=case_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Dispute not found' USING ERRCODE='F0404'; END IF;
  PERFORM FROM public."Booking" WHERE id=target FOR UPDATE;
  PERFORM FROM public."User" u JOIN latest_seat s ON s.account=u.id ORDER BY u.id FOR SHARE OF u;
  PERFORM FROM public."StaffAccountAssociation" a JOIN latest_seat s ON s.association=a.id ORDER BY a.id FOR SHARE OF a;
  PERFORM FROM public."StaffPerson" p JOIN latest_seat s ON s.person=p.id ORDER BY p.id FOR SHARE OF p;
  PERFORM FROM public."StaffAuthorizationVersion" v JOIN latest_seat s ON s.person=v."personId" ORDER BY v."personId" FOR SHARE OF v;
  -- The roster lock above protects current seat assignments.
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

CREATE OR REPLACE FUNCTION founder_decision.check_resolution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF NOT EXISTS(
    SELECT FROM execution x JOIN decision d ON d.id=x.decision AND d.dispute=x.dispute
    JOIN public."Dispute" c ON c.id=x.dispute AND c."bookingId"=d.booking
    JOIN public."Booking" b ON b.id=d.booking AND b.status=x.booking_status
    JOIN latest_seat s ON s.slot=x.executor AND s.account=c."resolvedBy"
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

CREATE OR REPLACE FUNCTION founder_decision.guard_credential() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT FROM latest_seat WHERE account=OLD.id) AND NOT pg_has_role(session_user,current_user,'USAGE') THEN
    RAISE EXCEPTION 'Trusted credential maintenance required' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;

-- All resource and destination selectors below are closed synthetic fixtures.
CREATE TABLE founder_decision.sensitive_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  previous uuid UNIQUE REFERENCES sensitive_request,
  action text NOT NULL CHECK(action IN ('synthetic-access-v1','synthetic-disclosure-v1')),
  subject text NOT NULL CHECK(subject IN ('fixture-person-1','fixture-person-2')),
  resource text NOT NULL CHECK(resource IN ('fixture-document-v1','fixture-document-v2')),
  field_scope text NOT NULL CHECK(field_scope IN ('fixture-status','fixture-issuer')),
  purpose text NOT NULL CHECK(purpose IN ('fixture-inspection','fixture-correction')),
  justification text NOT NULL CHECK(justification IN ('fixture-reference-1','fixture-reference-2')),
  recipient text, destination text,
  CHECK ((action='synthetic-access-v1' AND recipient IS NULL AND destination IS NULL)
    OR (action='synthetic-disclosure-v1' AND recipient IS NOT NULL AND recipient IN ('fixture-recipient-1','fixture-recipient-2')
      AND destination IS NOT NULL AND destination IN ('fixture-inbox-1','fixture-inbox-2'))),
  requester integer NOT NULL REFERENCES public."User",
  roster jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE founder_decision.sensitive_review (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request uuid NOT NULL REFERENCES sensitive_request,
  slot smallint NOT NULL REFERENCES seat,
  session_id integer NOT NULL,
  session_epoch bigint NOT NULL,
  choice text NOT NULL CHECK(choice IN ('APPROVE','REJECT')),
  reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(request,slot,choice)
);
-- The only demonstration effect is this audit receipt. No document or outbound adapter exists.
CREATE TABLE founder_decision.synthetic_receipt (
  request uuid PRIMARY KEY REFERENCES sensitive_request,
  first_vote uuid NOT NULL REFERENCES sensitive_review,
  second_vote uuid NOT NULL REFERENCES sensitive_review,
  actor integer NOT NULL REFERENCES public."User",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(first_vote<>second_vote)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sensitive_request','sensitive_review','synthetic_receipt'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON founder_decision.%I FOR EACH ROW EXECUTE FUNCTION founder_decision.immutable()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON founder_decision.%I FOR EACH STATEMENT EXECUTE FUNCTION founder_decision.immutable()',t);
  END LOOP;
END $$;

CREATE FUNCTION founder_decision.lock_sensitive(credential text,target uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Founder operations require READ COMMITTED';
  END IF;
  LOCK TABLE seat IN ROW SHARE MODE;
  IF current_database() !~ '^hustlen_test_[a-z0-9_]+$' OR NOT EXISTS(
    SELECT FROM pg_database WHERE datname=current_database() AND shobj_description(oid,'pg_database') ~ '^hustlen-mrt-test:[a-f0-9]{24}$'
  ) THEN RAISE EXCEPTION 'Owned synthetic database required'; END IF;
  IF target IS NOT NULL THEN
    PERFORM FROM sensitive_request WHERE id=target FOR UPDATE;
    IF NOT FOUND OR EXISTS(SELECT FROM sensitive_request WHERE previous=target)
      OR EXISTS(SELECT FROM synthetic_receipt WHERE request=target) THEN
      RAISE EXCEPTION 'Request missing, superseded or executed';
    END IF;
  END IF;
  PERFORM FROM public."User" u JOIN latest_seat s ON s.account=u.id ORDER BY u.id FOR SHARE OF u;
  PERFORM FROM public."StaffAccountAssociation" a JOIN latest_seat s ON s.association=a.id ORDER BY a.id FOR SHARE OF a;
  PERFORM FROM public."StaffPerson" p JOIN latest_seat s ON s.person=p.id ORDER BY p.id FOR SHARE OF p;
  PERFORM FROM public."StaffAuthorizationVersion" v JOIN latest_seat s ON s.person=v."personId" ORDER BY v."personId" FOR SHARE OF v;
  PERFORM FROM public."AuthSession" WHERE id IN (SELECT session_id FROM actor_session(credential)
    UNION SELECT session_id FROM sensitive_review WHERE request=target) ORDER BY id FOR SHARE;
  IF current_roster() IS NULL OR NOT EXISTS(SELECT FROM actor_session(credential)) THEN
    RAISE EXCEPTION 'Current independent founder roster required';
  END IF;
END $$;

CREATE FUNCTION founder_decision.request_sensitive(credential text,prior uuid,operation text,subject_ref text,
  resource_ref text,scope_ref text,purpose_ref text,justification_ref text,recipient_ref text,destination_ref text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
DECLARE result uuid;
BEGIN
  PERFORM lock_sensitive(credential,prior);
  INSERT INTO sensitive_request(previous,action,subject,resource,field_scope,purpose,justification,recipient,destination,requester,roster)
    SELECT prior,operation,subject_ref,resource_ref,scope_ref,purpose_ref,justification_ref,recipient_ref,destination_ref,account,current_roster()
    FROM actor_session(credential) RETURNING id INTO STRICT result;
  RETURN result;
END $$;

CREATE FUNCTION founder_decision.check_sensitive(target uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT FROM sensitive_request WHERE id=target AND roster=current_roster()) OR EXISTS(
    SELECT FROM sensitive_review v WHERE v.request=target AND (v.choice='REJECT' OR NOT EXISTS(
      SELECT FROM latest_seat s JOIN public."AuthSession" a ON a."userId"=s.account
      WHERE s.slot=v.slot AND a.id=v.session_id AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
      AND v.session_epoch=coalesce((SELECT max(c.id) FROM authority_change c WHERE c.account=s.account AND c.session_id=a.id),0)
    ))) THEN RAISE EXCEPTION 'Fresh request and independent reviews required'; END IF;
END $$;

CREATE FUNCTION founder_decision.review_sensitive(credential text,target uuid,selection text,explanation text,verified_hash text,verified_epoch bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  PERFORM lock_sensitive(credential,target);
  PERFORM check_sensitive(target);
  IF NOT EXISTS(SELECT FROM review_credential(credential) WHERE password_hash=verified_hash AND account_epoch=verified_epoch) THEN
    RAISE EXCEPTION 'Fresh credential confirmation required';
  END IF;
  INSERT INTO sensitive_review(request,slot,session_id,session_epoch,choice,reason)
    SELECT target,a.slot,a.session_id,coalesce((SELECT max(c.id) FROM authority_change c WHERE c.account=a.account AND c.session_id=a.session_id),0),
      selection,explanation FROM actor_session(credential) a;
END $$;

CREATE FUNCTION founder_decision.demonstrate_sensitive(credential text,target uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
BEGIN
  PERFORM lock_sensitive(credential,target);
  PERFORM check_sensitive(target);
  INSERT INTO synthetic_receipt(request,first_vote,second_vote,actor)
    SELECT target,v1.id,v2.id,a.account FROM sensitive_review v1 JOIN sensitive_review v2 ON v1.request=v2.request
    CROSS JOIN actor_session(credential) a WHERE v1.request=target AND v1.slot=1 AND v2.slot=2 AND v1.choice='APPROVE' AND v2.choice='APPROVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Two explicit current votes required'; END IF;
END $$;
CREATE FUNCTION founder_decision.inspect_sensitive(credential text,target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,founder_decision,pg_temp AS $$
  SELECT to_jsonb(r) FROM sensitive_request r WHERE r.id=target AND current_roster() IS NOT NULL
    AND EXISTS(SELECT FROM actor_session(credential))
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA founder_decision FROM PUBLIC;
COMMIT;
