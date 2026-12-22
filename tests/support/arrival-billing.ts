// Local proposal only, after the return policy in the same owned fixture.
// Keep actual receipts intact. Record a different endpoint for the fee and
// retain any post-grace interval without assuming a late rate, cap or rounding.
import { onlyFixture } from "./local-staging-guard";

export const arrivalBillingSql = onlyFixture + `
  ALTER TABLE manual_panel.rental_bill ADD COLUMN IF NOT EXISTS arrival_base_end_at timestamp(3);
  CREATE OR REPLACE FUNCTION manual_panel.price_arrival()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $price$
  DECLARE
    policy manual_panel.return_policy%ROWTYPE;
    stopped timestamp;
    grace_end timestamp;
  BEGIN
    SELECT * INTO policy FROM manual_panel.return_policy WHERE booking_id=NEW.booking_id FOR UPDATE;
    IF NOT FOUND THEN RETURN NEW; END IF;
    -- The existing custody writer has checked both receipts and the inspection
    -- and holds the booking lock. Neither a new appointment nor a later GPS
    -- refresh can replace the original due time or the first verified arrival.
    stopped:=least(NEW.received_at,policy.renter_at,NEW.owner_cutoff_at);
    grace_end:=greatest(policy.original_due_at + interval '1 hour',NEW.pickup_at);
    NEW.arrival_base_end_at:=greatest(NEW.pickup_at,least(stopped,policy.original_due_at));
    SELECT c.days,c.extra_hours,c.fee INTO STRICT NEW.days,NEW.extra_hours,NEW.fee
      FROM manual_panel.rental_terms t CROSS JOIN LATERAL
        manual_panel.rental_charge(t.daily_price,NEW.arrival_base_end_at - NEW.pickup_at) c
      WHERE t.booking_id=NEW.booking_id;
    -- Completely replace legacy no-show pricing for enrolled rentals only.
    NEW.late_fee:=NULL;
    NEW.late_hours:=NULL;
    NEW.late_confirmed_at:=NULL;
    NEW.late_start_at:=CASE WHEN stopped>grace_end THEN grace_end END;
    NEW.late_end_at:=CASE WHEN stopped>grace_end THEN stopped END;
    RETURN NEW;
  END $price$;
  REVOKE ALL ON FUNCTION manual_panel.price_arrival() FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE TRIGGER price_arrival BEFORE INSERT ON manual_panel.rental_bill
    FOR EACH ROW EXECUTE FUNCTION manual_panel.price_arrival();

  CREATE OR REPLACE VIEW manual_panel.arrival_charges AS
    SELECT p.booking_id,i.arrival_base_end_at AS base_end_at,i.late_start_at,i.late_end_at,
      p.incident IS NOT NULL AND p.resolved_at IS NULL AS incident_open,
      ((p.incident IS NOT NULL AND p.resolved_at IS NULL) OR
       (i.late_start_at IS NOT NULL AND i.late_fee IS NULL)) AS blocked
    FROM manual_panel.return_policy p LEFT JOIN manual_panel.rental_bill i USING (booking_id);
  REVOKE ALL ON manual_panel.arrival_charges FROM PUBLIC,lendya_staging_app;
  GRANT SELECT ON manual_panel.arrival_charges TO lendya_staging_app;

  -- Block both kinds of transfer, including a zero-deposit bill and a direct
  -- call from the previous approval implementation. No partial wallet event.
  CREATE OR REPLACE FUNCTION manual_panel.hold_arrival_funds()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $hold$
  BEGIN
    PERFORM FROM manual_panel.return_policy WHERE booking_id=NEW.booking_id FOR UPDATE;
    IF FOUND AND EXISTS (SELECT FROM manual_panel.arrival_charges
                         WHERE booking_id=NEW.booking_id AND blocked)
    THEN RAISE EXCEPTION 'Rental settlement paused' USING ERRCODE='HL001'; END IF;
    RETURN NEW;
  END $hold$;
  REVOKE ALL ON FUNCTION manual_panel.hold_arrival_funds() FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE TRIGGER hold_arrival_funds BEFORE INSERT ON manual_panel.rental_event
    FOR EACH ROW WHEN (NEW.kind IN ('RELEASED','APPROVED'))
    EXECUTE FUNCTION manual_panel.hold_arrival_funds();

  -- Retain the Admin session, lock ordering, audit and replay checks. Only the
  -- specific settlement pause is translated to the existing API response.
  DO $upgrade$
  BEGIN
    IF to_regprocedure('manual_panel.approve_rental_v1(text,int,int)') IS NULL THEN
      ALTER FUNCTION manual_panel.approve_rental(text,int,int) RENAME TO approve_rental_v1;
    END IF;
  END $upgrade$;
  REVOKE ALL ON FUNCTION manual_panel.approve_rental_v1(text,int,int) FROM PUBLIC,lendya_staging_app;
  CREATE OR REPLACE FUNCTION manual_panel.approve_rental(p_token text,p_actor int,p_booking int)
  RETURNS TABLE(outcome text,fee text)
  LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $approve$
  BEGIN
    RETURN QUERY SELECT * FROM manual_panel.approve_rental_v1(p_token,p_actor,p_booking);
  EXCEPTION WHEN SQLSTATE 'HL001' THEN
    RETURN QUERY SELECT 'unavailable'::text,NULL::text;
  END $approve$;
  REVOKE ALL ON FUNCTION manual_panel.approve_rental(text,int,int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION manual_panel.approve_rental(text,int,int) TO lendya_staging_app;
`;

// Exercise only offline in the disposable fixture. Keep every billing snapshot.
// Do not resume legacy writers with outstanding enrolled rentals or pending bills.
export const rollbackArrivalBillingSql = onlyFixture + `
  DROP FUNCTION manual_panel.approve_rental(text,int,int);
  ALTER FUNCTION manual_panel.approve_rental_v1(text,int,int) RENAME TO approve_rental;
  GRANT EXECUTE ON FUNCTION manual_panel.approve_rental(text,int,int) TO lendya_staging_app;
  DROP TRIGGER hold_arrival_funds ON manual_panel.rental_event;
  DROP FUNCTION manual_panel.hold_arrival_funds();
  DROP VIEW manual_panel.arrival_charges;
  DROP TRIGGER price_arrival ON manual_panel.rental_bill;
  DROP FUNCTION manual_panel.price_arrival();
`;
