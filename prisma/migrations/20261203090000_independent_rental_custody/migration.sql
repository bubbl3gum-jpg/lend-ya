BEGIN;
ALTER TABLE "Booking" ADD COLUMN "returnVerificationRevision" integer NOT NULL DEFAULT 0;
ALTER TABLE "MeetupChallenge" ADD COLUMN "returnContext" varchar(64)
  CHECK ("returnContext" IS NULL OR (purpose='RETURN' AND "returnContext" ~ '^[a-f0-9]{64}$'));

-- The existing immutable-challenge trigger automatically includes the new context.
-- Case compatibility writes change only status and updatedAt. A round trip through
-- any other booking fact must not revive an old authorization.
CREATE FUNCTION maintain_return_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."returnVerificationRevision" <> OLD."returnVerificationRevision" THEN
    IF pg_trigger_depth() < 2 OR NEW."returnVerificationRevision" <> OLD."returnVerificationRevision"+1 THEN
      RAISE EXCEPTION 'return verification revision is managed by the database';
    END IF;
  ELSIF (to_jsonb(NEW)-ARRAY['status','updatedAt']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['status','updatedAt'])
    OR (NEW.status <> OLD.status AND NOT (
      (OLD.status='DISPUTED' AND NEW.status IN ('IN_USE','RETURN_PENDING','INSPECTION','ADMIN_CLOSED'))
      OR (NEW.status='DISPUTED' AND OLD.status IN ('IN_USE','RETURN_PENDING','INSPECTION')))) THEN
    NEW."returnVerificationRevision" := OLD."returnVerificationRevision"+1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER maintain_return_revision BEFORE UPDATE ON "Booking"
  FOR EACH ROW EXECUTE FUNCTION maintain_return_revision();

CREATE FUNCTION fence_replaced_return_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Booking" SET "returnVerificationRevision"="returnVerificationRevision"+1 WHERE id=OLD."bookingId";
  RETURN NULL;
END $$;
CREATE TRIGGER fence_return_change AFTER UPDATE OR DELETE ON "Return"
  FOR EACH ROW EXECUTE FUNCTION fence_replaced_return_evidence();
CREATE TRIGGER fence_handoff_change AFTER UPDATE OR DELETE ON "Handoff"
  FOR EACH ROW EXECUTE FUNCTION fence_replaced_return_evidence();

CREATE VIEW "RentalCustody" AS
WITH facts AS (
  SELECT b.id AS "bookingId", b."listingId", b.status,
    s."bookingId" IS NOT NULL AS enrolled,
    h.id IS NOT NULL AS prepared, r.id IS NOT NULL AS has_return,
    (h."performedBy"=b."ownerId" AND h."confirmedBy"=b."renterId" AND
     h."ownerConditionConfirmed" AND h."conditionConfirmed" AND h."confirmedAt" IS NOT NULL) IS TRUE AS bilateral,
    h."confirmedBy" IS NOT NULL OR h."confirmedAt" IS NOT NULL OR h."conditionConfirmed" AS pickup_claim,
    h."confirmedAt" AS historical_pickup,
    (r."initiatedBy"=b."renterId" AND r."returnConfirmed") IS TRUE AS submitted,
    (r."confirmedBy"=b."ownerId" AND r."conditionConfirmed" AND r."confirmedAt" IS NOT NULL) IS TRUE AS bilateral_return,
    r."confirmedAt" AS historical_return,
    (r."inspectedBy"=b."ownerId" AND r."inspectedAt" IS NOT NULL AND r."inspectionAccepted" IS NOT NULL) IS TRUE AS inspected,
    r."inspectionAccepted" IS TRUE AS accepted,
    EXISTS(SELECT FROM "Dispute" d WHERE d."bookingId"=b.id AND d.status='OPEN') AS open_case,
    proof.*, evidence.pickup_acks, evidence.return_acks
  FROM "Booking" b LEFT JOIN "MeetupSession" s ON s."bookingId"=b.id
  LEFT JOIN "Handoff" h ON h."bookingId"=b.id LEFT JOIN "Return" r ON r."bookingId"=b.id
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE purpose='PICKUP') AS pickup_acks,
           count(*) FILTER (WHERE purpose='RETURN') AS return_acks
    FROM "MeetupEvent" WHERE "bookingId"=b.id AND kind='PHYSICAL_RECEIPT_ACK'
  ) evidence
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE purpose='PICKUP' AND "completedAt" IS NOT NULL) AS pickup_completions,
      count(*) FILTER (WHERE purpose='RETURN' AND "completedAt" IS NOT NULL) AS return_completions,
      max("completedAt") FILTER (WHERE valid AND purpose='PICKUP') AS pickup_at,
      max("completedAt") FILTER (WHERE valid AND purpose='RETURN') AS receipt_at,
      max(assurance) FILTER (WHERE valid AND purpose='PICKUP') AS pickup_assurance,
      max(assurance) FILTER (WHERE valid AND purpose='RETURN') AS receipt_assurance,
      bool_or(purpose='RETURN' AND "revokedAt" IS NULL AND "completedAt" IS NULL AND "consumedAt" IS NULL AND "expiresAt">CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS issued,
      bool_or(purpose='RETURN' AND "revokedAt" IS NULL AND "completedAt" IS NULL AND "consumedAt" IS NOT NULL AND "confirmationExpiresAt">CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS scanned
    FROM (
      SELECT c.*, loc.assurance,
        loc.assurance IS NOT NULL AND c."revokedAt" IS NULL AND c."completedAt">=c."consumedAt"
        AND c."consumedAt"<c."expiresAt" AND c."completedAt"<=COALESCE(c."confirmationExpiresAt",c."expiresAt")
        AND c."verificationKey" IS NOT NULL AND c."verificationHash" IS NOT NULL AND c."completionHash" IS NOT NULL
        AND c."issuerId"=CASE c.purpose WHEN 'PICKUP' THEN b."ownerId" ELSE b."renterId" END
        AND c."verifierId"=CASE c.purpose WHEN 'PICKUP' THEN b."renterId" ELSE b."ownerId" END
        AND ((c.purpose='PICKUP' AND h."timestamp"<=c."createdAt") OR (c.purpose='RETURN' AND r."timestamp"<=c."createdAt"))
        AND EXISTS(SELECT FROM "MeetupEvent" e WHERE e."bookingId"=b.id AND e.purpose=c.purpose AND e."challengeId"=c.id AND e.kind='CHALLENGE_ISSUED' AND e."actorId"=c."issuerId")
        AND EXISTS(SELECT FROM "MeetupEvent" e WHERE e."bookingId"=b.id AND e.purpose=c.purpose AND e."challengeId"=c.id AND e.kind='CHALLENGE_VERIFIED' AND e."actorId"=c."verifierId")
        AND EXISTS(SELECT FROM "MeetupEvent" e WHERE e."bookingId"=b.id AND e.purpose=c.purpose AND e."challengeId"=c.id AND e.kind='PHYSICAL_RECEIPT_ACK' AND e."actorId"=c."verifierId") AS valid
      FROM "MeetupChallenge" c
      JOIN "MeetupCheckIn" o ON o.id=c."ownerCheckId"
      JOIN "MeetupCheckIn" t ON t.id=c."borrowerCheckId"
      LEFT JOIN "MeetupFallback" f ON f.id=c."fallbackId"
      CROSS JOIN LATERAL (SELECT CASE WHEN o."bookingId"=b.id AND t."bookingId"=b.id
        AND o.purpose=c.purpose AND t.purpose=c.purpose AND o.role='OWNER' AND t.role='BORROWER'
        AND o."userId"=b."ownerId" AND t."userId"=b."renterId" AND b."ownerId"<>b."renterId"
        AND o."expiresAt">c."consumedAt" AND t."expiresAt">c."consumedAt"
        THEN CASE
          WHEN c."fallbackId" IS NULL AND o.outcome='UNAVAILABLE' AND t.outcome='UNAVAILABLE'
            AND o.reason='TEST_LOCATION' AND t.reason='TEST_LOCATION' AND o."policyVersion" ~ '^[a-f0-9]{32}$'
            AND t."policyVersion"=o."policyVersion" THEN 'TEST_LOCATION'
          WHEN o."policyVersion"='mrt-location-pilot-1' AND t."policyVersion"=o."policyVersion"
            AND o.reason<>'TEST_LOCATION' AND t.reason<>'TEST_LOCATION' THEN CASE
              WHEN c."fallbackId" IS NULL AND o.outcome='VERIFIED' AND t.outcome='VERIFIED' THEN 'LOCATION'
              WHEN f."bookingId"=b.id AND f.purpose=c.purpose AND f."ownerCheckId"=o.id AND f."borrowerCheckId"=t.id
                AND o.outcome<>'OUTSIDE' AND t.outcome<>'OUTSIDE' AND (o.outcome<>'VERIFIED' OR t.outcome<>'VERIFIED')
                AND f."ownerAckAt"<=c."consumedAt" AND f."borrowerAckAt"<=c."consumedAt"
                AND f."ownerReason" IS NOT NULL AND f."borrowerReason" IS NOT NULL AND f."expiresAt">c."consumedAt" THEN 'REDUCED_LOCATION' END
        END END AS assurance) loc WHERE c."bookingId"=b.id
    ) challenges
  ) proof
), pickup AS (
  SELECT *, CASE WHEN bilateral AND NOT enrolled THEN historical_pickup
    WHEN enrolled AND bilateral AND pickup_completions=1 AND pickup_acks=1 THEN pickup_at END AS "pickupAt"
  FROM facts
), receipt AS (
  SELECT *, CASE WHEN "pickupAt" IS NOT NULL AND submitted THEN CASE
    WHEN NOT enrolled AND bilateral_return AND historical_return>="pickupAt" THEN historical_return
    WHEN enrolled AND return_completions=1 AND return_acks=1 AND receipt_at>="pickupAt" THEN receipt_at END END AS "receivedAt"
  FROM pickup
)
SELECT "bookingId","listingId",status,enrolled,prepared,submitted,open_case AS "openCase",inspected,
  inspected AND accepted AS "inspectionAccepted","pickupAt","receivedAt",
  CASE WHEN "pickupAt" IS NOT NULL THEN COALESCE(pickup_assurance,'HISTORICAL') END AS "pickupProvenance",
  CASE WHEN "receivedAt" IS NOT NULL THEN COALESCE(receipt_assurance,'HISTORICAL') END AS "receiptProvenance",
  COALESCE(issued,false) AS issued,COALESCE(scanned,false) AS scanned,
  (("pickupAt" IS NULL AND (COALESCE(pickup_claim,false) OR pickup_completions>0 OR pickup_acks>0 OR has_return
      OR status IN ('IN_USE','RETURN_PENDING','INSPECTION','COMPLETED','ADMIN_CLOSED')))
   OR ("receivedAt" IS NULL AND (return_completions>0 OR return_acks>0 OR status IN ('COMPLETED','ADMIN_CLOSED') OR inspected))
   OR (has_return AND NOT submitted) OR (status='DISPUTED') <> open_case) AS ambiguous
FROM receipt;
COMMIT;
