-- Additive and repeatable for existing primary staging and fresh Prisma installs.
CREATE TABLE IF NOT EXISTS public."ListingIncident" (
  id integer PRIMARY KEY,
  "ownerId" integer NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "listingId" integer NOT NULL REFERENCES public."Listing"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "closedAt" timestamptz(3),
  "violationNumber" integer CHECK ("violationNumber" > 0),
  "pausedUntil" timestamptz(3),
  "reviewRequestedAt" timestamptz(3),
  "reviewReportId" integer,
  "reviewedAt" timestamptz(3),
  "reviewDecision" text CHECK ("reviewDecision" IN ('KEEP','SUSPEND')),
  CHECK ("pausedUntil" IS NULL OR "violationNumber" IS NOT DISTINCT FROM 3),
  CHECK (("reviewedAt" IS NULL) = ("reviewDecision" IS NULL)),
  CHECK (("reviewRequestedAt" IS NULL) = ("reviewReportId" IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "ListingIncident_ownerId_violationNumber_key"
  ON public."ListingIncident" ("ownerId", "violationNumber");
CREATE UNIQUE INDEX IF NOT EXISTS listing_incident_one_open
  ON public."ListingIncident" ("listingId") WHERE "closedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "ListingIncident_listingId_idx" ON public."ListingIncident" ("listingId");
CREATE INDEX IF NOT EXISTS "ListingIncident_reviewRequestedAt_idx" ON public."ListingIncident" ("reviewRequestedAt");

CREATE TABLE IF NOT EXISTS public."ListingNotice" (
  id serial PRIMARY KEY,
  "incidentId" integer NOT NULL REFERENCES public."ListingIncident"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "reportId" integer NOT NULL REFERENCES public."ListingReport"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind text NOT NULL CHECK (kind IN ('OPEN','DISMISSED','RESTRICTED','REMOVED','RESTORED')),
  title text NOT NULL,
  escalated boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz(3) NOT NULL DEFAULT now(),
  "acknowledgedAt" timestamptz(3),
  superseded boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS listing_notices_unread ON public."ListingNotice" ("incidentId",id)
  WHERE "acknowledgedAt" IS NULL AND superseded=false;
CREATE INDEX IF NOT EXISTS "ListingNotice_incidentId_id_idx" ON public."ListingNotice" ("incidentId",id);
CREATE UNIQUE INDEX IF NOT EXISTS listing_notice_one_open
  ON public."ListingNotice" ("incidentId") WHERE kind='OPEN';

-- Include other clients of the shared database. The unique open-incident
-- index serializes first reports even if they arrive at the same instant.
CREATE OR REPLACE FUNCTION public.open_listing_incident()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $open$
BEGIN
  WITH opened AS (
    INSERT INTO public."ListingIncident" (id,"ownerId","listingId")
    SELECT NEW.id,l."ownerId",l.id FROM public."Listing" l WHERE l.id=NEW."listingId"
    ON CONFLICT ("listingId") WHERE "closedAt" IS NULL DO NOTHING RETURNING id,"listingId"
  )
  INSERT INTO public."ListingNotice" ("incidentId","reportId",kind,title)
    SELECT o.id,o.id,'OPEN',l.title FROM opened o JOIN public."Listing" l ON l.id=o."listingId";
  RETURN NEW;
END;
$open$;
REVOKE ALL ON FUNCTION public.open_listing_incident() FROM PUBLIC;
CREATE OR REPLACE TRIGGER open_listing_incident AFTER INSERT ON public."ListingReport"
  FOR EACH ROW WHEN (NEW.status='OPEN') EXECUTE FUNCTION public.open_listing_incident();

-- Notify on outstanding cases once. Historical decisions incur no penalties.
WITH opened AS (
  INSERT INTO public."ListingIncident" (id,"ownerId","listingId")
  SELECT min(r.id),l."ownerId",l.id FROM public."ListingReport" r
    JOIN public."Listing" l ON l.id=r."listingId"
    WHERE r.status='OPEN' GROUP BY l.id,l."ownerId"
  ON CONFLICT DO NOTHING RETURNING id,"listingId"
)
INSERT INTO public."ListingNotice" ("incidentId","reportId",kind,title,"createdAt")
  SELECT o.id,o.id,'OPEN',l.title,r."createdAt" AT TIME ZONE 'UTC' FROM opened o
    JOIN public."Listing" l ON l.id=o."listingId" JOIN public."ListingReport" r ON r.id=o.id;

-- A SERIALIZABLE editor can take its snapshot before waiting for the owner
-- lock. Version that same row once at pause start so a stale editor retries
-- instead of publishing. No account field, timestamp or privilege changes.
CREATE OR REPLACE FUNCTION public.serialize_listing_pause()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $lock$
BEGIN
  UPDATE public."User" SET "updatedAt"="updatedAt" WHERE id=NEW."ownerId";
  RETURN NEW;
END;
$lock$;
REVOKE ALL ON FUNCTION public.serialize_listing_pause() FROM PUBLIC;
CREATE OR REPLACE TRIGGER serialize_listing_pause AFTER UPDATE OF "pausedUntil" ON public."ListingIncident"
  FOR EACH ROW WHEN (OLD."pausedUntil" IS NULL AND NEW."pausedUntil" IS NOT NULL)
  EXECUTE FUNCTION public.serialize_listing_pause();

-- The third finding blocks publishing and repurposing listings, never
-- deactivation, moderation or any operation on a rental already in progress.
CREATE OR REPLACE FUNCTION public.check_listing_pause()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gate$
BEGIN
  IF TG_OP='UPDATE' AND (NEW.status='INACTIVE' OR NEW.status=OLD.status)
    AND (NEW.title,NEW.description,NEW.category,NEW."categoryDetails",NEW.price,NEW.deposit,NEW.condition)
      IS NOT DISTINCT FROM (OLD.title,OLD.description,OLD.category,OLD."categoryDetails",OLD.price,OLD.deposit,OLD.condition)
    THEN RETURN NEW;
  END IF;
  IF EXISTS (SELECT FROM public."ListingIncident" WHERE "ownerId"=NEW."ownerId"
          AND "violationNumber"=3 AND "pausedUntil">clock_timestamp()) THEN
    RAISE EXCEPTION 'Listing publication is paused' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$gate$;
REVOKE ALL ON FUNCTION public.check_listing_pause() FROM PUBLIC;
CREATE OR REPLACE TRIGGER check_listing_pause
  BEFORE INSERT OR UPDATE OF title,description,category,"categoryDetails",price,deposit,condition,status
  ON public."Listing" FOR EACH ROW EXECUTE FUNCTION public.check_listing_pause();
