-- Earlier evidence has no recorded capture role.
ALTER TABLE "BookingEvidencePhoto" ADD COLUMN "preparationRole" VARCHAR(16),
  ADD CONSTRAINT "BookingEvidencePhoto_preparation_role_check" CHECK (
    "preparationRole" IS NULL OR
    (stage = 'HANDOFF_OWNER' AND "preparationRole" IN ('CAMERA', 'SUPPORTING'))
  );
CREATE UNIQUE INDEX "BookingEvidencePhoto_one_preparation_camera"
  ON "BookingEvidencePhoto" ("bookingId") WHERE "preparationRole" = 'CAMERA';
