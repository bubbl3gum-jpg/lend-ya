type ChatEnvironment = Record<string, string | undefined>;

export function globalChatEnabled(env: ChatEnvironment = process.env): boolean {
  // An explicit preview list (even an empty one) overrides the development default.
  return env.CHAT_ENABLED === "true" || (
    env.NODE_ENV === "development" &&
    env.CHAT_ENABLED === undefined &&
    env.CHAT_PREVIEW_USER_IDS === undefined
  );
}

export function chatAvailable(userId: number, env: ChatEnvironment = process.env): boolean {
  return globalChatEnabled(env) || (env.CHAT_PREVIEW_USER_IDS ?? "")
    .split(",")
    .some((id) => /^[1-9]\d*$/.test(id.trim()) && Number(id) === userId);
}

export function retentionSettings() {
  const days = (name: string) => { const raw = process.env[name] ?? ""; return /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : null; };
  return { messageDays: days("CHAT_MESSAGE_RETENTION_DAYS"), reportedEvidenceDays: days("CHAT_EVIDENCE_RETENTION_DAYS"), automaticDeletionEnabled: false };
}
