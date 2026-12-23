import type { Client } from "pg";

// Staging only. Keep historical foreign keys intact. The application can read
// deletion markers, but only this procedure can issue one and retire a record.
export async function installAdminDeletion(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.admin_deletion (
      kind text NOT NULL CHECK (kind IN ('USER','LISTING')),
      target_id int NOT NULL,
      audit_id int NOT NULL REFERENCES public."AdminAuditLog"(id),
      PRIMARY KEY (kind,target_id)
    );
    REVOKE ALL ON manual_panel.admin_deletion FROM PUBLIC,lendya_staging_app;
    GRANT SELECT(kind,target_id) ON manual_panel.admin_deletion TO lendya_staging_app;

    -- Older writers must never be able to turn a deletion into a suspension
    -- they can lift, modify the retained evidence, or remove the original row.
    CREATE OR REPLACE FUNCTION manual_panel.guard_deleted() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
    BEGIN
      IF EXISTS (SELECT FROM manual_panel.admin_deletion WHERE kind=TG_ARGV[0] AND target_id=OLD.id) THEN
        RAISE EXCEPTION 'Record permanently retired' USING ERRCODE='23514';
      END IF;
      IF TG_OP='DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END $guard$;
    REVOKE ALL ON FUNCTION manual_panel.guard_deleted() FROM PUBLIC;
    DROP TRIGGER IF EXISTS protect_deleted ON public."User";
    CREATE TRIGGER protect_deleted BEFORE UPDATE OR DELETE ON public."User"
      FOR EACH ROW EXECUTE FUNCTION manual_panel.guard_deleted('USER');
    DROP TRIGGER IF EXISTS protect_deleted ON public."Listing";
    CREATE TRIGGER protect_deleted BEFORE UPDATE OR DELETE ON public."Listing"
      FOR EACH ROW EXECUTE FUNCTION manual_panel.guard_deleted('LISTING');

    CREATE OR REPLACE FUNCTION manual_panel.delete_record(
      p_token text,p_actor int,p_kind text,p_id int,p_updated timestamp,p_confirm text,p_reason text
    ) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $delete$
    DECLARE
      member boolean := p_kind='USER';
      before_state jsonb;
      changed_at timestamp;
      session_end timestamp;
      listing_ids int[];
      log_id int;
    BEGIN
      IF session_user <> 'lendya_staging_app' OR p_token IS NULL OR p_token='' OR p_kind IS NULL
         OR p_kind NOT IN ('USER','LISTING') OR p_id IS NULL OR p_id<1 OR p_actor IS NULL OR p_updated IS NULL
         OR p_confirm IS DISTINCT FROM ('DELETE #' || p_id)
         OR p_reason IS NULL OR length(p_reason)>2000 OR p_reason !~ '[^[:space:]]' THEN RETURN 'invalid'; END IF;
      SELECT s."expiresAt" INTO session_end FROM public."AuthSession" s JOIN public."User" a ON a.id=s."userId"
        WHERE a.id=p_actor AND a.role='ADMIN' AND a."accountStatus"='ACTIVE'
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF s,a;
      IF session_end IS NULL OR session_end<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;

      IF member THEN
        IF p_actor=p_id THEN RETURN 'denied'; END IF;
        -- Matches sign-in, password recovery, session issuance and mail delivery.
        PERFORM pg_advisory_xact_lock(1105001,p_id);
        SELECT jsonb_build_object('accountStatus',u."accountStatus"),u."updatedAt"
          INTO before_state,changed_at FROM public."User" u
          WHERE u.id=p_id AND u.role='USER' FOR UPDATE;
        IF NOT FOUND OR EXISTS(SELECT FROM public."StaffAccountAssociation" WHERE "userId"=p_id)
          OR EXISTS(SELECT FROM public."ChatReviewer" WHERE "userId"=p_id)
          THEN RETURN 'denied'; END IF;
        -- Lock listings in a stable order. Fail safely on an in-flight booking
        -- instead of waiting for a listing lock while holding the owner lock.
        SELECT ARRAY(SELECT id FROM public."Listing" WHERE "ownerId"=p_id ORDER BY id FOR UPDATE NOWAIT)
          INTO listing_ids;
      ELSE
        SELECT jsonb_build_object('status',l.status,'adminRestricted',l."adminRestricted"),l."updatedAt"
          INTO before_state,changed_at FROM public."Listing" l
          WHERE l.id=p_id AND l."ownerId"<>p_actor FOR UPDATE;
        IF NOT FOUND THEN RETURN 'denied'; END IF;
        listing_ids:=ARRAY[p_id];
      END IF;
      IF changed_at IS DISTINCT FROM p_updated OR EXISTS (
        SELECT FROM manual_panel.admin_deletion WHERE kind=p_kind AND target_id=p_id
      ) THEN RETURN 'stale'; END IF;

      IF EXISTS (
        SELECT FROM public."Booking" b LEFT JOIN public."RentalCustody" c ON c."bookingId"=b.id
        LEFT JOIN manual_panel.rental_state s ON s.booking_id=b.id
        WHERE (b."listingId"=ANY(listing_ids) OR (member AND p_id IN (b."ownerId",b."renterId")))
          AND (b.status NOT IN ('CANCELLED','ADMIN_CLOSED','COMPLETED') OR c."bookingId" IS NULL
            OR c."openCase" OR c.ambiguous OR (c."pickupAt" IS NOT NULL AND c."receivedAt" IS NULL)
            OR s.held OR (s.completed_at IS NOT NULL AND s.approved_at IS NULL))
      ) THEN RETURN 'rental'; END IF;
      IF EXISTS (SELECT FROM public."ListingReport" WHERE status='OPEN' AND
          ("listingId"=ANY(listing_ids) OR (member AND "reporterId"=p_id)))
        OR EXISTS (SELECT FROM public."ChatModerationCase" m JOIN public."Conversation" t ON t.id=m."conversationId"
          WHERE m.status='OPEN' AND (t."listingId"=ANY(listing_ids) OR (member AND p_id IN (t."ownerId",t."borrowerId"))))
        OR EXISTS (
          SELECT FROM public."SupportTicket" t
          LEFT JOIN public."ListingReport" r ON r.id=t."reportId"
          LEFT JOIN public."Dispute" d ON d.id=t."disputeId"
          LEFT JOIN public."Booking" b ON b.id=coalesce(t."bookingId",d."bookingId")
          WHERE t."currentState" NOT IN ('CLOSED','RESOLVED')
            AND (t."listingId"=ANY(listing_ids) OR r."listingId"=ANY(listing_ids) OR b."listingId"=ANY(listing_ids)
              OR (member AND p_id IN (t."requesterUserId",b."ownerId",b."renterId",r."reporterId")))
        )
      THEN RETURN 'case'; END IF;
      IF session_end<=clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN 'denied'; END IF;

      IF member THEN
        DELETE FROM public."AuthSession" WHERE "userId"=p_id;
        DELETE FROM public."PasswordRecovery" WHERE "userId"=p_id;
        UPDATE public."EmailOutbox" SET status='CANCELLED',"encryptedPayload"=NULL,"leaseToken"=NULL,"leaseUntil"=NULL
          WHERE "userId"=p_id AND status IN ('PENDING','PROCESSING');
        DELETE FROM manual_panel.registration_phone WHERE user_id=p_id;
        UPDATE public."User" SET name='Deleted member',email='deleted-'||gen_random_uuid()::text||'@invalid',
          "passwordHash"='!deleted',"accountStatus"='SUSPENDED',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
          WHERE id=p_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Account retirement failed'; END IF;
        INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState")
          VALUES(p_actor,'USER_DELETED','USER',p_id,p_reason,before_state,'{"deleted":true}'::jsonb)
          RETURNING id INTO log_id;
        INSERT INTO manual_panel.admin_deletion VALUES ('USER',p_id,log_id);
      END IF;

      WITH prior AS MATERIALIZED (
        SELECT id,status,"adminRestricted" FROM public."Listing" l
        WHERE id=ANY(listing_ids) AND NOT EXISTS (
          SELECT FROM manual_panel.admin_deletion d WHERE d.kind='LISTING' AND d.target_id=l.id)
      ), hidden AS (
        UPDATE public."Listing" l SET status='INACTIVE',"adminRestricted"=true,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        FROM prior WHERE l.id=prior.id RETURNING l.id,prior.status,prior."adminRestricted"
      ), logged AS (
        INSERT INTO public."AdminAuditLog" ("adminId",action,"targetType","targetId",reason,"previousState","newState")
          SELECT p_actor,'LISTING_DELETED','LISTING',id,p_reason,
            jsonb_build_object('status',status,'adminRestricted',"adminRestricted"),
            jsonb_build_object('deleted',true,'accountDeletion',member) FROM hidden
          RETURNING id,"targetId"
      ) INSERT INTO manual_panel.admin_deletion SELECT 'LISTING',"targetId",id FROM logged;
      IF EXISTS (SELECT FROM unnest(listing_ids) AS i(id) WHERE NOT EXISTS (
        SELECT FROM manual_panel.admin_deletion d WHERE d.kind='LISTING' AND d.target_id=i.id
      )) THEN RAISE EXCEPTION 'Listing retirement failed'; END IF;
      RETURN 'deleted';
    EXCEPTION WHEN lock_not_available THEN RETURN 'stale';
    END $delete$;
    REVOKE ALL ON FUNCTION manual_panel.delete_record(text,int,text,int,timestamp,text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.delete_record(text,int,text,int,timestamp,text,text) TO lendya_staging_app;
  `);
}
