/** Only the dedicated Railway test deployment can opt into these server-only features. */
export function stagingOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.STAGING_ORIGIN;
  if (env.NODE_ENV !== "production" || env.LENDYA_STAGING !== "1" || !value) return null;
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(value)) return null;
  return value;
}
