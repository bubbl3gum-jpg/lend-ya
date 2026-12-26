import type { Client } from "pg";

// Bytes stay on the private volume. A draft has no read path until the
// corresponding evidence submission commits under the booking lock.
export async function installVideos(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.handoff_video(
      id uuid PRIMARY KEY,
      booking_id int NOT NULL REFERENCES public."Booking",
      actor_id int NOT NULL REFERENCES public."User",
      stage text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      attached_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS handoff_video_booking ON manual_panel.handoff_video(booking_id,created_at);
    CREATE INDEX IF NOT EXISTS handoff_video_drafts ON manual_panel.handoff_video(created_at) WHERE attached_at IS NULL;
    REVOKE ALL ON manual_panel.handoff_video FROM PUBLIC,lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.video_eligible(tok text,uid int,bid int,step text)
    RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $eligible$
      SELECT EXISTS(SELECT FROM public."Booking" b JOIN public."RentalCustody" c ON c."bookingId"=b.id
        WHERE b.id=bid AND manual_panel.report_role(tok,uid)='USER' AND CASE step
          WHEN 'HANDOFF_OWNER' THEN b."ownerId"=uid AND b.status='CONFIRMED'
          WHEN 'HANDOFF_BORROWER' THEN b."renterId"=uid AND b.status='HANDOFF_PENDING'
          WHEN 'RETURN_BORROWER' THEN b."renterId"=uid AND NOT c.submitted AND NOT c.ambiguous
            AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NULL
            AND ((b.status='IN_USE' AND NOT c."openCase") OR (b.status='DISPUTED' AND c."openCase"))
          WHEN 'RECEIPT_OWNER' THEN b."ownerId"=uid AND c.submitted AND NOT c.ambiguous
            AND c."pickupAt" IS NOT NULL AND c."receivedAt" IS NULL
            AND ((b.status='RETURN_PENDING' AND NOT c."openCase") OR (b.status='DISPUTED' AND c."openCase"))
          WHEN 'INSPECTION_OWNER' THEN b."ownerId"=uid AND b.status='INSPECTION' AND NOT c.inspected
            AND NOT EXISTS(SELECT FROM manual_panel.return_window WHERE booking_id=bid AND inspect_by<=statement_timestamp())
          WHEN 'DAMAGE_RESPONSE' THEN b."renterId"=uid AND b.status='DISPUTED'
            AND EXISTS(SELECT FROM manual_panel.damage_status WHERE booking_id=bid AND dispute_id IS NOT NULL AND NOT reviewable)
          ELSE false END)
    $eligible$;
    CREATE OR REPLACE FUNCTION manual_panel.stage_video(tok text,uid int,bid int,step text,clip uuid)
    RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $stage$
    BEGIN
      IF NOT manual_panel.video_eligible(tok,uid,bid,step) THEN RETURN false; END IF;
      INSERT INTO manual_panel.handoff_video(id,booking_id,actor_id,stage) VALUES(clip,bid,uid,step);
      RETURN true;
    END $stage$;
    CREATE OR REPLACE FUNCTION manual_panel.attach_videos(tok text,uid int,bid int,step text,clips uuid[])
    RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $attach$
    DECLARE n int;
    BEGIN
      IF cardinality(clips)=0 OR NOT manual_panel.video_eligible(tok,uid,bid,step) THEN RETURN false; END IF;
      UPDATE manual_panel.handoff_video SET attached_at=statement_timestamp()
        WHERE id=ANY(clips) AND booking_id=bid AND actor_id=uid AND stage=step
          AND attached_at IS NULL AND created_at>statement_timestamp()-interval '24 hours';
      GET DIAGNOSTICS n=ROW_COUNT;
      IF n<>cardinality(clips) THEN RAISE no_data_found; END IF;
      RETURN true;
    EXCEPTION WHEN no_data_found THEN RETURN false;
    END $attach$;
    CREATE OR REPLACE FUNCTION manual_panel.expire_videos()
    RETURNS SETOF uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $expire$
      DELETE FROM manual_panel.handoff_video WHERE attached_at IS NULL
        AND created_at<=statement_timestamp()-interval '24 hours' RETURNING id
    $expire$;
    CREATE OR REPLACE FUNCTION manual_panel.video_list(tok text,uid int,bid int,case_id int)
    RETURNS TABLE(id uuid,stage text) LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $list$
      SELECT v.id,v.stage FROM manual_panel.handoff_video v JOIN public."Booking" b ON b.id=v.booking_id
        WHERE v.booking_id=bid AND v.attached_at IS NOT NULL AND (
          (case_id=0 AND uid IN (b."ownerId",b."renterId") AND manual_panel.report_role(tok,uid)='USER')
          OR (case_id>0 AND uid NOT IN (b."ownerId",b."renterId") AND manual_panel.report_role(tok,uid)='ADMIN'
            AND EXISTS(SELECT FROM public."Dispute" d WHERE d.id=case_id AND d."bookingId"=bid)))
        ORDER BY v.created_at,v.id
    $list$;
  `);
  for (const signature of [
    "video_eligible(text,int,int,text)",
    "stage_video(text,int,int,text,uuid)",
    "attach_videos(text,int,int,text,uuid[])",
    "expire_videos()",
    "video_list(text,int,int,int)",
  ]) {
    await client.query(`REVOKE ALL ON FUNCTION manual_panel.${signature} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION manual_panel.${signature} TO lendya_staging_app`);
  }
}
