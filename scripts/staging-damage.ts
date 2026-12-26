import type { Client } from "pg";

// Installed only in the marked staging workspace. A window is created with a
// verified physical receipt. Older receipts never acquire synthetic deadlines.
export const damageTables = `
  CREATE TABLE IF NOT EXISTS manual_panel.return_window(
    booking_id int PRIMARY KEY REFERENCES manual_panel.rental_terms(booking_id),
    photo_ids text[] NOT NULL CHECK(cardinality(photo_ids) BETWEEN 1 AND 8),
    fast boolean NOT NULL, inspect_by timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS manual_panel.damage_claim(
    booking_id int PRIMARY KEY REFERENCES manual_panel.return_window,
    dispute_id int UNIQUE NOT NULL REFERENCES public."Dispute",
    requested numeric(12,2) NOT NULL CHECK(requested>0),
    delivered_at timestamptz NOT NULL, respond_by timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS manual_panel.damage_reply(
    booking_id int PRIMARY KEY REFERENCES manual_panel.damage_claim,
    position text NOT NULL CHECK(position IN ('AGREE','DISAGREE','COUNTER')),
    offer numeric(12,2), explanation text NOT NULL, replied_at timestamptz NOT NULL, photo_ids text[] NOT NULL
  );
  CREATE TABLE IF NOT EXISTS manual_panel.damage_result(
    booking_id int PRIMARY KEY REFERENCES manual_panel.damage_claim,
    finding text NOT NULL, cost numeric(12,2) NOT NULL CHECK(cost>=0),
    award numeric(12,2) NOT NULL CHECK(award>=0 AND award<=cost),
    conduct text NOT NULL, concealed boolean NOT NULL, actor int NOT NULL REFERENCES public."User"
  );
  REVOKE ALL ON manual_panel.return_window,manual_panel.damage_claim,manual_panel.damage_reply,
    manual_panel.damage_result FROM PUBLIC,lendya_staging_app;
`;

export async function installDamage(client: Pick<Client, "query">) {
  await client.query(`
    CREATE OR REPLACE VIEW manual_panel.damage_status AS
    SELECT w.booking_id,w.fast,w.inspect_by,w.photo_ids,w.inspect_by<=statement_timestamp() AS expired,
      c.dispute_id,c.requested,c.delivered_at,c.respond_by,r.position,r.offer,r.explanation,r.replied_at,
      (r.booking_id IS NOT NULL OR c.respond_by<=statement_timestamp()) AS reviewable,
      coalesce(r.replied_at,c.respond_by)+CASE WHEN w.fast THEN interval '1 minute' ELSE interval '48 hours' END AS review_by,
      f.finding,f.cost,f.award,f.conduct,f.concealed,coalesce(r.photo_ids,ARRAY[]::text[]) AS reply_ids
    FROM manual_panel.return_window w LEFT JOIN manual_panel.damage_claim c USING(booking_id)
      LEFT JOIN manual_panel.damage_reply r USING(booking_id)
      LEFT JOIN manual_panel.damage_result f USING(booking_id);
    GRANT SELECT ON manual_panel.damage_status TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.return_photos(p_booking int,p_actor int,p_ids text[])
    RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $photos$
    DECLARE receipt timestamp; fast boolean;
    BEGIN
      SELECT c."receivedAt" INTO receipt FROM public."RentalCustody" c
        JOIN public."Booking" b ON b.id=c."bookingId"
        WHERE b.id=p_booking AND b."ownerId"=p_actor AND b.status='RETURN_PENDING'
          AND c.enrolled AND NOT c.ambiguous AND NOT c."openCase" FOR UPDATE OF b;
      IF receipt IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 8 OR
        (SELECT count(*) FROM public."BookingEvidencePhoto" WHERE "bookingId"=p_booking
           AND "uploaderId"=p_actor AND stage='INSPECTION_OWNER' AND id=ANY(p_ids))<>cardinality(p_ids)
        THEN RETURN false; END IF;
      fast:=manual_panel.handoff_minutes('RETURN')<30;
      INSERT INTO manual_panel.return_window VALUES(p_booking,p_ids,fast,
        (receipt AT TIME ZONE 'UTC')+CASE WHEN fast THEN interval '1 minute' ELSE interval '24 hours' END);
      RETURN true;
    END $photos$;
    REVOKE ALL ON FUNCTION manual_panel.return_photos(int,int,text[]) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.return_photos(int,int,text[]) TO lendya_staging_app;

    -- The claim and the renter's durable in-app notice are the same record.
    CREATE OR REPLACE FUNCTION manual_panel.open_damage(p_case int,p_amount numeric)
    RETURNS boolean LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $claim$
    DECLARE stamp timestamptz:=clock_timestamp();
    BEGIN
      INSERT INTO manual_panel.damage_claim
        SELECT b.id,d.id,p_amount,stamp,stamp+CASE WHEN w.fast THEN interval '2 minutes' ELSE interval '48 hours' END
        FROM public."Dispute" d JOIN public."Booking" b ON b.id=d."bookingId"
        JOIN manual_panel.return_window w ON w.booking_id=b.id
        JOIN public."RentalCustody" c ON c."bookingId"=b.id
        JOIN public."Return" r ON r."bookingId"=b.id
        WHERE d.id=p_case AND d."openedBy"=b."ownerId" AND b.status='DISPUTED' AND d.status='OPEN'
          AND c.inspected AND NOT c.ambiguous AND r."inspectionAccepted"=false
          AND stamp<w.inspect_by AND p_amount>0 AND p_amount=round(p_amount,2);
      RETURN FOUND;
    END $claim$;
    REVOKE ALL ON FUNCTION manual_panel.open_damage(int,numeric) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.open_damage(int,numeric) TO lendya_staging_app;

    CREATE OR REPLACE FUNCTION manual_panel.reply_damage(p_token text,p_actor int,p_booking int,p_position text,p_offer numeric,p_note text,p_ids text[] DEFAULT ARRAY[]::text[])
    RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $reply$
    DECLARE claim manual_panel.damage_claim%ROWTYPE; stamp timestamptz;
    BEGIN
      PERFORM FROM public."Booking" WHERE id=p_booking AND "renterId"=p_actor AND status='DISPUTED' FOR UPDATE;
      IF NOT FOUND OR p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 1 AND 2000
        OR p_position IS NULL OR p_position NOT IN ('AGREE','DISAGREE','COUNTER') THEN RETURN false; END IF;
      SELECT c.* INTO claim FROM manual_panel.damage_claim c JOIN public."Dispute" d ON d.id=c.dispute_id
        WHERE c.booking_id=p_booking AND d.status='OPEN';
      IF NOT FOUND OR (p_position='COUNTER' AND (p_offer IS NULL OR p_offer<0 OR p_offer>=claim.requested
        OR p_offer<>round(p_offer,2))) OR (p_position<>'COUNTER' AND p_offer IS NOT NULL) THEN RETURN false; END IF;
      PERFORM FROM public."AuthSession" WHERE "userId"=p_actor AND "tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        AND "expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
      stamp:=clock_timestamp();
      IF NOT FOUND OR stamp>=claim.respond_by THEN RETURN false; END IF;
      IF p_ids IS NULL OR cardinality(p_ids)>8 OR
         (SELECT count(*) FROM public."BookingEvidencePhoto" WHERE "bookingId"=p_booking AND stage='RETURN_BORROWER'
           AND "uploaderId"=p_actor AND id=ANY(p_ids))<>cardinality(p_ids) THEN RETURN false; END IF;
      INSERT INTO manual_panel.damage_reply VALUES(p_booking,p_position,p_offer,p_note,stamp,p_ids) ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN RETURN false; END IF;
      UPDATE founder_decision.evidence SET revision=revision+1 WHERE dispute=claim.dispute_id;
      RETURN true;
    END $reply$;
    REVOKE ALL ON FUNCTION manual_panel.reply_damage(text,int,int,text,numeric,text,text[]) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.reply_damage(text,int,int,text,numeric,text,text[]) TO lendya_staging_app;
    CREATE OR REPLACE FUNCTION manual_panel.decide_damage(
      p_token text,p_actor int,p_case int,p_revision bigint,p_finding text,p_cost numeric,
      p_conduct text,p_hidden boolean,p_reason text,p_reviewed boolean)
    RETURNS text LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $decision$
    DECLARE
      claim manual_panel.damage_status%ROWTYPE;
      bill manual_panel.rental_state%ROWTYPE;
      result text; points int; party text; paid boolean;
    BEGIN
      IF NOT p_reviewed OR p_cost<0 OR p_cost>9999999999.99 OR p_cost<>round(p_cost,2)
        OR p_finding NOT IN ('WEAR','EXISTING','INVALID','INSUFFICIENT','UNSUPPORTED','MINOR','ACCESSORY','REPAIR','LOSS')
        THEN RETURN 'invalid'; END IF;
      paid:=p_finding IN ('MINOR','ACCESSORY','REPAIR','LOSS');
      points:=CASE p_conduct WHEN 'NONE' THEN 0 WHEN 'ACCIDENT' THEN 0 WHEN 'MINOR' THEN 1
        WHEN 'SIGNIFICANT' THEN 3 WHEN 'SERIOUS' THEN 5 WHEN 'FABRICATED' THEN 15
        WHEN 'INTENTIONAL' THEN 20 WHEN 'FALSE_CLAIM' THEN 15 WHEN 'HIDDEN_DAMAGE' THEN 10 END;
      IF points IS NULL OR paid<>(p_cost>0) OR
        (p_conduct IN ('FALSE_CLAIM','HIDDEN_DAMAGE') AND paid) OR
        (p_conduct IN ('ACCIDENT','MINOR','SIGNIFICANT','SERIOUS','INTENTIONAL') AND NOT paid) OR
        (p_conduct='SERIOUS' AND p_finding<>'LOSS') OR
        (p_hidden AND (NOT paid OR p_conduct='ACCIDENT')) THEN RETURN 'invalid'; END IF;
      points:=points+CASE WHEN p_hidden THEN 5 ELSE 0 END;
      party:=CASE WHEN points=0 THEN NULL WHEN p_conduct IN ('FALSE_CLAIM','HIDDEN_DAMAGE') THEN 'OWNER' ELSE 'RENTER' END;
      PERFORM FROM public."Booking" b JOIN manual_panel.damage_claim dc ON dc.booking_id=b.id
        WHERE dc.dispute_id=p_case FOR UPDATE OF b;
      IF NOT FOUND THEN RETURN 'unavailable'; END IF;
      SELECT * INTO claim FROM manual_panel.damage_status WHERE dispute_id=p_case;
      SELECT * INTO bill FROM manual_panel.rental_state WHERE booking_id=claim.booking_id;
      IF NOT FOUND OR bill.completed_at IS NULL OR claim.finding IS NOT NULL OR
         NOT claim.reviewable OR p_cost>claim.requested OR NOT bill.accepted OR
         (bill.deposit>0 AND NOT bill.held) OR bill.approved_at IS NOT NULL THEN RETURN 'conflict'; END IF;
      BEGIN
        INSERT INTO manual_panel.damage_result VALUES(claim.booking_id,p_finding,p_cost,
          least(p_cost,bill.deposit),p_conduct,p_hidden,p_actor);
        result:=manual_panel.decide_dispute(p_token,p_actor,p_case,p_revision,
          CASE WHEN points=0 THEN 'DISMISS' ELSE 'CONFIRM' END,party,points,p_reason);
        IF result IS DISTINCT FROM 'created' THEN RAISE SQLSTATE 'P0501'; END IF;
      EXCEPTION WHEN SQLSTATE 'P0501' THEN RETURN result;
      END;
      RETURN result;
    END $decision$;
    REVOKE ALL ON FUNCTION manual_panel.decide_damage(text,int,int,bigint,text,numeric,text,boolean,text,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.decide_damage(text,int,int,bigint,text,numeric,text,boolean,text,boolean) TO lendya_staging_app;
  `);
}
