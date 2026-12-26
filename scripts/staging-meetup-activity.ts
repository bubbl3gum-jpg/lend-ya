import type { Client } from "pg";

// The delayed-return ledger has its own appointments. Booking.endAt remains the
// contractual deadline. Only project action metadata, never statements or chats.
export async function installMeetupActivity(client: Pick<Client, "query">) {
  await client.query(`
    CREATE OR REPLACE FUNCTION manual_panel.meetup_activity(tok text,uid int,bid int)
    RETURNS TABLE(stage text, actor int, kind text, at_time timestamptz, appointment timestamptz)
    LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $activity$
      WITH eligible AS (
        SELECT b.id FROM public."Booking" b WHERE b.id=bid
          AND uid NOT IN (b."ownerId",b."renterId")
          AND manual_panel.report_role(tok,uid)='ADMIN'
      )
      SELECT h.stage,h.requester_id,'REQUEST_'||h.kind,h.created_at AT TIME ZONE 'UTC',h.proposed_at AT TIME ZONE 'UTC'
        FROM manual_panel.handoff_request h JOIN eligible b ON b.id=h.booking_id
      UNION ALL
      SELECT h.stage,a.actor_id,'REQUEST_'||a.decision,a.decided_at AT TIME ZONE 'UTC',h.proposed_at AT TIME ZONE 'UTC'
        FROM manual_panel.handoff_request h JOIN eligible b ON b.id=h.booking_id
        JOIN manual_panel.handoff_answer a ON a.request_id=h.id
      UNION ALL
      SELECT a.stage,a.actor_id,'ATTENDANCE_'||a.action,a.recorded_at,NULL
        FROM manual_panel.attendance_action a JOIN eligible b ON b.id=a.booking_id
      UNION ALL
      SELECT 'PICKUP',person.uid,'PICKUP_MISS_'||person.points,r.recorded_at AT TIME ZONE 'UTC',NULL
        FROM manual_panel.pickup_result r JOIN eligible b ON b.id=r.booking_id
        CROSS JOIN LATERAL (VALUES (r.owner_id,r.owner_points),(r.renter_id,r.renter_points)) person(uid,points)
        WHERE person.points>0
      UNION ALL
      SELECT 'RETURN',p.actor_id,'PLAN_'||p.action,p.recorded_at,p.proposed_at
        FROM manual_panel.return_plan_event p JOIN eligible b ON b.id=p.booking_id
      UNION ALL
      SELECT 'RETURN',m.actor_id,'PLAN_MISSED',m.recorded_at,p.proposed_at
        FROM manual_panel.return_plan_miss m JOIN eligible b ON b.id=m.booking_id
        JOIN manual_panel.return_plan_event p ON p.booking_id=m.booking_id AND p.version=m.version
      UNION ALL
      SELECT CASE WHEN v.stage LIKE 'HANDOFF%' THEN 'PICKUP' ELSE 'RETURN' END,
             v.actor_id,'VIDEO_ATTACHED',v.attached_at,NULL
        FROM manual_panel.handoff_video v JOIN eligible b ON b.id=v.booking_id
        WHERE v.attached_at IS NOT NULL
    $activity$;
    REVOKE ALL ON FUNCTION manual_panel.meetup_activity(text,int,int) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.meetup_activity(text,int,int) TO lendya_staging_app;
  `);
}
