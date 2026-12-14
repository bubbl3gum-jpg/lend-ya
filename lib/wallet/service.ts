import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth";
import { requireAdminPage } from "@/lib/admin/auth";
import { parsePathId } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { ownsProfessorWorkspace } from "@/lib/professor-workspace";
import { stagingOrigin } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { readWallet } from "./ledger";

export const walletOrigin = cache(async () => {
  const staging = stagingOrigin();
  if (staging) return (await verifiedStagingWorkspace(prisma)) ? staging : null;
  const local = process.env.PROFESSOR_DEMO_ORIGIN;
  if (!local || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(local)) return null;
  return (await ownsProfessorWorkspace(prisma)) ? local : null;
});

export async function walletEnabled() {
  return !!await walletOrigin();
}

const ordinary = { role: "USER", chatReviewer: null, staffAssociation: null } as const;
const select = { id: true, name: true, email: true, accountStatus: true } as const;

export const memberWalletEnabled = cache(async (userId: number) =>
  await walletEnabled() && !!(await prisma.user.findFirst({
    where: { ...ordinary, id: userId }, select: { id: true },
  }))
);

export async function memberWallet(userId: number) {
  const user = await getCurrentUser();
  if (user?.id !== userId || user.role !== "USER" || !(await memberWalletEnabled(userId))) return null;
  return readWallet(prisma, userId, false);
}

export async function walletDesk(search: string, userId: number | null) {
  await requireAdminPage();
  if (!(await walletEnabled())) throw new Error("Wallet unavailable.");
  if (userId !== null) {
    const selected = await prisma.user.findFirst({ where: { ...ordinary, id: userId }, select });
    return { accounts: [], selected, wallet: selected ? await readWallet(prisma, userId, true) : null };
  }
  const id = parsePathId(search.replace(/^#/, ""));
  const contains = search.replace(/[\\%_]/g, "\\$&");
  const accounts = await prisma.user.findMany({
    select,
    where: {
      ...ordinary,
      id: id ?? undefined,
      OR: search && !id ? [
        { email: { contains, mode: "insensitive" } },
        { name: { contains, mode: "insensitive" } },
      ] : undefined,
    },
    orderBy: { id: "desc" }, take: 50,
  });
  return { accounts, selected: null, wallet: null };
}
