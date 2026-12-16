/** Only the dedicated Railway test deployment can opt into these server-only features. */
export function stagingOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.STAGING_ORIGIN;
  if (env.NODE_ENV !== "production" || env.LENDYA_STAGING !== "1" || !value) return null;
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(value)) return null;
  return value;
}

/** Only the second web service shares the primary site's disk and recovery mailer. */
export function primaryStagingOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.RAILWAY_SERVICE_NAME === "lendya-eugene" &&
    stagingOrigin(env) === "https://lendya-eugene-staging.up.railway.app"
    ? "https://lendya-staging.up.railway.app"
    : null;
}
