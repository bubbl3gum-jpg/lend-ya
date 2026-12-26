-- Preserve the original listing and its references for rentals and investigations.
ALTER TABLE public."Listing" ADD COLUMN IF NOT EXISTS "removedAt" TIMESTAMPTZ(3);

CREATE OR REPLACE FUNCTION public.guard_listing_removal()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF (TG_OP = 'UPDATE' AND OLD."removedAt" IS NOT NULL
      AND NEW."removedAt" IS DISTINCT FROM OLD."removedAt")
    OR (NEW."removedAt" IS NOT NULL AND
        (NEW.status <> 'INACTIVE' OR NOT NEW."adminRestricted")) THEN
    RAISE EXCEPTION 'Removed listings must stay inactive and restricted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION public.guard_listing_removal() FROM PUBLIC;
CREATE OR REPLACE TRIGGER guard_listing_removal
BEFORE INSERT OR UPDATE OF status, "adminRestricted", "removedAt" ON public."Listing"
FOR EACH ROW EXECUTE FUNCTION public.guard_listing_removal();
