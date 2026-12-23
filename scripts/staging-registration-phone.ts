import type { Client } from "pg";

// Contact details stay out of public.User and all member/admin projections.
// Only signup or issuance of a new session permits an insert. No direct read, edit or delete grant.
export async function installRegistrationPhone(client: Pick<Client, "query">) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.registration_phone (
      user_id int PRIMARY KEY REFERENCES public."User"(id) ON DELETE CASCADE,
      encrypted_phone bytea NOT NULL CHECK (octet_length(encrypted_phone) BETWEEN 37 AND 44),
      version smallint NOT NULL DEFAULT 1,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    ALTER TABLE manual_panel.registration_phone DROP CONSTRAINT IF EXISTS registration_phone_version_check;
    ALTER TABLE manual_panel.registration_phone ADD CONSTRAINT registration_phone_version_check CHECK (version IN (1,2));
    REVOKE ALL ON manual_panel.registration_phone FROM PUBLIC, lendya_staging_app;
    ALTER TABLE manual_panel.registration_phone ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS register_phone ON manual_panel.registration_phone;
    CREATE POLICY register_phone ON manual_panel.registration_phone FOR INSERT TO lendya_staging_app
      WITH CHECK (version = 2 AND EXISTS (
        SELECT FROM public."User" u WHERE u.id = user_id AND u.role = 'USER'
          AND u."accountStatus" = 'ACTIVE' AND u.xmin = pg_current_xact_id()::xid
          AND u."createdAt" = (transaction_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      ));
    DROP POLICY IF EXISTS first_login_phone ON manual_panel.registration_phone;
    CREATE POLICY first_login_phone ON manual_panel.registration_phone FOR INSERT TO lendya_staging_app
      WITH CHECK (version = 2 AND EXISTS (
        SELECT FROM public."AuthSession" s JOIN public."User" u ON u.id = s."userId"
        WHERE s."userId" = user_id AND s.xmin = pg_current_xact_id()::xid
          AND s."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
          AND u.role = 'USER' AND u."accountStatus" = 'ACTIVE'
          AND NOT EXISTS (SELECT FROM public."StaffAccountAssociation" a WHERE a."userId" = u.id)
          AND NOT EXISTS (SELECT FROM public."ChatReviewer" r WHERE r."userId" = u.id)
      ));
    GRANT INSERT(user_id, encrypted_phone, version) ON manual_panel.registration_phone TO lendya_staging_app;

    -- The web service verifies the current password before calling this function.
    -- Pin that credential snapshot and recheck the session after waiting for locks.
    CREATE OR REPLACE FUNCTION manual_panel.self_registration_phone(
      p_token text, p_member int, p_verified_hash text)
    RETURNS TABLE (phone bytea) LANGUAGE plpgsql SECURITY DEFINER
    SET search_path=pg_catalog,pg_temp AS $self$
    DECLARE
      session_end timestamp;
    BEGIN
      IF session_user <> 'lendya_staging_app' OR p_token IS NULL
        OR p_token !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN; END IF;
      SELECT s."expiresAt" INTO session_end
        FROM public."User" u JOIN public."AuthSession" s ON s."userId"=u.id
        WHERE u.id=p_member AND u.role='USER' AND u."accountStatus"='ACTIVE'
          AND u."passwordHash"=p_verified_hash
          AND s."tokenHash"=encode(sha256(convert_to(p_token,'UTF8')),'hex')
        FOR SHARE OF u,s;
      IF NOT FOUND OR session_end<=clock_timestamp() AT TIME ZONE 'UTC'
        OR EXISTS (SELECT FROM public."StaffAccountAssociation" WHERE "userId"=p_member)
        OR EXISTS (SELECT FROM public."ChatReviewer" WHERE "userId"=p_member)
        THEN RETURN; END IF;
      -- An authenticated member without a consented v2 record receives one NULL.
      -- A denied caller receives no row, independently of contact availability.
      RETURN QUERY SELECT (SELECT r.encrypted_phone FROM manual_panel.registration_phone r
        WHERE r.user_id=p_member AND r.version=2);
    END $self$;
    REVOKE ALL ON FUNCTION manual_panel.self_registration_phone(text,int,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.self_registration_phone(text,int,text) TO lendya_staging_app;
  `);
}
