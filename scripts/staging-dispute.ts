import type { Client } from "pg";

// Only installStagingAccess calls this, in the project-marked owner transaction.
// The staging login gets a decision function, never UPDATE on Dispute, founder
// membership, or permission to write the decisions or change a user's score.
export async function installStagingDisputes(client: Client) {
  await client.query(`
    DO $guard$ BEGIN
      IF current_database() <> 'hustlen_test_railway_staging' OR session_user <> 'postgres'
        OR NOT EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'
          AND classid=82399 AND objid=1 AND objsubid=2 AND granted)
        OR EXISTS (SELECT FROM founder_decision.seat)
      THEN RAISE EXCEPTION 'Isolated unappointed staging workspace required'; END IF;
    END $guard$;

    CREATE TABLE IF NOT EXISTS manual_panel.dispute_decision (
      dispute_id int PRIMARY KEY REFERENCES public."Dispute"(id),
      booking_id int NOT NULL REFERENCES public."Booking"(id),
      revision bigint NOT NULL,
      actor_id int NOT NULL REFERENCES public."User"(id),
      action text NOT NULL CHECK(action IN ('DISMISS','CONFIRM')),
      subject text CHECK(subject IN ('OWNER','RENTER')),
      subject_id int REFERENCES public."User"(id),
      deduction int NOT NULL,
      reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500 AND reason ~ '[^[:space:]]'),
      outcome text NOT NULL,
      booking_status public."BookingStatus" NOT NULL,
      audit_id int UNIQUE NOT NULL REFERENCES public."AdminAuditLog"(id),
      decided_at timestamp NOT NULL,
      CHECK ((action='DISMISS' AND subject IS NULL AND subject_id IS NULL AND deduction=0)
          OR (action='CONFIRM' AND subject IS NOT NULL AND subject_id IS NOT NULL AND deduction BETWEEN 1 AND 100))
    );
    REVOKE ALL ON manual_panel.dispute_decision FROM PUBLIC, lendya_staging_app;

    CREATE OR REPLACE VIEW manual_panel.dispute_review AS
      SELECT e.dispute AS dispute_id,e.revision,d.action,d.subject,d.deduction
      FROM founder_decision.evidence e LEFT JOIN manual_panel.dispute_decision d ON d.dispute_id=e.dispute;
    REVOKE ALL ON manual_panel.dispute_review FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.dispute_review TO lendya_staging_app;

    -- Other logins still require both founders. For the one staging web login,
    -- require the matching immutable decision AND its audit entry at commit.
    CREATE OR REPLACE FUNCTION manual_panel.check_staging_resolution() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $check$
    BEGIN
      IF NOT EXISTS (
        SELECT FROM manual_panel.dispute_decision d
        JOIN public."Booking" b ON b.id=d.booking_id AND b.status=d.booking_status
        JOIN founder_decision.evidence e ON e.dispute=d.dispute_id AND e.revision=d.revision
        JOIN public."AdminAuditLog" a ON a.id=d.audit_id AND a.action='DISPUTE_RESOLVED'
          AND a."targetType"='DISPUTE' AND a."targetId"=d.dispute_id AND a."adminId"=d.actor_id
          AND a.reason=d.reason AND a."newState" @> jsonb_build_object(
            'decision',d.action,'deduction',d.deduction,'memberId',d.subject_id,'bookingStatus',d.booking_status)
        WHERE d.dispute_id=NEW.id AND d.booking_id=NEW."bookingId" AND d.actor_id=NEW."resolvedBy"
          AND d.decided_at=NEW."resolvedAt" AND d.outcome=NEW."bookingOutcome" AND d.reason=NEW."decisionSummary"
          AND NEW.finding=CASE WHEN d.action='CONFIRM' OR EXISTS(
            SELECT FROM manual_panel.damage_result WHERE booking_id=d.booking_id AND cost>0)
            THEN 'ISSUE_CONFIRMED' ELSE 'NO_ACTIONABLE_ISSUE' END
          AND d.subject_id IS NOT DISTINCT FROM CASE d.subject WHEN 'OWNER' THEN b."ownerId" WHEN 'RENTER' THEN b."renterId" END
      ) THEN RAISE EXCEPTION 'Recorded staging decision required' USING ERRCODE='23514'; END IF;
      RETURN NULL;
    END $check$;
    REVOKE ALL ON FUNCTION manual_panel.check_staging_resolution() FROM PUBLIC, lendya_staging_app;
    DROP TRIGGER IF EXISTS rental_resolution_fence ON public."Dispute";
    DROP TRIGGER IF EXISTS staging_resolution_fence ON public."Dispute";
    CREATE CONSTRAINT TRIGGER rental_resolution_fence AFTER UPDATE ON public."Dispute"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (OLD.status='OPEN' AND NEW.status='RESOLVED' AND session_user <> 'lendya_staging_app')
      EXECUTE FUNCTION founder_decision.check_resolution();
    CREATE CONSTRAINT TRIGGER staging_resolution_fence AFTER UPDATE ON public."Dispute"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (OLD.status='OPEN' AND NEW.status='RESOLVED' AND session_user = 'lendya_staging_app')
      EXECUTE FUNCTION manual_panel.check_staging_resolution();

    CREATE OR REPLACE FUNCTION manual_panel.decide_dispute(
      p_token text, p_actor int, p_case int, p_revision bigint, p_action text,
      p_subject text, p_deduction int, p_reason text
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $decide$
    DECLARE
      b public."Booking"%ROWTYPE;
      d public."Dispute"%ROWTYPE;
      c public."RentalCustody"%ROWTYPE;
      r public."Return"%ROWTYPE;
      old_decision manual_panel.dispute_decision%ROWTYPE;
      next_status public."BookingStatus";
      member int;
      audit int;
      verdict text;
      outcome text;
      stamp timestamp(3);
      evidence_revision bigint;
    BEGIN
      IF p_action IS NULL OR p_action NOT IN ('CONFIRM','DISMISS')
        OR p_reason IS NULL OR length(p_reason) NOT BETWEEN 1 AND 500 OR p_reason !~ '[^[:space:]]'
        OR p_revision IS NULL OR p_revision < 0 OR p_deduction IS NULL
        OR (p_action='DISMISS' AND (p_subject IS NOT NULL OR p_deduction<>0))
        OR (p_action='CONFIRM' AND (p_subject IS NULL OR p_subject NOT IN ('OWNER','RENTER')
                                    OR p_deduction NOT BETWEEN 1 AND 100))
      THEN RETURN 'invalid'; END IF;

      IF session_user <> 'lendya_staging_app' OR current_database() <> 'hustlen_test_railway_staging'
        OR EXISTS (SELECT FROM founder_decision.seat) THEN RETURN 'denied'; END IF;
      -- Lock the booking before the case, just like inspection and receipt writers.
      SELECT bk.* INTO b FROM public."Booking" bk JOIN public."Dispute" dc ON dc."bookingId"=bk.id
        WHERE dc.id=p_case FOR UPDATE OF bk;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      IF p_actor IN (b."ownerId",b."renterId") THEN RETURN 'denied'; END IF;
      PERFORM FROM public."User" u JOIN public."AuthSession" s ON s."userId"=u.id
        WHERE u.id=p_actor AND u.role='ADMIN' AND u."accountStatus"='ACTIVE'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
          AND s."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE OF u,s;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      SELECT * INTO d FROM public."Dispute" WHERE id=p_case AND "bookingId"=b.id FOR UPDATE;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      SELECT * INTO old_decision FROM manual_panel.dispute_decision WHERE dispute_id=p_case;
      IF FOUND THEN
        IF old_decision.actor_id=p_actor AND old_decision.revision=p_revision
          AND old_decision.action=p_action AND old_decision.subject IS NOT DISTINCT FROM p_subject
          AND old_decision.deduction=p_deduction AND old_decision.reason=p_reason
        THEN RETURN 'replayed'; END IF;
        RETURN 'conflict';
      END IF;
      SELECT revision INTO evidence_revision FROM founder_decision.evidence WHERE dispute=p_case FOR UPDATE;
      IF NOT FOUND OR evidence_revision<>p_revision THEN RETURN 'conflict'; END IF;
      SELECT * INTO c FROM public."RentalCustody" WHERE "bookingId"=b.id;
      IF NOT FOUND OR b.status<>'DISPUTED' OR d.status<>'OPEN' OR NOT c.enrolled OR c.ambiguous
        OR c."pickupAt" IS NULL OR d."openedBy" NOT IN (b."ownerId",b."renterId")
        OR EXISTS(SELECT FROM public."Dispute" WHERE "bookingId"=b.id AND status='OPEN' AND id<>p_case)
      THEN RETURN 'unavailable'; END IF;

      -- Preserve the real custody milestones. Never invent acceptance, QR proof,
      -- billing approval or release of a disputed deposit.
      SELECT * INTO r FROM public."Return" WHERE "bookingId"=b.id;
      IF NOT FOUND THEN
        next_status:='IN_USE'; outcome:='CONTINUE_RETURN';
      ELSIF NOT c.submitted OR r."confirmedBy" IS NOT NULL THEN RETURN 'unavailable';
      ELSIF r."inspectedAt" IS NULL THEN
        IF c."receivedAt" IS NULL THEN next_status:='RETURN_PENDING'; ELSE next_status:='INSPECTION'; END IF;
        outcome:='RESUME_INSPECTION';
      ELSIF c.inspected AND c."receivedAt" IS NOT NULL AND r."inspectionChecklist" IS NOT NULL
          AND r."inspectionChecklist"<>'null'::jsonb THEN
        next_status:='ADMIN_CLOSED'; outcome:='CLOSE_RETURNED';
      ELSE RETURN 'unavailable'; END IF;

      -- A monetary case cannot be closed through the older points-only endpoint.
      IF EXISTS(SELECT FROM manual_panel.damage_claim WHERE dispute_id=p_case)
        AND NOT EXISTS(SELECT FROM manual_panel.damage_result WHERE booking_id=b.id AND actor=p_actor)
      THEN RETURN 'unavailable'; END IF;
      member:=CASE p_subject WHEN 'OWNER' THEN b."ownerId" WHEN 'RENTER' THEN b."renterId" END;
      verdict:=CASE WHEN p_action='CONFIRM' OR EXISTS(
        SELECT FROM manual_panel.damage_result WHERE booking_id=b.id AND cost>0)
        THEN 'ISSUE_CONFIRMED' ELSE 'NO_ACTIONABLE_ISSUE' END;
      stamp:=clock_timestamp() AT TIME ZONE 'UTC';
      UPDATE public."Dispute" SET status='RESOLVED',"resolvedAt"=stamp,"resolvedBy"=p_actor,
        finding=verdict,"decisionSummary"=p_reason,"bookingOutcome"=outcome WHERE id=p_case;
      UPDATE public."Booking" SET status=next_status,"updatedAt"=stamp WHERE id=b.id;
      INSERT INTO public."AdminAuditLog"("adminId",action,"targetType","targetId",reason,"previousState","newState","createdAt")
      VALUES (p_actor,'DISPUTE_RESOLVED','DISPUTE',p_case,p_reason,
        jsonb_build_object('status','OPEN','bookingId',b.id,'bookingStatus','DISPUTED','evidenceRevision',p_revision),
        jsonb_build_object('status','RESOLVED','bookingId',b.id,'bookingStatus',next_status,'finding',verdict,
          'outcome',outcome,'decision',p_action,'deduction',p_deduction,'memberId',member,'reviewedBothSides',true)
          || coalesce((SELECT jsonb_build_object('damageFinding',finding,'cost',cost,'award',award,
                   'conduct',conduct,'concealed',concealed) FROM manual_panel.damage_result WHERE booking_id=b.id),
                   '{}'::jsonb),stamp)
      RETURNING id INTO audit;
      INSERT INTO manual_panel.dispute_decision(
        dispute_id,booking_id,revision,actor_id,action,subject,subject_id,deduction,reason,outcome,booking_status,audit_id,decided_at)
      VALUES(p_case,b.id,p_revision,p_actor,p_action,p_subject,member,p_deduction,p_reason,outcome,next_status,audit,stamp);
      RETURN 'created';
    END $decide$;
    REVOKE ALL ON FUNCTION manual_panel.decide_dispute(text,int,int,bigint,text,text,int,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.decide_dispute(text,int,int,bigint,text,text,int,text) TO lendya_staging_app;
  `);
}
