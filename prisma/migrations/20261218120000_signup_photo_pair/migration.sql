-- The secondary staging service can provision just this additive table first.
CREATE TABLE IF NOT EXISTS public."SignupPhotoPair" (
  "userId" INTEGER PRIMARY KEY REFERENCES public."User"("id") ON DELETE CASCADE ON UPDATE RESTRICT,
  "consentedAt" TIMESTAMPTZ(3) NOT NULL,
  "consentVersion" VARCHAR(40) NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  CONSTRAINT "SignupPhotoPair_ciphertext_size" CHECK (octet_length("ciphertext") BETWEEN 33 AND 4194336)
);
