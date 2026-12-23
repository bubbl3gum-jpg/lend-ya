import type { Client } from "pg";

// Contact details stay out of public.User and all member/admin projections.
// Only signup or issuance of a new session permits an insert. No read, edit or delete grant.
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
  `);
}
