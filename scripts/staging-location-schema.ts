import type { Client } from "pg";

// Called only by the staging owner inside the bootstrap transaction, after
// marking the workspace. A repeat install preserves all existing revisions.
export async function installLocationEvents(client: Pick<Client, "query">, runtime: string) {
  if (runtime !== "lendya_staging_app") throw new Error("Unexpected staging role.");
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.location_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      revision text UNIQUE NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
      enabled boolean NOT NULL,
      actor_id integer REFERENCES public."User"(id),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK (actor_id IS NOT NULL OR NOT enabled)
    );
    INSERT INTO manual_panel.location_event(enabled)
      SELECT false WHERE NOT EXISTS (SELECT 1 FROM manual_panel.location_event);
    REVOKE ALL ON manual_panel.location_event FROM PUBLIC, lendya_staging_app;
    GRANT USAGE ON SCHEMA manual_panel TO lendya_staging_app;
    GRANT SELECT ON manual_panel.location_event TO lendya_staging_app;

    -- The runtime cannot write directly, supply timestamps, or attribute a
    -- change using an Admin ID alone. Recheck the session under the same mode
    -- lock used by issuance, redemption and physical receipt.
    CREATE OR REPLACE FUNCTION manual_panel.change_location_mode(
      p_token text, p_actor integer, p_expected text, p_enabled boolean
    ) RETURNS TABLE(enabled boolean, revision text)
    LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $mode$
    DECLARE
      previous manual_panel.location_event%ROWTYPE;
    BEGIN
      PERFORM pg_advisory_xact_lock(73491, 2);
      SELECT e.* INTO previous FROM manual_panel.location_event e ORDER BY id DESC LIMIT 1;
      IF NOT FOUND OR previous.revision <> p_expected THEN RETURN; END IF;
      PERFORM 1 FROM public."User" u
        WHERE u.id = p_actor AND u.role = 'ADMIN' AND u."accountStatus" = 'ACTIVE' FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;
      PERFORM 1 FROM public."AuthSession" s
        WHERE s."userId" = p_actor AND s."tokenHash" = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
          AND s."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
      IF NOT FOUND THEN RETURN; END IF;
      IF p_enabled = previous.enabled THEN
        RETURN QUERY SELECT previous.enabled, previous.revision;
      ELSE
        RETURN QUERY INSERT INTO manual_panel.location_event AS event(enabled, actor_id)
          VALUES (p_enabled, p_actor) RETURNING event.enabled, event.revision;
      END IF;
    END $mode$;
    REVOKE ALL ON FUNCTION manual_panel.change_location_mode(text, integer, text, boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manual_panel.change_location_mode(text, integer, text, boolean) TO lendya_staging_app;
  `);
}
