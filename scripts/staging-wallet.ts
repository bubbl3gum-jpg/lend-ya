import type { Client } from "pg";
import { installRentalBilling } from "./staging-rental-billing";

// Only called inside a verified professor or staging provisioning transaction.
// There is no shared production migration and no editable balance column.
export async function installSimulatedWallet(client: Pick<Client, "query">, runtime: string) {
  if (runtime !== "lendya_staging_app" && !/^professor_app_[0-9a-f]{24}$/.test(runtime))
    throw new Error("Unexpected wallet role.");
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.wallet_grant (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      request_id uuid NOT NULL UNIQUE,
      actor_id integer NOT NULL REFERENCES public."User"(id),
      user_id integer NOT NULL REFERENCES public."User"(id),
      amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <= 9999999999.99),
      reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK (actor_id <> user_id)
    );
    CREATE INDEX IF NOT EXISTS wallet_grant_member ON manual_panel.wallet_grant(user_id, id DESC);
    REVOKE ALL ON manual_panel.wallet_grant FROM PUBLIC, ${runtime};
    GRANT SELECT ON manual_panel.wallet_grant TO ${runtime};
  `);
  await installRentalBilling(client, runtime);
  await client.query(`
    -- Revalidate the signed-in administrator and active ordinary recipient under
    -- locks. Only this operation may append a grant and its matching audit entry.
    CREATE OR REPLACE FUNCTION manual_panel.grant_credits(
      p_token text, p_actor int, p_member int, p_amount numeric, p_reason text, p_request uuid
    ) RETURNS TABLE(outcome text, grant_id text, available text)
    LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $grant$
    DECLARE
      prior manual_panel.wallet_grant%ROWTYPE;
      balance numeric;
      session_expiry timestamp;
    BEGIN
      IF p_amount <= 0 OR p_amount > 9999999999.99 OR p_amount <> round(p_amount, 2)
         OR length(btrim(p_reason)) NOT BETWEEN 1 AND 300 OR p_reason !~ '[^[:space:]]'
      THEN RETURN QUERY SELECT 'invalid', NULL::text, NULL::text; RETURN; END IF;

      PERFORM 1 FROM public."User" u
        WHERE u.id = p_actor AND u.role = 'ADMIN' AND u."accountStatus" = 'ACTIVE' FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;

      -- Serialize one member's grants and block new staff/reviewer references.
      -- Check eligibility in a fresh statement after any wait for this row.
      PERFORM 1 FROM public."User" u WHERE u.id = p_member AND u.role = 'USER' FOR UPDATE;
      PERFORM pg_advisory_xact_lock(182421,p_member);
      SELECT s."expiresAt" INTO session_expiry FROM public."AuthSession" s
        WHERE s."userId" = p_actor AND s."tokenHash" = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
        FOR SHARE;
      IF NOT FOUND OR session_expiry <= clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN; END IF;

      balance := manual_panel.wallet_available(p_member);
      -- A lost response can be retried even after the member is suspended.
      SELECT * INTO prior FROM manual_panel.wallet_grant WHERE request_id = p_request;
      IF FOUND THEN
        IF (prior.actor_id, prior.user_id, prior.amount, prior.reason) <> (p_actor, p_member, p_amount, p_reason)
        THEN RETURN QUERY SELECT 'conflict', NULL::text, NULL::text; RETURN; END IF;
        RETURN QUERY SELECT 'replayed', prior.id::text, balance::text;
        RETURN;
      END IF;

      PERFORM 1 FROM public."User" u
        WHERE u.id = p_member AND u.role = 'USER' AND u."accountStatus" = 'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM public."StaffAccountAssociation" a WHERE a."userId" = u.id)
          AND NOT EXISTS (SELECT 1 FROM public."ChatReviewer" r WHERE r."userId" = u.id);
      IF NOT FOUND THEN RETURN QUERY SELECT 'ineligible', NULL::text, NULL::text; RETURN; END IF;

      IF session_expiry <= clock_timestamp() AT TIME ZONE 'UTC' THEN RETURN; END IF;
      INSERT INTO manual_panel.wallet_grant (request_id, actor_id, user_id, amount, reason)
        VALUES (p_request, p_actor, p_member, p_amount, p_reason)
        ON CONFLICT (request_id) DO NOTHING RETURNING * INTO prior;
      -- Another member's request could have raced us for the same key.
      IF NOT FOUND THEN RETURN QUERY SELECT 'conflict', NULL::text, NULL::text; RETURN; END IF;

      INSERT INTO public."AdminAuditLog" ("adminId", action, "targetType", "targetId", reason,
                                          "previousState", "newState", "createdAt")
        VALUES (p_actor, 'SIMULATED_CREDIT_GRANT', 'USER', p_member, prior.reason,
                jsonb_build_object('simulatedCredits', balance::text),
                jsonb_build_object('simulatedCredits', (balance + prior.amount)::text,
                                   'amount', prior.amount::text, 'grantId', prior.id::text),
                prior.recorded_at AT TIME ZONE 'UTC');
      RETURN QUERY SELECT 'created', prior.id::text, (balance + prior.amount)::text;
    END $grant$;
    REVOKE ALL ON FUNCTION manual_panel.grant_credits(text,int,int,numeric,text,uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.grant_credits(text,int,int,numeric,text,uuid) TO ${runtime};
  `);
}
