import type { Client } from "pg";

// The original candidate audience is permanently Admin-only. A separate,
// explicit grant binds member visibility to one audited revision on staging.
export async function installMemberPublishing(client: Client, role: string) {
  if (role !== "lendya_staging_app") throw Error("Unexpected announcement role.");
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.member_publication (
      announcement_id uuid PRIMARY KEY,
      version integer NOT NULL,
      FOREIGN KEY (announcement_id, version)
        REFERENCES public."AnnouncementEvent" ("announcementId", "resultingVersion")
    );
    REVOKE ALL ON manual_panel.member_publication FROM PUBLIC, ${role};
    GRANT SELECT ON manual_panel.member_publication TO ${role};

    CREATE OR REPLACE FUNCTION manual_panel.publish_member_notice(
      p_token text, p_actor int, p_id uuid, p_version int, p_days int, p_request uuid, p_hash text
    ) RETURNS int
    LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $publish$
    DECLARE
      issued timestamptz(3);
      revision int;
    BEGIN
      IF p_days NOT IN (1,7,14,30) OR p_version NOT BETWEEN 1 AND 498
        OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
      PERFORM 1 FROM public."User" u WHERE u.id=p_actor AND u.role='ADMIN'
        AND u."accountStatus"='ACTIVE' FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM 1 FROM public."Announcement" a WHERE a.id=p_id AND a.state='DRAFT'
        AND a.version=p_version FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM 1 FROM public."AuthSession" s WHERE s."userId"=p_actor
        AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')), 'hex')
        AND s."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      issued := clock_timestamp();
      UPDATE public."Announcement" SET state='PUBLISHED', version=version+1,
        "startsAt"=issued, "expiresAt"=issued + p_days * interval '24 hours'
        WHERE id=p_id RETURNING version INTO revision;
      INSERT INTO public."AnnouncementEvent" ("announcementId","actorId",action,
        "previousVersion","resultingVersion","requestId","requestHash")
        VALUES (p_id,p_actor,'PUBLISH',p_version,revision,p_request,p_hash);
      INSERT INTO manual_panel.member_publication(announcement_id,version) VALUES (p_id,revision);
      RETURN revision;
    END $publish$;
    REVOKE ALL ON FUNCTION manual_panel.publish_member_notice(text,int,uuid,int,int,uuid,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.publish_member_notice(text,int,uuid,int,int,uuid,text) TO ${role};
  `);
}
