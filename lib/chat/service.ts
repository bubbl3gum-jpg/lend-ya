import "server-only";
import { memberBadges } from "@/lib/trust/member-scores";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { bindHandoffTiming, stagingTimersEnabled } from "@/lib/trust/timing";
import { primaryStagingService } from "../staging-config";
import { handoffPanel, recordHandoff } from "./handoffs";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { fail, fields, integer, text, explanation } from "./http";
import { moderateText, normalizeMessage, CHAT_POLICY_VERSION } from "./policy";
import { enqueueAnalysis } from "./analysis/jobs";
import { chatAvailable, retentionSettings } from "./config";
type Tx = Prisma.TransactionClient;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const visible = (userId: number): Prisma.ChatMessageWhereInput => ({ OR: [{ status: { in: ["ALLOWED", "FLAGGED"] } }, { senderId: userId }] });
const person = { id: true, name: true, accountStatus: true } as const;
const conversationInclude = { participants: true, owner: { select: person }, borrower: { select: person }, listing: { select: { id: true, title: true } } } as const;
export async function member(tx: Tx, id: number, userId: number) {
  const row = await tx.conversation.findUnique({ where: { id }, include: conversationInclude });
  if (!row || ![row.ownerId, row.borrowerId].includes(userId) || !row.participants.some((p) => p.userId === userId)) fail(404, "NOT_FOUND", "Conversation not found.");
  return row;
}
async function locked(tx: Tx, id: number, actorId: number, staff = false) {
  const c = await tx.conversation.findUnique({ where: { id } });
  if (!c || (!staff && ![c.ownerId, c.borrowerId].includes(actorId))) fail(404, "NOT_FOUND", "Conversation not found.");
  for (const userId of [...new Set([c.ownerId, c.borrowerId, actorId])].sort((a,b) => a-b)) await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Conversation" WHERE id=${id} FOR UPDATE`;
  return tx.conversation.findUniqueOrThrow({ where: { id }, include: conversationInclude });
}
async function rate(tx: Tx, userId: number, action: string, limit: number, seconds: number) {
  const now = new Date(), bucket = Math.floor(now.getTime() / (seconds * 1000));
  const key = `${action}:${userId}:${bucket}`;
  const record = await tx.chatRateLimit.upsert({ where: { key }, create: { key, attempts: 1, expiresAt: new Date((bucket+1)*seconds*1000) }, update: { attempts: { increment: 1 } } });
  if (record.attempts > limit) fail(429, "RATE_LIMITED", "Too many requests. Try again after the current rate window.");
  await tx.chatRateLimit.deleteMany({ where: { expiresAt: { lt: now } } });
}
type ContactPair = {
  ownerId: number;
  borrowerId: number;
  owner: { accountStatus: string };
  borrower: { accountStatus: string };
};
function contactEnabled(c: ContactPair) {
  return c.owner.accountStatus === "ACTIVE" && c.borrower.accountStatus === "ACTIVE" &&
    chatAvailable(c.ownerId) && chatAvailable(c.borrowerId);
}
async function permitted(tx: Tx, c: ContactPair) {
  if (!contactEnabled(c)) fail(403, "CONTACT_RESTRICTED", "Free-text contact is restricted. Use rental coordination or customer service.");
  const block = await tx.userBlock.findFirst({ where: { OR: [{ blockerId: c.ownerId, blockedId: c.borrowerId }, { blockerId: c.borrowerId, blockedId: c.ownerId }] } });
  if (block) fail(403, "CONTACT_BLOCKED", "Contact is blocked. Existing rental obligations remain available.");
}
export async function createConversation(userId: number, body: Record<string, unknown>) {
  fields(body, ["listingId", "returnBookingId", "activeBookingId"]);
  const activeBooking = Object.hasOwn(body, "activeBookingId") ? integer(body.activeBookingId) : null;
  if (activeBooking && Object.hasOwn(body,"returnBookingId")) fail(400,"INVALID_INPUT","Choose one handoff.");
  const listingId = integer(body.listingId);
  const returning = Object.hasOwn(body, "returnBookingId") ? integer(body.returnBookingId) : null;
  return prisma.$transaction(async (tx) => {
    let borrowerId = userId;
    let bookingOwner: number | undefined;
    if (activeBooking) {
      if (!primaryStagingService(process.env) || !await verifiedStagingWorkspace(tx)) fail(404,"NOT_FOUND","Handoff unavailable.");
      const [pair] = await tx.$queryRaw<{ renterId: number; ownerId: number }[]>`
        SELECT b."renterId", b."ownerId" FROM public."Booking" b
        JOIN manual_panel.attendance_schedule s ON s.booking_id=b.id
        WHERE b.id=${activeBooking} AND b."listingId"=${listingId}
          AND b.status IN ('CONFIRMED','HANDOFF_PENDING','IN_USE') AND s.open_dispute_id IS NULL
          AND ${userId} IN (b."ownerId", b."renterId") FOR NO KEY UPDATE OF b`;
      if (!pair) fail(404,"NOT_FOUND","Handoff unavailable.");
      borrowerId = pair.renterId;
      bookingOwner = pair.ownerId;
    }
    if (returning !== null) {
      // Only a participant with an outstanding return can open a thread this way.
      // Neither the recipient nor any message text is supplied by the caller.
      if (!await verifiedStagingWorkspace(tx)) fail(404, "NOT_FOUND", "Return unavailable.");
      if (stagingTimersEnabled()) await bindHandoffTiming(tx);
      const [pair] = await tx.$queryRaw<{ renterId: number; ownerId: number }[]>`
        SELECT b."renterId",b."ownerId" FROM "Booking" b
        JOIN manual_panel.attendance_schedule s ON s.booking_id=b.id
        WHERE b.id=${returning} AND b."listingId"=${listingId}
          AND s.stage='RETURN' AND s.reviewable AND s.open_dispute_id IS NULL
          AND ${userId} IN (b."ownerId", b."renterId") FOR UPDATE OF b`;
      if (!pair) fail(404, "NOT_FOUND", "Return unavailable.");
      borrowerId = pair.renterId;
      bookingOwner = pair.ownerId;
    }
    const listing = await tx.listing.findUnique({ where: { id: listingId }, include: { owner: { select: person } } });
    if (!listing || (bookingOwner !== undefined && listing.ownerId !== bookingOwner))
      fail(404, "NOT_FOUND", "Listing not found.");
    if (listing.ownerId === borrowerId) fail(400, "SELF_CONTACT", "You cannot message yourself.");
    const key = { listingId_ownerId_borrowerId: { listingId, ownerId: listing.ownerId, borrowerId } };
    const existing = await tx.conversation.findUnique({ where: key });
    if (existing) {
      if (activeBooking) await permitted(tx, await member(tx, existing.id, userId));
      return { conversationId: existing.id };
    }
    for (const id of [borrowerId, listing.ownerId].sort((a,b) => a-b)) await tx.$queryRaw`SELECT id FROM "User" WHERE id=${id} FOR UPDATE`;
    const [borrower, owner] = await Promise.all([tx.user.findUniqueOrThrow({ where: { id: borrowerId }, select: person }), tx.user.findUniqueOrThrow({ where: { id: listing.ownerId }, select: person })]);
    await permitted(tx, { ownerId: listing.ownerId, borrowerId, owner, borrower });
    if (listing.status !== "ACTIVE" || listing.adminRestricted) fail(409, "LISTING_UNAVAILABLE", "This listing is not accepting new conversations.");
    await rate(tx, userId, "conversation", 5, 60);
    const c = await tx.conversation.upsert({ where: key, update: {}, create: {
      listingId, ownerId: owner.id, borrowerId,
      participants: { create: [{ userId: owner.id }, { userId: borrowerId }] },
    } });
    return { conversationId: c.id };
  });
}
function messageDto(m: { id: number; sequence: number; updatedSequence: number; deliverySequence: number | null; senderId: number; body: string; status: string; ruleCodes: string[]; bookingId: number | null; createdAt: Date }) {
  return { id: m.id, sequence: m.sequence, updatedSequence: m.updatedSequence, deliverySequence: m.deliverySequence, senderId: m.senderId, body: m.body, status: m.status, linkBlocked: m.status === "REJECTED" && m.ruleCodes.includes("LINK_BLOCKED"), bookingId: m.bookingId, createdAt: m.createdAt.toISOString() };
}
async function bookingReference(tx: Tx, c: { listingId: number; ownerId: number; borrowerId: number }, id: number) {
  const b = await tx.booking.findUnique({ where: { id } });
  if (!b || b.listingId !== c.listingId || b.ownerId !== c.ownerId || b.renterId !== c.borrowerId) fail(400, "INVALID_BOOKING", "Booking must belong to this listing and both conversation participants.");
  return b;
}
async function evidence(tx: Tx, conversationId: number, anchorId?: number) {
  const anchor = anchorId ? await tx.chatMessage.findUniqueOrThrow({ where: { id: anchorId } }) : null;
  const rows = await tx.chatMessage.findMany({ where: { conversationId, ...(anchor ? { sequence: { gte: Math.max(1, anchor.sequence-2), lte: anchor.sequence+2 }, OR: [{ status: { in: ["ALLOWED", "FLAGGED"] } }, { id: anchor.id }] } : { status: { in: ["ALLOWED", "FLAGGED"] } }) }, orderBy: { sequence: "desc" }, take: 5, select: { id: true, contentHash: true } });
  return { capturedAt: new Date().toISOString(), messages: rows };
}
async function event(tx: Tx, kind: string, dedupKey: string, payload: Prisma.InputJsonObject) {
  await tx.chatOutboxEvent.create({ data: { kind, dedupKey, payload } });
}
export async function sendMessage(userId: number, conversationId: number, body: Record<string, unknown>) {
  fields(body, ["clientMessageId", "body", "bookingId"]);
  const key = text(body.clientMessageId, 128); if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) fail(400, "INVALID_INPUT", "Provide a valid clientMessageId.");
  const content = text(body.body, 4000), normalizedHash = hash(normalizeMessage(content));
  const bookingId = body.bookingId === undefined ? null : integer(body.bookingId);
  const requestHash = hash(JSON.stringify({ conversationId, content, bookingId }));
  const decision = moderateText(content);
  if (decision.outcome === "REJECTED" && !decision.ruleCodes.includes("LINK_BLOCKED")) fail(422, "MESSAGE_REJECTED", "Message violates technical text limits.");
  return prisma.$transaction(async (tx) => {
    const c = await locked(tx, conversationId, userId);
    await member(tx, c.id, userId);
    const old = await tx.chatMessage.findUnique({ where: { senderId_clientMessageId: { senderId: userId, clientMessageId: key } } });
    if (old) {
      if (old.requestHash !== requestHash) fail(409, "KEY_REUSED", "This clientMessageId belongs to different message content.");
      return { message: messageDto(old), replayed: true };
    }
    await permitted(tx, c);
    if (bookingId) await bookingReference(tx, c, bookingId);
    await rate(tx, userId, "send", 20, 60);
    const duplicate = await tx.chatMessage.findFirst({ where: { senderId: userId, normalizedHash, createdAt: { gt: new Date(Date.now()-60000) } } });
    if (duplicate) fail(429, "DUPLICATE_CONTENT", "Repeated message content is temporarily limited. Retry the original message key after connection failure.");
    return deliver(tx,c,userId,key,content,bookingId,requestHash,normalizedHash,decision);
  });
}

async function deliver(tx: Tx, c: Awaited<ReturnType<typeof member>>, userId: number, key: string,
  content: string, bookingId: number | null, requestHash: string, normalizedHash: string, decision: ReturnType<typeof moderateText>) {
    // Keep a private receipt and immutable evidence even when delivery is denied.
    const sequence = c.version + 1;
    const delivered = decision.outcome === "ALLOWED" || decision.outcome === "FLAGGED";
    await tx.conversation.update({ where: { id: c.id }, data: {
      version: sequence, ...(delivered ? { lastActivityAt: new Date() } : {}),
    } });
    const m = await tx.chatMessage.create({ data: { conversationId: c.id, senderId: userId, clientMessageId: key, requestHash, contentHash: hash(content), normalizedHash, body: content, sequence, updatedSequence: sequence, deliverySequence: delivered ? sequence : null, status: decision.outcome, categories: decision.categories, ruleCodes: decision.ruleCodes, policyVersion: CHAT_POLICY_VERSION, bookingId } });
    if (decision.outcome !== "ALLOWED") await tx.chatModerationCase.create({ data: { conversationId: c.id, messageId: m.id, targetUserId: userId, kind: "SYSTEM", category: decision.categories[0], evidence: await evidence(tx, c.id, m.id), dedupKey: `system:${m.id}` } });
    await enqueueAnalysis(tx, m.id, c.id, sequence, c.listing.title);
    if (delivered) await event(tx, "MESSAGE_VISIBLE", `message:${m.id}:visible`, { conversationId: c.id, messageId: m.id, deliverySequence: sequence });
    return { message: messageDto(m), replayed: false };
}

// One transaction for the booking, immutable answer and normal unread chat receipt.
export async function changeHandoff(userId: number, token: string, id: number, body: Record<string, unknown>) {
  return prisma.$transaction(async tx => {
    if (!primaryStagingService(process.env) || !await verifiedStagingWorkspace(tx)) fail(404,"NOT_FOUND","Handoff unavailable.");
    const c = await member(tx,id,userId);
    await permitted(tx,c);
    const receipt = await recordHandoff(tx,token,userId,c,body);
    if (receipt) {
      // The database writer now holds the booking, user and conversation locks.
      const fresh = await member(tx,id,userId);
      await permitted(tx,fresh);
      await rate(tx,userId,"handoff",12,60);
      const { content, bookingId } = receipt;
      const decision = moderateText(content);
      if (decision.outcome !== "ALLOWED") fail(409,"HANDOFF_RECEIPT","Unable to send the handoff notice.");
      await deliver(tx,fresh,userId,randomUUID(),content,bookingId,
        hash(JSON.stringify({conversationId:id,content,bookingId})),hash(normalizeMessage(content)),decision);
    }
    return { ok:true };
  });
}
async function readHistory(userId: number, conversationId: number, limit: number, after?: number, before?: number, includeHandoffs = false) {
  return prisma.$transaction(async (tx) => {
    const c = await member(tx, conversationId, userId);
    if (after !== undefined && after > c.version) fail(400, "INVALID_CURSOR", "Cursor is ahead of this conversation.");
    const rows = await tx.chatMessage.findMany({ where: { conversationId, ...visible(userId), ...(after !== undefined ? { updatedSequence: { gt: after } } : before !== undefined ? { sequence: { lt: before } } : {}) }, orderBy: after !== undefined ? { updatedSequence: "asc" } : { sequence: "desc" }, take: limit+1 });
    const more = rows.length > limit; const items = rows.slice(0,limit);
    const own = c.participants.find((p) => p.userId === userId)!, other = c.participants.find((p) => p.userId !== userId)!;
    const unreadCount = await tx.chatMessage.count({ where: { conversationId, senderId: { not: userId }, status: { in: ["ALLOWED", "FLAGGED"] }, deliverySequence: { gt: own.lastReadSequence } } });
    const blocks = await tx.userBlock.findMany({ where: { OR: [{ blockerId: c.ownerId, blockedId: c.borrowerId }, { blockerId: c.borrowerId, blockedId: c.ownerId }] }, select: { blockerId: true } });
    const handoffs = includeHandoffs && !blocks.length && contactEnabled(c) && primaryStagingService(process.env) &&
      await verifiedStagingWorkspace(tx) ? await handoffPanel(tx,c) : undefined;
    return { conversation: { id: c.id, handoffs, lastActivityAt: c.lastActivityAt.toISOString(), listing: c.listing, owner: { id: c.ownerId, name: c.owner.name }, borrower: { id: c.borrowerId, name: c.borrower.name }, lastReadSequence: own.lastReadSequence, otherReadSequence: other.lastReadSequence, unreadCount, blockedByMe: blocks.some((b) => b.blockerId === userId), contactRestricted: blocks.length > 0 || !contactEnabled(c) }, messages: (after === undefined ? items.reverse() : items).map(messageDto), cursor: after !== undefined && more ? items[items.length-1].updatedSequence : c.version, nextBefore: after === undefined && more ? Math.min(...items.map((m) => m.sequence)) : null, hasMore: more };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
// Resolve only authorized, unrestricted peers and batch the whole inbox.
async function peerBadges(userId: number, rows: { owner: { id: number }; borrower: { id: number }; contactRestricted: boolean }[]) {
  const peers = rows.map(c => c.contactRestricted ? null :
    c.owner.id === userId ? c.borrower.id : c.borrower.id === userId ? c.owner.id : null);
  const badges = await memberBadges(peers.filter(id => id !== null));
  return peers.map(id => id === null ? undefined : badges.get(id));
}

export async function history(...args: Parameters<typeof readHistory>) {
  const result = await readHistory(...args);
  const [peerBadge] = await peerBadges(args[0], [result.conversation]);
  return { ...result, conversation: { ...result.conversation, peerBadge } };
}

export async function inbox(userId: number, limit: number, before?: string) {
  let boundary: {lastActivityAt: Date; id: number} | undefined;
  if (before !== undefined) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(\d+)$/.exec(before);
    if (!match || !Number.isFinite(Date.parse(match[1]))) fail(400,"INVALID_CURSOR","Invalid inbox activity cursor.");
    boundary = {lastActivityAt: new Date(match[1]), id: integer(match[2])};
  }
  const rows = await prisma.conversation.findMany({ where: { OR: [{ ownerId: userId }, { borrowerId: userId }], ...(boundary ? { AND: [{ OR: [{lastActivityAt: {lt: boundary.lastActivityAt}}, {lastActivityAt: boundary.lastActivityAt, id: {lt: boundary.id}}] }] } : {}) }, orderBy: [{ lastActivityAt: "desc" }, {id: "desc"}], take: limit+1, select: { id: true, lastActivityAt: true } });
  const conversations = await Promise.all(rows.slice(0,limit).map(async ({ id }) => { const h = await readHistory(userId,id,1); return { ...h.conversation, latestMessage: h.messages[0] ?? null }; }));
  const notices = await prisma.chatWarning.findMany({ where: { userId }, orderBy: { id: "desc" }, take: 10, select: { id: true, reason: true, createdAt: true, moderationCase: { select: { id: true, appeal: { select: { decision: true } } } } } });
  const { cases, nextBefore: nextCaseBefore } = await ownCases(userId, 20);
  const badges = await peerBadges(userId, conversations);
  return { conversations: conversations.map((c, i) => ({ ...c, peerBadge: badges[i] })), notices: notices.map((n) => ({ id: n.id, caseId: n.moderationCase.id, reason: n.reason, corrected: n.moderationCase.appeal?.decision === "CORRECT", createdAt: n.createdAt })), cases, nextCaseBefore, nextBefore: rows.length > limit ? `${rows[limit-1].lastActivityAt.toISOString()}_${rows[limit-1].id}` : null, retention: retentionSettings() };
}
export async function markRead(userId: number, id: number, body: Record<string, unknown>) {
  fields(body,["throughMessageId"]); const messageId = integer(body.throughMessageId);
  return prisma.$transaction(async (tx) => {
    await locked(tx,id,userId); await member(tx,id,userId);
    const m = await tx.chatMessage.findFirst({ where: { id: messageId, conversationId: id, status: { in: ["ALLOWED", "FLAGGED"] } } });
    if (!m?.deliverySequence) fail(400, "INVALID_CURSOR", "Read cursor must reference a delivered message in this conversation.");
    await tx.conversationParticipant.updateMany({ where: { conversationId: id, userId, lastReadSequence: { lt: m.deliverySequence } }, data: { lastReadSequence: m.deliverySequence } });
    return { saved: true };
  });
}
export async function blockContact(userId: number, id: number, body: Record<string, unknown>) {
  fields(body,["blocked"]); if (typeof body.blocked !== "boolean") fail(400,"INVALID_INPUT","blocked must be a boolean.");
  return prisma.$transaction(async (tx) => {
    const c = await locked(tx,id,userId); await member(tx,id,userId); const other = userId === c.ownerId ? c.borrowerId : c.ownerId;
    if (body.blocked) await tx.userBlock.upsert({ where: { blockerId_blockedId: { blockerId: userId, blockedId: other } }, create: { blockerId: userId, blockedId: other }, update: {} });
    else await tx.userBlock.deleteMany({ where: { blockerId: userId, blockedId: other } });
    return { blocked: body.blocked, bookingStateChanged: false, supportUrl: "/customer-service" };
  });
}
export async function reportContact(userId: number, id: number, body: Record<string, unknown>) {
  fields(body,["messageId","reason"]); const reason = explanation(body.reason,1000), messageId = body.messageId === undefined ? null : integer(body.messageId);
  return prisma.$transaction(async (tx) => {
    const c = await locked(tx,id,userId); await member(tx,id,userId);
    if (messageId) { const m = await tx.chatMessage.findFirst({ where: { id: messageId, conversationId: id, senderId: { not: userId }, status: { in: ["ALLOWED","FLAGGED"] } } }); if (!m) fail(404,"NOT_FOUND","Reportable message not found."); }
    const dedupKey = `report:${userId}:${id}:${messageId ?? `conversation:${Math.floor(Date.now()/86400000)}`}`;
    const old = await tx.messageReport.findUnique({ where: { dedupKey } }); if (old) return { caseId: old.caseId, replayed: true };
    await rate(tx,userId,"report",5,86400);
    const record = await tx.chatModerationCase.create({ data: { conversationId: id, messageId, targetUserId: userId === c.ownerId ? c.borrowerId : c.ownerId, reporterId: userId, kind: "REPORT", category: "USER_REPORT", reportReason: reason, evidence: await evidence(tx,id,messageId ?? undefined) } });
    await tx.messageReport.create({ data: { conversationId: id, messageId, reporterId: userId, caseId: record.id, dedupKey } });
    return { caseId: record.id, replayed: false };
  });
}
export async function coordination(userId: number, id: number, body: Record<string, unknown>) {
  fields(body,["bookingId"]); const bookingId = integer(body.bookingId);
  return prisma.$transaction(async (tx) => {
    const c = await locked(tx,id,userId); await member(tx,id,userId); const b = await bookingReference(tx,c,bookingId);
    if (!["CONFIRMED","HANDOFF_PENDING","IN_USE","RETURN_PENDING","INSPECTION","DISPUTED"].includes(b.status)) fail(409,"NO_ACTIVE_OBLIGATION","No active rental obligation for this booking.");
    const dedupKey = `coordination:${bookingId}:${userId}:${Math.floor(Date.now()/86400000)}`;
    let record = await tx.chatModerationCase.findUnique({ where: { dedupKey } });
    if (!record) {
      await rate(tx,userId,"coordination",3,86400);
      // A listing thread may cover multiple rentals. Share only delivered messages
      // explicitly linked to this verified booking, within the case evidence limit.
      const messages = await tx.chatMessage.findMany({
        where: { conversationId: id, bookingId, status: { in: ["ALLOWED", "FLAGGED"] }, deliverySequence: { not: null } },
        orderBy: { deliverySequence: "desc" }, take: 5,
        select: { id: true, contentHash: true },
      });
      record = await tx.chatModerationCase.create({ data: {
        conversationId: id, targetUserId: userId, reporterId: userId, kind: "COORDINATION", category: "RENTAL_SUPPORT",
        evidence: { bookingId, capturedAt: new Date().toISOString(), messages }, dedupKey,
      } });
      await event(tx,"COORDINATION_REQUEST",dedupKey,{ caseId: record.id, bookingId });
    }
    return { caseId: record.id, bookingUrl: `/bookings/${bookingId}`, supportUrl: "/customer-service", message: "Coordination request recorded for review. Existing return, inspection and dispute controls remain available. No booking state changed." };
  });
}
export async function appeal(userId: number, caseId: number, body: Record<string, unknown>) {
  fields(body,["reason"]); const reason = explanation(body.reason,1000);
  return prisma.$transaction(async (tx) => {
    const original = await tx.chatModerationCase.findUnique({ where: { id: caseId } });
    if (!original || ![original.targetUserId,original.reporterId].includes(userId)) fail(404,"NOT_FOUND","Case not found.");
    await locked(tx,original.conversationId,userId);
    if (original.status !== "DECIDED" || original.kind === "APPEAL") fail(409,"APPEAL_UNAVAILABLE","Only a decided original case can receive an appeal.");
    const old = await tx.chatModerationCase.findUnique({ where: { parentId: caseId } }); if (old) return { caseId: old.id, replayed: true };
    await rate(tx,userId,"appeal",5,86400);
    const record = await tx.chatModerationCase.create({ data: { conversationId: original.conversationId, messageId: original.messageId, targetUserId: original.targetUserId, reporterId: userId, kind: "APPEAL", category: original.category, reportReason: reason, evidence: original.evidence as Prisma.InputJsonValue, parentId: caseId } });
    return { caseId: record.id, replayed: false };
  });
}
export { locked, evidence, permitted, event, hash, messageDto };
export async function ownCases(userId:number,limit:number,before?:number) {
  const rows=await prisma.chatModerationCase.findMany({where:{OR:[{targetUserId:userId},{reporterId:userId}],...(before?{id:{lt:before}}:{})},orderBy:{id:"desc"},take:limit+1,select:{id:true,conversationId:true,kind:true,status:true,decision:true,decisionReason:true,parentId:true}});
  return {cases:rows.slice(0,limit),nextBefore:rows.length>limit?rows[limit-1].id:null};
}
