import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { authenticationLimit } from "../auth-rate-limit";
import { verifyPassword } from "../password";
import { lockPasswordAccount } from "../password-account";
import { verifiedStagingWorkspace } from "../staging-workspace";

// A new session in another tab invalidates the old page. This tag cannot
// authenticate on its own and contains no account or contact details.
export function phoneViewTag(token: string) {
  return createHash("sha256").update("self-phone-view:").update(token).digest("hex");
}

export async function readOwnEncryptedPhone(db: PrismaClient, token: string, password: string) {
  if (!await verifiedStagingWorkspace(db)) return { status: 404 } as const;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const session = await db.authSession.findUnique({
    where: { tokenHash },
    select: {
      expiresAt: true,
      user: { select: {
        id: true, role: true, accountStatus: true, passwordHash: true,
        staffAssociation: { select: { id: true } },
        chatReviewer: { select: { userId: true } },
      } },
    },
  });
  if (!session || session.expiresAt <= new Date()) return { status: 401 } as const;
  const member = session.user;
  if (member.role !== "USER" || member.accountStatus !== "ACTIVE" ||
      member.staffAssociation || member.chatReviewer) return { status: 403 } as const;
  if (await authenticationLimit("self-phone", String(member.id), db)) return { status: 429 } as const;
  if (!await verifyPassword(password, member.passwordHash)) return { status: 400 } as const;

  return db.$transaction(async tx => {
    await lockPasswordAccount(tx, member.id);
    const [record] = await tx.$queryRaw<{phone: Uint8Array | null}[]>`
      SELECT phone FROM manual_panel.self_registration_phone(
        ${token}::text, ${member.id}::int, ${member.passwordHash}::text)`;
    if (!record) return { status: 401 } as const;
    return { status: 200, id: member.id, encrypted: record.phone } as const;
  });
}
