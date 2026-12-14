-- A matched pair is private account data. No joins from listings, trust, or
-- rental evidence. Existing onboarding timestamps do not imply consent.
CREATE TABLE "AccountPhotoPair" (
  "userId" INTEGER PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  "card" BYTEA NOT NULL CHECK (octet_length("card") BETWEEN 29 AND 2097180),
  "selfie" BYTEA NOT NULL CHECK (octet_length("selfie") BETWEEN 29 AND 2097180),
  "receipt" TEXT NOT NULL CHECK ("receipt" ~ '^[0-9a-f]{64}$'),
  "savedAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "consentVersion" TEXT NOT NULL CHECK ("consentVersion" = 'account-photos-v1'),
  CHECK ("expiresAt" = "savedAt" + interval '720 hours')
);
CREATE INDEX "AccountPhotoPair_expiresAt_idx" ON "AccountPhotoPair"("expiresAt");
REVOKE ALL ON "AccountPhotoPair" FROM PUBLIC;
