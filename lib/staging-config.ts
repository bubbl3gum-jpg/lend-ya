/** Only the dedicated Railway test deployment can opt into these server-only features. */
export function stagingOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.STAGING_ORIGIN;
  if (env.NODE_ENV !== "production" || env.LENDYA_STAGING !== "1" || !value) return null;
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(value)) return null;
  return value;
}

export function primaryStagingService(env: NodeJS.ProcessEnv) {
  return stagingOrigin(env) === "https://lendya-staging.up.railway.app" &&
    env.RAILWAY_PROJECT_ID === "a8c3d67d-3862-4a45-b0b7-19af6c7d498f" &&
    env.RAILWAY_ENVIRONMENT_ID === "40222e7d-7bc5-45a7-80f1-4652ded1149b" &&
    env.RAILWAY_SERVICE_ID === "3da417ce-89cb-4b21-b004-366c65c5adba";
}

/** Only the second web service shares the primary site's disk and recovery mailer. */
export function primaryStagingOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.RAILWAY_SERVICE_NAME === "lendya-eugene" &&
    stagingOrigin(env) === "https://lendya-eugene-staging.up.railway.app"
    ? "https://lendya-staging.up.railway.app"
    : null;
}

/** Bind private settings to one of the two reviewed deployments. */
export function knownStagingService(env: NodeJS.ProcessEnv = process.env) {
  return primaryStagingService(env) || (
    !!primaryStagingOrigin(env) &&
    env.RAILWAY_PROJECT_ID === "a8c3d67d-3862-4a45-b0b7-19af6c7d498f" &&
    env.RAILWAY_ENVIRONMENT_ID === "40222e7d-7bc5-45a7-80f1-4652ded1149b" &&
    env.RAILWAY_SERVICE_ID === "69ec5f9c-21cd-4ed8-baa2-0a0761fa738d"
  );
}
