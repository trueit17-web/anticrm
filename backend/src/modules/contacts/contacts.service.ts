import { ContactStatus, OptionField, Prisma, Role } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { createAppeal } from "../appeals/appeals.service";
import { getDefaultOptionValue } from "../select-options/select-options.service";
import { ParsedContact } from "../../utils/parseContactsFile";
import { normalizeJsDateString } from "../../utils/normalizeDate";
import {
  CALL_WINDOWS,
  isGroupOpen,
  openGroups,
  REGION_RULE_VERSION,
  resolveRegion,
  timeGroupForRegion,
  TimeGroup,
} from "../../utils/callWindows";
import {
  codesOfOperator,
  contactOperators,
  detectMobileOperator,
  hasRemovedNumber,
  REMOVED_CODES,
  REMOVED_OPERATOR,
  REMOVED_OPERATOR_NAMES,
  separatePhones,
  stripRemovedOperator,
} from "../../utils/mobileOperator";
import { contactDeposits, DEPOSIT_COLUMNS, DEPOSIT_RULE_VERSION, DepositKind } from "../../utils/deposits";
import { isExcludedRegion } from "../../utils/addressRegion";
import { formatName } from "../../utils/formatName";
import { pickRegion, regionKey } from "./regionWeights";
import ExcelJS from "exceljs";
import { normalizePhone } from "../../utils/normalizePhone";

const batchInclude = {
  uploadedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.ContactBatchInclude;

const contactInclude = {
  claimedBy: { select: { id: true, fullName: true } },
  batch: { select: { fileName: true } },
} satisfies Prisma.ContactInclude;

export type ContactBatchWithUploader = Prisma.ContactBatchGetPayload<{ include: typeof batchInclude }>;

export interface CreateBatchResult {
  // null when nothing new was added (every number was a duplicate) — no empty
  // batch is created in that case, so re-uploading the same base doesn't
  // litter "Загруженные базы" with zero-contact entries.
  batch: ContactBatchWithUploader | null;
  parsed: number; // rows the file parser produced
  added: number; // contacts actually inserted
  duplicatesInFile: number; // dropped: the same normalized number appeared earlier in this file
  alreadyInBranch: number; // dropped: that normalized number is already a contact in this branch
  excludedRegion: number; // dropped: Крым, ДНР/Донецк, Харьков
  excludedOperator: number; // dropped: main number on the removed carrier, or only removed numbers
}

export async function createBatch(
  branchId: number,
  uploadedById: number,
  fileName: string,
  rows: ParsedContact[],
  // A manager's own base: only they are served from it.
  ownerId: number | null = null
): Promise<CreateBatchResult> {
  const parsed = rows.length;

  // 1. Normalize every phone to E.164 and drop within-file duplicates,
  //    keeping the first occurrence (and its name/extraInfo).
  const seen = new Set<string>();
  const deduped: (ParsedContact & { phone: string })[] = [];
  let duplicatesInFile = 0;
  let excludedOperator = 0;
  for (const r of rows) {
    const raw = normalizePhone(r.phone);
    if (!raw) continue; // parser already drops empties, but be safe
    const kept = stripRemovedOperator(raw, r.extraInfo);
    if (!kept) {
      excludedOperator++;
      continue;
    }
    const { phone } = kept;
    if (seen.has(phone)) {
      duplicatesInFile++;
      continue;
    }
    seen.add(phone);
    deduped.push({ ...r, phone, extraInfo: kept.extraInfo ?? undefined });
  }

  // 2. Drop numbers that already exist anywhere in this branch's Прозвон, so
  //    a monthly re-upload doesn't re-queue people who were already called.
  //    (Matches only against numbers stored in the new normalized form —
  //    legacy un-normalized rows won't collide, which is acceptable.)
  const phones = deduped.map((r) => r.phone);
  const existing = phones.length
    ? await prisma.contact.findMany({
        where: { phone: { in: phones }, OR: [{ branchId }, { batch: { branchIds: { has: branchId } } }] },
        select: { phone: true },
      })
    : [];
  const existingSet = new Set(existing.map((e) => e.phone));
  const fresh = deduped.filter((r) => !existingSet.has(r.phone));
  const alreadyInBranch = deduped.length - fresh.length;
  // Parsing addresses takes a while on a large base — yield between chunks so
  // the server keeps answering everyone else.
  const toInsert: ((typeof fresh)[number] & ReturnType<typeof resolveRegion>)[] = [];
  for (const [i, r] of fresh.entries()) {
    if (i % 200 === 199) await new Promise((resolve) => setImmediate(resolve));
    const resolved = resolveRegion(r.extraInfo);
    if (!isExcludedRegion(resolved.region)) toInsert.push({ ...r, ...resolved });
  }
  const excludedRegion = fresh.length - toInsert.length;
  const added = toInsert.length;

  if (added === 0) {
    return { batch: null, parsed, added: 0, duplicatesInFile, alreadyInBranch, excludedRegion, excludedOperator };
  }

  // The first base in a branch goes straight into work; later ones wait
  // until an admin activates them (activateBatch).
  const hasActive = (await prisma.contactBatch.count({ where: { branchId, isActive: true, ownerId: null } })) > 0;
  const batch = await prisma.contactBatch.create({
    data: {
      branchId,
      branchIds: [branchId],
      uploadedById,
      fileName,
      totalCount: added,
      isActive: ownerId !== null || !hasActive,
      ownerId,
    },
  });
  await prisma.contact.createMany({
    data: toInsert.map((r) => ({
      branchId,
      batchId: batch.id,
      phone: r.phone,
      fullName: r.fullName ?? null,
      extraInfo: r.extraInfo ?? null,
      region: r.region,
      timeGroup: r.group,
      regionRule: REGION_RULE_VERSION,
      operators: contactOperators(r.phone, r.extraInfo),
      ...contactDeposits(r.extraInfo),
      depositRule: DEPOSIT_RULE_VERSION,
    })),
  });

  const withUploader = await prisma.contactBatch.findUnique({ where: { id: batch.id }, include: batchInclude });
  return { batch: withUploader, parsed, added, duplicatesInFile, alreadyInBranch, excludedRegion, excludedOperator };
}

// ownerId null = the shared bases the admins manage; a user id = that manager's own.
export async function listBatches(branchId: number, ownerId: number | null | Prisma.IntNullableFilter = null) {
  const batches = await prisma.contactBatch.findMany({
    where: { branchId, ownerId },
    include: batchInclude,
    orderBy: { createdAt: "desc" },
  });

  const grouped = await prisma.contact.groupBy({
    by: ["batchId", "status"],
    where: { batch: { branchId, ownerId } },
    _count: { _all: true },
  });

  const countsByBatch = new Map<number, Partial<Record<ContactStatus, number>>>();
  for (const g of grouped) {
    const counts = countsByBatch.get(g.batchId) ?? {};
    counts[g.status] = g._count._all;
    countsByBatch.set(g.batchId, counts);
  }

  return batches.map((b) => ({ ...b, counts: countsByBatch.get(b.id) ?? {} }));
}

// Shared with claimContact/claimNext below — a delete and a claim on the
// same batch must never interleave. Without this, deleteBatch could count
// zero active contacts, then a concurrent claim flips one to IN_PROGRESS,
// and the cascade delete removes it anyway — silently destroying a contact
// someone is actively working, the exact thing the active-contact check
// below exists to prevent.
const BATCH_LOCK_NAMESPACE = 0x42415443; // "BATC"

async function lockBatch(tx: Prisma.TransactionClient, batchId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BATCH_LOCK_NAMESPACE}::int, ${batchId}::int)`;
}

export type DeleteBatchResult =
  | { ok: true; archived: boolean; removed: number }
  | { ok: false; error: "not_found" };

// A batch with no worked contacts is deleted outright. Once someone has
// already called from it (any contact past NEW) it can't just vanish — its
// history feeds the statistics — so the still-queued contacts are removed and
// the batch is archived and taken off the call queue instead.
export async function deleteBatch(id: number, branchId: number, ownerId: number | null = null): Promise<DeleteBatchResult> {
  return prisma.$transaction(async (tx) => {
    await lockBatch(tx, id);
    const batch = await tx.contactBatch.findFirst({ where: { id, branchId, ownerId }, select: { id: true } });
    if (!batch) return { ok: false, error: "not_found" };

    const workedCount = await tx.contact.count({ where: { batchId: id, status: { not: ContactStatus.NEW } } });
    if (workedCount === 0) {
      const removed = await tx.contact.count({ where: { batchId: id } });
      await tx.contactBatch.delete({ where: { id } });
      return { ok: true, archived: false, removed };
    }

    const { count: removed } = await tx.contact.deleteMany({ where: { batchId: id, status: ContactStatus.NEW } });
    await tx.contactBatch.update({ where: { id }, data: { isActive: false, archivedAt: new Date() } });
    return { ok: true, archived: true, removed };
  });
}

// Bases a branch calls through: its own and those shared with it.
function availableBatch(branchId: number): Prisma.ContactBatchWhereInput {
  return { branchIds: { has: branchId }, ownerId: null };
}

// A manager's own bases: nobody else is served from them.
function ownBatch(branchId: number, userId: number): Prisma.ContactBatchWhereInput {
  return { branchIds: { has: branchId }, ownerId: userId };
}

// Which of the branch's bases this user is fed from. A user named on at least
// one active base gets the bases assigned to them plus the open ones marked
// includeAssigned; everyone else gets all the bases open to all.
async function sharedBatchScope(
  db: Prisma.TransactionClient,
  branchId: number,
  userId: number
): Promise<Prisma.ContactBatchWhereInput> {
  const assigned: Prisma.ContactBatchWhereInput = {
    ...availableBatch(branchId),
    restrictedToUsers: true,
    userIds: { has: userId },
  };
  const hasAssigned = (await db.contactBatch.count({ where: { ...assigned, isActive: true } })) > 0;
  const open = { ...availableBatch(branchId), restrictedToUsers: false };
  return hasAssigned ? { OR: [assigned, { ...open, includeAssigned: true }] } : open;
}

// Everything the user may see in lists: the shared bases and their own.
async function userBatchScope(
  db: Prisma.TransactionClient,
  branchId: number,
  userId: number
): Promise<Prisma.ContactBatchWhereInput> {
  return { OR: [await sharedBatchScope(db, branchId, userId), ownBatch(branchId, userId)] };
}

export async function getSharedMix(userId: number, db: Prisma.TransactionClient = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { sharedMix: true } });
  return user?.sharedMix ?? 100;
}

export async function getDepositThreshold(userId: number, db: Prisma.TransactionClient = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true, depositKind: true, depositMin: true } });
  // The threshold is a managers' setting — admins have no control to lift it.
  const kind = user?.role === Role.MANAGER && user.depositKind && user.depositKind in DEPOSIT_COLUMNS ? (user.depositKind as DepositKind) : null;
  return { kind, min: user?.depositMin ?? 0 };
}

export async function setDepositThreshold(userId: number, kind: DepositKind | null, min: number) {
  await prisma.user.update({ where: { id: userId }, data: { depositKind: kind, depositMin: min } });
}

export async function setSharedMix(userId: number, mix: number) {
  await prisma.user.update({ where: { id: userId }, data: { sharedMix: mix } });
}

// One shared queue per branch: contacts of all the active batches available to
// it are handed out (in turns, see nextInRotation). Switching batches on and off
// changes what the whole branch calls through; contacts already claimed from
// the previous batch stay with their managers until resolved.
// A region, or an address column in the flattened extraInfo.
const WITH_LOCATION: Prisma.ContactWhereInput = {
  OR: [
    { region: { not: null } },
    ...["адрес:", "адреса:", "адрес клиента:", "адреса клиента:", "address:"].map((label) => ({
      extraInfo: { contains: label, mode: "insensitive" as const },
    })),
  ],
};

interface QueueSettings {
  windowsEnabled: boolean;
  skipNoLocation: boolean;
}

async function getQueueSettings(branchId: number): Promise<QueueSettings> {
  const b = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { callWindowsEnabled: true, skipNoLocation: true },
  });
  return { windowsEnabled: b?.callWindowsEnabled ?? true, skipNoLocation: b?.skipNoLocation ?? false };
}

export async function setSkipNoLocation(branchId: number, skipNoLocation: boolean) {
  await prisma.branch.update({ where: { id: branchId }, data: { skipNoLocation } });
}

function visibleQueueWhere(
  batchScope: Prisma.ContactBatchWhereInput,
  { windowsEnabled, skipNoLocation }: QueueSettings
): Prisma.ContactWhereInput {
  return {
    status: ContactStatus.NEW,
    batch: { isActive: true, ...batchScope },
    // A contact released back into the queue may still carry such a number
    // until the next server start cleans it.
    NOT: [{ operators: { has: REMOVED_OPERATOR } }, ...REMOVED_CODES.map((code) => ({ phone: { startsWith: `+7${code}` } }))],
    // Only contacts whose region's call window is open right now (null =
    // not classified yet, treated as unrestricted) — unless the branch has
    // the automatic switching turned off.
    ...(windowsEnabled ? { OR: [{ timeGroup: { in: openGroups() } }, { timeGroup: null }] } : {}),
    ...(skipNoLocation ? { AND: [WITH_LOCATION] } : {}),
  };
}

export async function getCallWindowsEnabled(branchId: number): Promise<boolean> {
  const b = await prisma.branch.findUnique({ where: { id: branchId }, select: { callWindowsEnabled: true } });
  return b?.callWindowsEnabled ?? true;
}

export async function setCallWindowsEnabled(branchId: number, enabled: boolean) {
  await prisma.branch.update({ where: { id: branchId }, data: { callWindowsEnabled: enabled } });
}

// Which branches may call a base. `allowed` = the branches the acting user can
// manage; access given to any other branch is left as it was.
export async function setBatchBranches(id: number, branchId: number, branchIds: number[], allowed: number[]) {
  const batch = await prisma.contactBatch.findFirst({ where: { id, branchId, ownerId: null }, select: { branchIds: true } });
  if (!batch) return { ok: false as const, error: "not_found" as const };
  const next = [...new Set([...batch.branchIds.filter((b) => !allowed.includes(b)), ...branchIds.filter((b) => allowed.includes(b))])];
  if (next.length === 0) return { ok: false as const, error: "empty" as const };
  await prisma.contactBatch.update({ where: { id }, data: { branchIds: next } });
  return { ok: true as const };
}

// Either flips a base between "everyone" and "selected users" (both start from
// an empty list), or ticks one user on/off. `allowed` = the branches the acting
// user can manage; only their staff can be ticked.
export async function setBatchUsers(
  id: number,
  branchId: number,
  change: { restricted: boolean } | { userId: number; selected: boolean } | { includeAssigned: boolean },
  allowed: number[]
) {
  return prisma.$transaction(async (tx) => {
    await lockBatch(tx, id);
    const batch = await tx.contactBatch.findFirst({ where: { id, branchId, ownerId: null }, select: { userIds: true } });
    if (!batch) return { ok: false as const, error: "not_found" as const };
    if ("includeAssigned" in change) {
      await tx.contactBatch.update({ where: { id }, data: { includeAssigned: change.includeAssigned } });
      return { ok: true as const };
    }
    if ("restricted" in change) {
      await tx.contactBatch.update({ where: { id }, data: { restrictedToUsers: change.restricted, userIds: [] } });
      return { ok: true as const };
    }
    const assignable = (await listAssignableUsers(allowed)).some((u) => u.id === change.userId);
    if (!assignable) return { ok: false as const, error: "user" as const };
    const rest = batch.userIds.filter((u) => u !== change.userId);
    await tx.contactBatch.update({ where: { id }, data: { userIds: change.selected ? [...rest, change.userId] : rest } });
    return { ok: true as const };
  });
}

// Staff who can call in any of these branches (home branch or granted access).
// The branch's managers an admin can give a personal base to.
export async function listBranchManagers(branchId: number) {
  return prisma.user.findMany({
    where: { active: true, role: Role.MANAGER, OR: [{ branchId }, { branchAccess: { some: { branchId } } }] },
    select: { id: true, fullName: true, sharedMix: true },
    orderBy: { fullName: "asc" },
  });
}

// Personal bases an admin uploaded for managers. The ones managers uploaded
// themselves stay private.
export async function listGivenBatches(branchId: number) {
  const batches = (await listBatches(branchId, { not: null })).filter((b) => b.uploadedById !== b.ownerId);
  const owners = await prisma.user.findMany({
    where: { id: { in: batches.map((b) => b.ownerId!) } },
    select: { id: true, fullName: true },
  });
  const names = new Map(owners.map((u) => [u.id, u.fullName]));
  return batches.map((b) => ({ ...b, ownerName: names.get(b.ownerId!) ?? "удалённый пользователь" }));
}

export async function listAssignableUsers(branchIds: number[]) {
  const users = await prisma.user.findMany({
    where: {
      active: true,
      role: { in: [Role.MANAGER, Role.ADMIN, Role.SUPERADMIN] },
      OR: [
        { role: Role.SUPERADMIN },
        { branchId: { in: branchIds } },
        { branchAccess: { some: { branchId: { in: branchIds } } } },
      ],
    },
    select: { id: true, fullName: true, role: true, branchId: true, branchAccess: { select: { branchId: true } } },
    orderBy: { fullName: "asc" },
  });
  return users.map((u) => ({
    id: u.id,
    fullName: u.fullName,
    // null = any branch (SUPERADMIN).
    branchIds:
      u.role === Role.SUPERADMIN
        ? null
        : [...(u.branchId === null ? [] : [u.branchId]), ...u.branchAccess.map((a) => a.branchId)],
  }));
}

export type SetBatchActiveResult = { ok: true } | { ok: false; error: "not_found" | "archived" };

// Several bases can be active at once — each is switched on/off on its own.
export async function setBatchActive(
  id: number,
  branchId: number,
  active: boolean,
  ownerId: number | null = null
): Promise<SetBatchActiveResult> {
  const batch = await prisma.contactBatch.findFirst({ where: { id, branchId, ownerId }, select: { id: true, archivedAt: true } });
  if (!batch) return { ok: false, error: "not_found" };
  if (batch.archivedAt && active) return { ok: false, error: "archived" };
  await prisma.contactBatch.update({ where: { id }, data: { isActive: active } });
  return { ok: true };
}

// The page groups the whole queue by organization ИНН client-side, so it
// needs more than a page's worth at once. Capped to keep the payload bounded;
// the frontend flags when the queue is larger than the cap.
export const QUEUE_LIMIT = 3000;

export async function listQueue(branchId: number, userId: number) {
  const settings = await getQueueSettings(branchId);
  return prisma.contact.findMany({
    where: visibleQueueWhere(await userBatchScope(prisma, branchId, userId), settings),
    include: contactInclude,
    orderBy: { createdAt: "asc" },
    take: QUEUE_LIMIT,
  });
}

// Reopens one of the caller's own unresolved contacts in the call card
// (reminder → "open card"). Read-only: the claim and status stay as they are.
export function getOwnContact(id: number, branchId: number, userId: number) {
  return prisma.contact.findFirst({
    where: { id, branchId, claimedById: userId, status: { notIn: [ContactStatus.NEW, ContactStatus.REACHED] } },
    include: contactInclude,
  });
}

// «Отложить»: only an unfinished contact can be put aside.
export function postponeContact(id: number, branchId: number, userId: number) {
  return prisma.contact.updateMany({
    where: { id, branchId, claimedById: userId, status: { in: [ContactStatus.IN_PROGRESS, ContactStatus.CALLBACK] } },
    data: { postponedAt: new Date() },
  });
}

// Name, main phone or anything numeric in extraInfo (extra phones).
function contactMatch(query: string): Prisma.ContactWhereInput[] {
  let digits = query.replace(/\D/g, "");
  if (digits.length >= 4 && digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  const match: Prisma.ContactWhereInput[] = [];
  if (query) match.push({ fullName: { contains: query, mode: "insensitive" } });
  if (digits.length >= 3) match.push({ phone: { contains: digits } }, { extraInfo: { contains: digits } });
  return match;
}

// «Мои номера»: what this manager has called, by number or name. An empty
// query lists the latest ones.
export function searchOwnContacts(branchId: number, userId: number, query: string) {
  const match = contactMatch(query);
  return prisma.contact.findMany({
    where: { branchId, claimedById: userId, status: { not: ContactStatus.NEW }, ...(match.length ? { OR: match } : {}) },
    include: contactInclude,
    orderBy: { claimedAt: "desc" },
    take: 30,
  });
}

// Admins: find a contact in any uploaded base and see who it was handed to.
// Covers the branch's bases (managers' own too), the ones shared with it and
// what its staff worked. null = every branch (a superadmin who hasn't picked one).
export async function findContactHolders(branchId: number | null, query: string) {
  const scope: Prisma.ContactWhereInput =
    branchId === null ? {} : { OR: [{ branchId }, { batch: { branchId } }, { batch: { branchIds: { has: branchId } } }] };
  const contacts = await prisma.contact.findMany({
    where: { AND: [scope, { OR: contactMatch(query) }] },
    select: {
      id: true,
      fullName: true,
      phone: true,
      status: true,
      region: true,
      batch: { select: { fileName: true, ownerId: true, branchId: true, branch: { select: { name: true } } } },
      claims: { select: { userId: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 10 },
    },
    orderBy: { claimedAt: { sort: "desc", nulls: "last" } },
    take: 50,
  });
  const ids = [...new Set(contacts.flatMap((c) => c.claims.map((x) => x.userId)))];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } });
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  return contacts.map(({ batch, claims, ...c }) => ({
    ...c,
    fileName: batch.fileName,
    ownBase: batch.ownerId !== null,
    branchName: batch.branch.name,
    // Only the branch that uploaded the base may delete from it.
    canDelete: branchId === null || batch.branchId === branchId,
    claims: claims.map((x) => ({ fullName: names.get(x.userId) ?? "удалённый пользователь", at: x.createdAt })),
  }));
}

// Admins: removes one contact for good — with it go its history of hand-outs
// and its line in the statistics. A trubka made from it stays.
export async function deleteContact(id: number, branchId: number | null) {
  return prisma.$transaction(async (tx) => {
    const found = await tx.contact.findFirst({
      where: { id, ...(branchId === null ? {} : { batch: { branchId } }) },
      select: { batchId: true },
    });
    if (!found) return null;
    await lockBatch(tx, found.batchId);
    const contact = await tx.contact.delete({
      where: { id },
      select: { fullName: true, phone: true, status: true, batch: { select: { id: true, fileName: true, branchId: true } } },
    });
    await tx.contactBatch.update({ where: { id: found.batchId }, data: { totalCount: { decrement: 1 } } });
    return contact;
  });
}

// Admins: the contacts out with the branch's staff right now — handed out, not
// resolved and not put aside. Latest first. null = every branch (a superadmin
// who hasn't picked one).
export async function listActiveCalls(branchId: number | null) {
  const contacts = await prisma.contact.findMany({
    where: {
      ...(branchId === null ? {} : { branchId }),
      status: ContactStatus.IN_PROGRESS,
      postponedAt: null,
      claimedById: { not: null },
      claimedAt: { not: null },
    },
    select: {
      id: true,
      fullName: true,
      phone: true,
      claimedAt: true,
      claimedById: true,
      branch: { select: { name: true } },
      batch: { select: { fileName: true, ownerId: true } },
    },
    orderBy: { claimedAt: "desc" },
    take: 200,
  });
  const users = await prisma.user.findMany({
    where: { id: { in: contacts.map((c) => c.claimedById!) } },
    select: { id: true, fullName: true },
  });
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  return contacts.map(({ batch, branch, claimedById, ...c }) => ({
    ...c,
    branchName: branch.name,
    manager: names.get(claimedById!) ?? "удалённый пользователь",
    fileName: batch.fileName,
    ownBase: batch.ownerId !== null,
  }));
}

export function listMine(branchId: number, userId: number) {
  return prisma.contact.findMany({
    where: {
      branchId,
      claimedById: userId,
      status: { in: [ContactStatus.IN_PROGRESS, ContactStatus.CALLBACK] },
    },
    include: contactInclude,
    orderBy: { claimedAt: "asc" },
  });
}

// Must apply the same visibility rule as the queue listing — otherwise a
// manager could claim straight off another manager's private batch by ID,
// bypassing the filter that keeps it out of their /contacts/queue view.
// Takes the same batch lock deleteBatch does, so a claim can't land in the
// gap between deleteBatch's active-contact check and its actual delete.
export async function claimContact(id: number, branchId: number, userId: number, client: string | null) {
  const settings = await getQueueSettings(branchId);
  return prisma.$transaction(async (tx) => {
    const target = await tx.contact.findFirst({ where: { id, batch: availableBatch(branchId) }, select: { batchId: true } });
    if (!target) return null;
    await lockBatch(tx, target.batchId);

    const result = await tx.contact.updateMany({
      where: { id, ...visibleQueueWhere(await userBatchScope(tx, branchId, userId), settings) },
      data: { status: ContactStatus.IN_PROGRESS, branchId, claimedById: userId, claimedClient: client, claimedAt: new Date() },
    });
    if (result.count === 0) return null;
    await tx.contactClaim.create({ data: { contactId: id, userId } });
    return tx.contact.findUnique({ where: { id }, include: contactInclude });
  });
}

// Shared with claimNext below — serializes concurrent claim-next calls from
// the same user (e.g. React StrictMode's double mount-effect in dev, or a
// retried request) so they can't both see "no active contact yet" and each
// claim one, leaving the manager holding two IN_PROGRESS contacts from a
// single visual "Звонить!" click.
const USER_CLAIM_LOCK_NAMESPACE = 0x434c4149; // "CLAI"

async function lockUserClaim(tx: Prisma.TransactionClient, userId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USER_CLAIM_LOCK_NAMESPACE}::int, ${userId}::int)`;
}

// Takes turns between the active bases, so they're all worked at once rather
// than one after another: the base that has waited longest since its last claim
// goes next (never-claimed first, then the older upload). Only bases that have
// something callable right now take part. Inside a base the contact is drawn at
// random, so places and ages come mixed rather than in the file's order.
async function nextInRotation(tx: Prisma.TransactionClient, where: Prisma.ContactWhereInput) {
  const eligible = await tx.contact.groupBy({ by: ["batchId"], where });
  if (eligible.length === 0) return null;
  const batchIds = eligible.map((e) => e.batchId);
  const claims = await tx.contact.groupBy({
    by: ["batchId"],
    where: { batchId: { in: batchIds } },
    _max: { claimedAt: true },
  });
  const lastClaim = new Map(claims.map((c) => [c.batchId, c._max.claimedAt?.getTime() ?? 0]));
  const batchId = batchIds.sort((a, b) => (lastClaim.get(a) ?? 0) - (lastClaim.get(b) ?? 0) || a - b)[0];
  const inBatch: Prisma.ContactWhereInput = { AND: [where, { batchId }] };
  const skip = Math.floor(Math.random() * (await tx.contact.count({ where: inBatch })));
  // Falls back to the first one if others took the tail since the count.
  return (
    (await tx.contact.findFirst({ where: inBatch, orderBy: { id: "asc" }, skip })) ??
    tx.contact.findFirst({ where: inBatch, orderBy: { id: "asc" } })
  );
}

export async function getCallOperators(userId: number, db: Prisma.TransactionClient = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { callOperators: true } });
  return user?.callOperators ?? [];
}

export async function setCallOperators(userId: number, operators: string[]) {
  await prisma.user.update({ where: { id: userId }, data: { callOperators: operators } });
}

// Reads the deposits of contacts stored before the current rule.
export async function backfillContactDeposits() {
  for (;;) {
    const rows = await prisma.contact.findMany({
      where: { depositRule: { lt: DEPOSIT_RULE_VERSION } },
      select: { id: true, extraInfo: true },
      take: 2000,
    });
    if (rows.length === 0) return;
    const none: number[] = [];
    for (const r of rows) {
      const found = contactDeposits(r.extraInfo);
      if (Object.values(found).every((v) => v === null)) none.push(r.id);
      else await prisma.contact.update({ where: { id: r.id }, data: { ...found, depositRule: DEPOSIT_RULE_VERSION } });
    }
    await prisma.contact.updateMany({ where: { id: { in: none } }, data: { depositRule: DEPOSIT_RULE_VERSION } });
  }
}

// Separates numbers written together in contacts still waiting in a queue.
export async function separateQueuedPhones(only: Prisma.ContactWhereInput = {}) {
  let separated = 0;
  let after = 0;
  for (;;) {
    const rows = await prisma.contact.findMany({
      where: { AND: [only, { id: { gt: after }, status: ContactStatus.NEW }] },
      select: { id: true, phone: true, extraInfo: true },
      orderBy: { id: "asc" },
      take: 2000,
    });
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;
    for (const r of rows) {
      const split = separatePhones(r.phone, r.extraInfo);
      if (!split) continue;
      const { count } = await prisma.contact.updateMany({
        where: { id: r.id, status: ContactStatus.NEW },
        data: { ...split, operators: contactOperators(split.phone, split.extraInfo) },
      });
      separated += count;
    }
  }
  if (separated) console.log(`Separated phone numbers in ${separated} queued contacts`);
}

// Removes the excluded carrier and codes from contacts still waiting in a queue: deletes
// those with no other number, moves the rest to their other number. Contacts
// already called are left as they were.
export async function removeOperatorContacts(only: Prisma.ContactWhereInput = {}) {
  let removed = 0;
  let cleaned = 0;
  // The removed codes belong to МТС, so these two carriers cover every candidate.
  const operators = [REMOVED_OPERATOR, ...REMOVED_CODES.map((code) => detectMobileOperator(`+7${code}0000000`))];
  let after = 0;
  for (;;) {
    const rows = await prisma.contact.findMany({
      where: {
        AND: [
          only,
          {
            id: { gt: after },
            status: ContactStatus.NEW,
            OR: [
              { operators: { hasSome: operators } },
              ...REMOVED_OPERATOR_NAMES.map((name) => ({ extraInfo: { contains: name, mode: "insensitive" as const } })),
            ],
          },
        ],
      },
      select: { id: true, batchId: true, phone: true, extraInfo: true },
      orderBy: { id: "asc" },
      take: 2000,
    });
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;
    const gone = new Map<number, number[]>();
    for (const r of rows) {
      if (!hasRemovedNumber(r.phone, r.extraInfo)) continue;
      const kept = stripRemovedOperator(r.phone, r.extraInfo);
      if (kept) {
        const { count } = await prisma.contact.updateMany({
          where: { id: r.id, status: ContactStatus.NEW },
          data: { ...kept, operators: contactOperators(kept.phone, kept.extraInfo) },
        });
        cleaned += count;
      } else {
        gone.set(r.batchId, [...(gone.get(r.batchId) ?? []), r.id]);
      }
    }
    for (const [batchId, ids] of gone) {
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.contact.deleteMany({ where: { id: { in: ids }, status: ContactStatus.NEW } });
        await tx.contactBatch.update({ where: { id: batchId }, data: { totalCount: { decrement: count } } });
        removed += count;
      });
    }
  }
  if (removed || cleaned) {
    console.log(`Excluded numbers: removed ${removed} queued contacts, dropped the number from ${cleaned}`);
  }
}

// Fills Contact.operators for bases uploaded before the column existed.
export async function backfillContactOperators() {
  for (;;) {
    const rows = await prisma.contact.findMany({
      where: { operators: { isEmpty: true } },
      select: { id: true, phone: true, extraInfo: true },
      take: 2000,
    });
    if (rows.length === 0) return;
    const bySet = new Map<string, number[]>();
    for (const r of rows) {
      const key = contactOperators(r.phone, r.extraInfo).join("|");
      bySet.set(key, [...(bySet.get(key) ?? []), r.id]);
    }
    for (const [key, ids] of bySet) {
      await prisma.contact.updateMany({ where: { id: { in: ids } }, data: { operators: key.split("|") } });
    }
  }
}

// Powers the "Звонить!" button — grabs the next unclaimed contact instead
// of making the manager pick one from a list. A handful of retries absorbs
// the race where two managers hit the button at the same instant; each
// retry just moves on to the next still-NEW contact.
//
// Idempotent by design: if the caller already has an unresolved contact
// (IN_PROGRESS or CALLBACK) — from a previous claim-next that was closed
// without an outcome, or from manually claiming off the queue list —
// that's returned as-is instead of claiming another one on top of it.
// Repeatedly opening/closing the card without resolving anything can no
// longer gradually drain the whole shared queue into one manager's pile.
// A contact left unfinished in a browser that hasn't come back for this long is
// picked up by the user's other browser, so it can't get stuck.
const ABANDONED_CLAIM_MS = 12 * 60 * 60 * 1000;

export async function claimNext(branchId: number, userId: number, client: string | null) {
  const settings = await getQueueSettings(branchId);
  return prisma.$transaction(async (tx) => {
    await lockUserClaim(tx, userId);

    const current = await tx.contact.findFirst({
      where: {
        branchId,
        claimedById: userId,
        postponedAt: null,
        AND: client
          ? [{ OR: [{ claimedClient: client }, { claimedClient: null }, { claimedAt: { lt: new Date(Date.now() - ABANDONED_CLAIM_MS) } }] }]
          : [],
        // A CALLBACK contact only comes back once its reminder time is due;
        // until then the manager keeps working the queue.
        OR: [
          { status: ContactStatus.IN_PROGRESS },
          { status: ContactStatus.CALLBACK, OR: [{ callbackAt: null }, { callbackAt: { lte: new Date() } }] },
        ],
      },
      include: contactInclude,
      orderBy: { claimedAt: "asc" },
    });
    if (current) {
      if (client && current.claimedClient !== client) {
        await tx.contact.update({ where: { id: current.id }, data: { claimedClient: client } });
      }
      return current;
    }

    const shared = await sharedBatchScope(tx, branchId, userId);
    const own = ownBatch(branchId, userId);
    const mix = await getSharedMix(userId, tx);
    // Only the carriers switched on, judged by the main number; none stored = all.
    const operators = await getCallOperators(userId, tx);
    const onOperators = operators
      .flatMap(codesOfOperator)
      .map((code) => ({ phone: { startsWith: `+7${code}` } }));
    const deposit = await getDepositThreshold(userId, tx);
    const pick = async (scope: Prisma.ContactBatchWhereInput) => {
      const inQueue = visibleQueueWhere(scope, settings);
      // A contact without that deposit in its base doesn't pass a threshold.
      const withDeposit: Prisma.ContactWhereInput = deposit.kind
        ? { AND: [inQueue, { [DEPOSIT_COLUMNS[deposit.kind]]: { gte: deposit.min } }] }
        : inQueue;
      const visible: Prisma.ContactWhereInput = onOperators.length ? { AND: [withDeposit, { OR: onOperators }] } : withDeposit;
      return nextInRotation(tx, await pickRegion(tx, branchId, visible));
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      // «Миксовать»: 100 = only the shared bases, 0 = only the own ones; in
      // between the draw lands on the shared ones with that chance, and the
      // other kind fills in when the drawn one has nothing left to give.
      let next;
      if (mix >= 100) next = await pick(shared);
      else if (mix <= 0) next = await pick(own);
      else {
        const order = Math.random() * 100 < mix ? [shared, own] : [own, shared];
        next = (await pick(order[0])) ?? (await pick(order[1]));
      }
      if (!next) return null;
      await lockBatch(tx, next.batchId);

      const result = await tx.contact.updateMany({
        where: { id: next.id, status: ContactStatus.NEW },
        data: { status: ContactStatus.IN_PROGRESS, branchId, claimedById: userId, claimedClient: client, claimedAt: new Date() },
      });
      if (result.count > 0) {
        await tx.contactClaim.create({ data: { contactId: next.id, userId } });
        return tx.contact.findUnique({ where: { id: next.id }, include: contactInclude });
      }
      // Someone else claimed `next` between the read and the write — retry.
    }
    return null;
  });
}

// Mirrors the frontend's frontend/src/lib/contactExtraInfo.ts label list —
// pulls just the birth date back out of the flattened extraInfo string so
// "В трубки" can save "ФИО, ДР" without the rest of the uploaded columns.
const BIRTH_DATE_LABELS = ["дата рождения", "день рождения", "др", "birth date", "birthday"];

function extractBirthDate(extraInfo: string | null): string | null {
  if (!extraInfo) return null;
  for (const part of extraInfo.split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) continue;
    const label = part.slice(0, sep).trim().toLowerCase();
    if (BIRTH_DATE_LABELS.includes(label)) {
      return normalizeJsDateString(part.slice(sep + 1).trim());
    }
  }
  return null;
}

// Appends the DaData lookup results the call card already fetched (org
// name + director's ФИО) onto the contact's extraInfo, so they persist on
// the "Доп. инфа из базы прозвона" block on the resulting trubka even
// after the call card itself is gone.
function appendDadataInfo(extraInfo: string | null, orgName?: string, managerName?: string): string | null {
  const additions: string[] = [];
  if (orgName?.trim()) additions.push(`Организация (Dadata): ${orgName.trim()}`);
  if (managerName?.trim()) additions.push(`Руководитель (Dadata): ${managerName.trim()}`);
  if (additions.length === 0) return extraInfo;
  return [extraInfo, ...additions].filter(Boolean).join("; ");
}

const OUTCOME_STATUSES: ContactStatus[] = [
  ContactStatus.NOT_REACHED,
  ContactStatus.DECLINED,
  ContactStatus.CALLBACK,
  ContactStatus.ANSWERING_MACHINE,
  ContactStatus.NOT_PUSHED,
  ContactStatus.SKIP_ON_CODE,
  ContactStatus.LEP,
  ContactStatus.SKIP_IMMEDIATE,
  ContactStatus.OPER,
  ContactStatus.WRONG_PERSON,
  ContactStatus.REGION,
];

// A result can be set, or changed later from «Мои номера», on anything the
// manager has taken — except a contact that already became a trubka.
function canRecordResult(status: ContactStatus): boolean {
  return status !== ContactStatus.NEW && status !== ContactStatus.REACHED;
}

// Serializes concurrent setOutcome/convertToAppeal calls on the same
// contact: without this, two nearly-simultaneous requests (e.g. a double
// click, or a retried request) can both read the contact while it's still
// IN_PROGRESS and both proceed — for convertToAppeal that meant two Appeal
// rows for one contact. The lock is held for the rest of the transaction, so
// whichever request runs second sees the already-updated status.
const CONTACT_LOCK_NAMESPACE = 0x434f4e54; // "CONT"

async function lockContact(tx: Prisma.TransactionClient, contactId: number) {
  // pg_advisory_xact_lock returns void — $queryRaw can't deserialize that,
  // so this must be $executeRaw (no result set expected).
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONTACT_LOCK_NAMESPACE}::int, ${contactId}::int)`;
}

export async function setOutcome(
  id: number,
  branchId: number,
  userId: number,
  canActOnAnyContact: boolean,
  status: ContactStatus,
  resultNote: string | null,
  callbackAt: Date | null = null
) {
  if (!OUTCOME_STATUSES.includes(status)) return { error: "invalid_status" as const };

  return prisma.$transaction(async (tx) => {
    await lockContact(tx, id);
    const where: Prisma.ContactWhereInput = canActOnAnyContact
      ? { id, branchId }
      : { id, branchId, claimedById: userId };
    const contact = await tx.contact.findFirst({ where });
    if (!contact) return { error: "not_found" as const };
    if (!canRecordResult(contact.status)) {
      return { error: "already_finished" as const };
    }

    const updated = await tx.contact.update({
      where: { id },
      data: { status, resultNote, callbackAt: status === ContactStatus.CALLBACK ? callbackAt : null, postponedAt: null },
      include: contactInclude,
    });
    return { contact: updated };
  });
}

// Moscow has had no clock changes since 2014, so a fixed offset holds.
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// The latest 00:00 by Moscow time that has already passed.
export function lastMidnight(now = Date.now()): Date {
  return new Date(Math.floor((now + MSK_OFFSET_MS) / DAY_MS) * DAY_MS - MSK_OFFSET_MS);
}

// At midnight the contacts handed out and left without a result go back to
// their base's queue. Callbacks and «Отложить» ones are the manager's own
// decision and stay. Also run at start-up, for a midnight the server slept through.
export async function releaseUnresolvedContacts(before = lastMidnight(), only: Prisma.ContactWhereInput = {}) {
  const where: Prisma.ContactWhereInput = {
    AND: [only, { status: ContactStatus.IN_PROGRESS, postponedAt: null, OR: [{ claimedAt: { lt: before } }, { claimedAt: null }] }],
  };
  const batches = await prisma.contactBatch.findMany({
    where: { contacts: { some: where } },
    select: { id: true, branchId: true, archivedAt: true },
  });
  let released = 0;
  for (const batch of batches) {
    await prisma.$transaction(async (tx) => {
      await lockBatch(tx, batch.id);
      const inBatch: Prisma.ContactWhereInput = { AND: [where, { batchId: batch.id }] };
      // Out of an archived base nobody will call it — don't keep it.
      if (batch.archivedAt) {
        const { count } = await tx.contact.deleteMany({ where: inBatch });
        await tx.contactBatch.update({ where: { id: batch.id }, data: { totalCount: { decrement: count } } });
        released += count;
        return;
      }
      const { count } = await tx.contact.updateMany({
        where: inBatch,
        data: { status: ContactStatus.NEW, branchId: batch.branchId, claimedById: null, claimedClient: null, claimedAt: null },
      });
      released += count;
    });
  }
  if (released) console.log(`Midnight release: ${released} unresolved contacts returned to the queue`);
  return released;
}

// Returns a contact the caller has claimed back to the shared queue —
// clears the claim so someone else can pick it up. The alternative to
// resolving it via setOutcome/convertToAppeal, for when the manager decides
// this one genuinely isn't theirs to work (wrong number, not who they
// expected, etc.) rather than just closing the call card and leaving it
// claimed indefinitely with no outcome recorded at all.
export async function releaseContact(id: number, branchId: number, userId: number, canActOnAnyContact: boolean) {
  return prisma.$transaction(async (tx) => {
    await lockContact(tx, id);
    const where: Prisma.ContactWhereInput = canActOnAnyContact
      ? { id, branchId }
      : { id, branchId, claimedById: userId };
    const contact = await tx.contact.findFirst({ where, include: { batch: { select: { branchId: true, archivedAt: true } } } });
    if (!contact) return { error: "not_found" as const };
    if (contact.status !== ContactStatus.IN_PROGRESS && contact.status !== ContactStatus.CALLBACK) {
      return { error: "already_finished" as const };
    }

    const updated = await tx.contact.update({
      where: { id },
      data: {
        status: ContactStatus.NEW,
        branchId: contact.batch.branchId,
        claimedById: null,
        claimedClient: null,
        claimedAt: null,
        callbackAt: null,
        postponedAt: null,
      },
      include: contactInclude,
    });
    // Released out of an archived base: nobody will call it, don't keep it.
    if (contact.batch.archivedAt) {
      await tx.contact.delete({ where: { id } });
      await tx.contactBatch.update({ where: { id: contact.batchId }, data: { totalCount: { decrement: 1 } } });
    }
    return { contact: updated };
  });
}

// ---------------------------------------------------------------------------
// Прозвон statistics — powers the "Прозвон" block on the Статистика page.
// ---------------------------------------------------------------------------

export interface ContactManagerStat {
  userId: number;
  fullName: string;
  reached: number;
  notReached: number;
  declined: number;
  callback: number;
  answeringMachine: number;
  notPushed: number;
  skipOnCode: number;
  lep: number;
  skipImmediate: number;
  oper: number;
  wrongPerson: number;
  region: number;
  // Every contact this manager took into work during the period, including
  // ones still IN_PROGRESS — sum of all dispositions plus in-progress.
  total: number;
}

export interface ContactRangeStats {
  // Live, branch-wide snapshot — independent of the selected period, so the
  // queue picture is always "right now" no matter what range is chosen.
  queueTotal: number;
  queueNew: number;
  queueInWork: number;
  // Scoped to the selected period, bucketed by claimedAt (when the manager
  // took the contact into work) — the only per-contact timestamp that marks
  // when the calling actually happened.
  reached: number;
  notReached: number;
  declined: number;
  callback: number;
  answeringMachine: number;
  notPushed: number;
  skipOnCode: number;
  lep: number;
  skipImmediate: number;
  oper: number;
  wrongPerson: number;
  region: number;
  // Contacts with a final disposition (everything except NEW/IN_PROGRESS/
  // CALLBACK, which aren't "done"). Denominator of the conversion rate.
  handled: number;
  byManager: ContactManagerStat[];
}

// `to` is exclusive (start of the day after the last day wanted), same
// convention as the appeals stats endpoint.
export async function getContactStatsForRange(
  branchId: number,
  from: Date,
  to: Date
): Promise<ContactRangeStats> {
  const rangeWhere: Prisma.ContactWhereInput = { branchId, claimedAt: { gte: from, lt: to } };

  const [statusGroups, managerGroups, liveGroups] = await Promise.all([
    prisma.contact.groupBy({ by: ["status"], where: rangeWhere, _count: { _all: true } }),
    prisma.contact.groupBy({ by: ["claimedById", "status"], where: rangeWhere, _count: { _all: true } }),
    prisma.contact.groupBy({
      by: ["status"],
      where: {
        OR: [
          { branchId, status: { not: ContactStatus.NEW } },
          { status: ContactStatus.NEW, batch: availableBatch(branchId) },
        ],
      },
      _count: { _all: true },
    }),
  ]);

  const rangeCount = (s: ContactStatus) => statusGroups.find((g) => g.status === s)?._count._all ?? 0;
  const reached = rangeCount(ContactStatus.REACHED);
  const notReached = rangeCount(ContactStatus.NOT_REACHED);
  const declined = rangeCount(ContactStatus.DECLINED);
  const callback = rangeCount(ContactStatus.CALLBACK);
  const answeringMachine = rangeCount(ContactStatus.ANSWERING_MACHINE);
  const notPushed = rangeCount(ContactStatus.NOT_PUSHED);
  const skipOnCode = rangeCount(ContactStatus.SKIP_ON_CODE);
  const lep = rangeCount(ContactStatus.LEP);
  const skipImmediate = rangeCount(ContactStatus.SKIP_IMMEDIATE);
  const oper = rangeCount(ContactStatus.OPER);
  const wrongPerson = rangeCount(ContactStatus.WRONG_PERSON);
  const region = rangeCount(ContactStatus.REGION);

  const liveCount = (s: ContactStatus) => liveGroups.find((g) => g.status === s)?._count._all ?? 0;
  const queueTotal = liveGroups.reduce((sum, g) => sum + g._count._all, 0);
  const queueNew = liveCount(ContactStatus.NEW);
  const queueInWork = liveCount(ContactStatus.IN_PROGRESS) + liveCount(ContactStatus.CALLBACK);

  // Only managers who took ≥1 contact into work during the period appear —
  // no zero-rows for the whole staff list (unlike По трубкам, where a full
  // leaderboard makes sense; here it would just be noise).
  const managerIds = [
    ...new Set(managerGroups.map((g) => g.claimedById).filter((id): id is number => id !== null)),
  ];
  const users = managerIds.length
    ? await prisma.user.findMany({ where: { id: { in: managerIds } }, select: { id: true, fullName: true } })
    : [];
  const nameById = new Map(users.map((u) => [u.id, u.fullName]));

  const statByManager = new Map<number, ContactManagerStat>();
  for (const g of managerGroups) {
    if (g.claimedById === null) continue;
    const stat =
      statByManager.get(g.claimedById) ??
      {
        userId: g.claimedById,
        fullName: nameById.get(g.claimedById) ?? "—",
        reached: 0,
        notReached: 0,
        declined: 0,
        callback: 0,
        answeringMachine: 0,
        notPushed: 0,
        skipOnCode: 0,
        lep: 0,
        skipImmediate: 0,
        oper: 0,
        wrongPerson: 0,
        region: 0,
        total: 0,
      };
    const c = g._count._all;
    if (g.status === ContactStatus.REACHED) stat.reached += c;
    else if (g.status === ContactStatus.NOT_REACHED) stat.notReached += c;
    else if (g.status === ContactStatus.DECLINED) stat.declined += c;
    else if (g.status === ContactStatus.CALLBACK) stat.callback += c;
    else if (g.status === ContactStatus.ANSWERING_MACHINE) stat.answeringMachine += c;
    else if (g.status === ContactStatus.NOT_PUSHED) stat.notPushed += c;
    else if (g.status === ContactStatus.SKIP_ON_CODE) stat.skipOnCode += c;
    else if (g.status === ContactStatus.LEP) stat.lep += c;
    else if (g.status === ContactStatus.SKIP_IMMEDIATE) stat.skipImmediate += c;
    else if (g.status === ContactStatus.OPER) stat.oper += c;
    else if (g.status === ContactStatus.WRONG_PERSON) stat.wrongPerson += c;
    else if (g.status === ContactStatus.REGION) stat.region += c;
    // IN_PROGRESS contacts claimed in the period count toward `total` only.
    stat.total += c;
    statByManager.set(g.claimedById, stat);
  }

  const byManager = [...statByManager.values()].sort(
    (a, b) => b.reached - a.reached || b.total - a.total
  );

  return {
    queueTotal,
    queueNew,
    queueInWork,
    reached,
    notReached,
    declined,
    callback,
    answeringMachine,
    notPushed,
    skipOnCode,
    lep,
    skipImmediate,
    oper,
    wrongPerson,
    region,
    handled: reached + notReached + declined + answeringMachine + notPushed + skipOnCode + lep + skipImmediate + oper + wrongPerson + region,
    byManager,
  };
}

export async function convertToAppeal(
  id: number,
  branchId: number,
  userId: number,
  canActOnAnyContact: boolean,
  dep?: string,
  phone?: string,
  description?: string,
  orgName?: string,
  managerName?: string,
  // "код в:" from the call card → the appeal's reportedTime ("Время кода")
  // field, the same one the trubka edit window exposes.
  reportedTime?: string,
  // "Чья база" chosen on the call card.
  source?: string
) {
  return prisma.$transaction(async (tx) => {
    await lockContact(tx, id);
    const where: Prisma.ContactWhereInput = canActOnAnyContact
      ? { id, branchId }
      : { id, branchId, claimedById: userId };
    const contact = await tx.contact.findFirst({ where });
    if (!contact) return { error: "not_found" as const };
    if (!canRecordResult(contact.status)) {
      return { error: "already_finished" as const };
    }

    const status = await getDefaultOptionValue(branchId, OptionField.STATUS);
    const birthDate = extractBirthDate(contact.extraInfo);
    const includesBirthDate = !!(birthDate && contact.fullName?.includes(birthDate));
    const clientData = [contact.fullName && formatName(contact.fullName), includesBirthDate ? null : birthDate].filter(Boolean).join(" ") || undefined;
    // The manager may have tapped one of the extra "Доп. номера" tel: links
    // instead of the main number — that's the phone that actually got called,
    // so it's what the trubka should carry, not necessarily contact.phone.
    const appeal = await createAppeal(
      {
        branchId,
        operatorId: userId,
        phone: phone?.trim() || contact.phone,
        clientData,
        dep: dep || undefined,
        reportedTime: reportedTime?.trim() || undefined,
        source: source?.trim() || undefined,
        description: description?.trim() || undefined,
        status,
      },
      tx
    );

    const updated = await tx.contact.update({
      where: { id },
      data: {
        status: ContactStatus.REACHED,
        callbackAt: null,
        postponedAt: null,
        appealId: appeal.id,
        extraInfo: appendDadataInfo(contact.extraInfo, orgName, managerName),
      },
      include: contactInclude,
    });

    return { contact: updated, appeal };
  });
}

// ---------------------------------------------------------------------------
// Region / call-window summary for the "Базы" page
// ---------------------------------------------------------------------------

export async function getRegionSummary(branchId: number) {
  // Contacts still waiting in the queue (NEW) across all non-archived bases,
  // split by whether their base is currently active.
  const groups = await prisma.contact.groupBy({
    by: ["region", "timeGroup", "batchId"],
    where: { status: ContactStatus.NEW, batch: { archivedAt: null, ...availableBatch(branchId) } },
    _count: { _all: true },
  });
  const batches = await prisma.contactBatch.findMany({ where: { archivedAt: null, ...availableBatch(branchId) }, select: { id: true, isActive: true } });
  const activeIds = new Set(batches.filter((b) => b.isActive).map((b) => b.id));

  type Row = { region: string; total: number; inActive: number };
  const byGroup = new Map<TimeGroup, Map<string, Row>>();
  for (const g of groups) {
    const group = (g.timeGroup ?? timeGroupForRegion(g.region)) as TimeGroup;
    const regionName = regionKey(g.region);
    const key = regionName.toLowerCase();
    const rows = byGroup.get(group) ?? new Map<string, Row>();
    const row = rows.get(key) ?? { region: regionName, total: 0, inActive: 0 };
    row.total += g._count._all;
    if (activeIds.has(g.batchId)) row.inActive += g._count._all;
    rows.set(key, row);
    byGroup.set(group, rows);
  }

  const activeWaiting: Prisma.ContactWhereInput = {
    status: ContactStatus.NEW,
    batch: { isActive: true, branchIds: { has: branchId }, ownerId: null },
  };
  return {
    enabled: await getCallWindowsEnabled(branchId),
    skipNoLocation: (await getQueueSettings(branchId)).skipNoLocation,
    // Waiting in the active bases with neither a region nor an address.
    noLocation:
      (await prisma.contact.count({ where: activeWaiting })) -
      (await prisma.contact.count({ where: { AND: [activeWaiting, WITH_LOCATION] } })),
    groups: CALL_WINDOWS.map((w) => {
      const rows = [...(byGroup.get(w.group)?.values() ?? [])].sort((a, b) => b.total - a.total);
      return {
        group: w.group,
        label: w.label,
        windowText: w.windowText,
        openNow: isGroupOpen(w.group),
        total: rows.reduce((sum, r) => sum + r.total, 0),
        inActive: rows.reduce((sum, r) => sum + r.inActive, 0),
        regions: rows,
      };
    }),
  };
}

// Classifies contacts that have no region yet or were classified by older
// rules, then drops the excluded regions. Runs at server start; walks by id.
export async function backfillContactTimeGroups() {
  let lastId = 0;
  for (;;) {
    const rows = await prisma.contact.findMany({
      where: { id: { gt: lastId }, regionRule: { lt: REGION_RULE_VERSION } },
      select: { id: true, extraInfo: true },
      orderBy: { id: "asc" },
      take: 500,
    });
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    await prisma.$transaction(
      rows.map((r) => {
        const { region, group } = resolveRegion(r.extraInfo);
        return prisma.contact.update({
          where: { id: r.id },
          data: { region, timeGroup: group, regionRule: REGION_RULE_VERSION },
        });
      })
    );
  }
  await removeExcludedContacts();
}

// Archived bases keep only the contacts that were worked; the ones never handed
// out are deleted (done when archiving, repeated here for older archives).
export async function removeArchivedQueued() {
  const where: Prisma.ContactWhereInput = { status: ContactStatus.NEW, batch: { archivedAt: { not: null } } };
  const perBatch = await prisma.contact.groupBy({ by: ["batchId"], where, _count: { _all: true } });
  for (const b of perBatch) {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.contact.deleteMany({ where: { batchId: b.batchId, status: ContactStatus.NEW } });
      await tx.contactBatch.update({ where: { id: b.batchId }, data: { totalCount: { decrement: count } } });
      console.log(`Archived base ${b.batchId}: removed ${count} contacts never handed out`);
    });
  }
}

// Only contacts still waiting in a queue are deleted — ones already called
// stay, so the statistics and history don't change.
export async function removeExcludedContacts() {
  const regions = await prisma.contact.groupBy({ by: ["region"], where: { status: ContactStatus.NEW } });
  const excluded = regions.map((r) => r.region).filter((r): r is string => isExcludedRegion(r));
  if (excluded.length === 0) return;
  const where: Prisma.ContactWhereInput = { status: ContactStatus.NEW, region: { in: excluded } };
  await prisma.$transaction(async (tx) => {
    const perBatch = await tx.contact.groupBy({ by: ["batchId"], where, _count: { _all: true } });
    const { count } = await tx.contact.deleteMany({ where });
    for (const b of perBatch) {
      await tx.contactBatch.update({ where: { id: b.batchId }, data: { totalCount: { decrement: b._count._all } } });
    }
    console.log(`Removed ${count} queued contacts from excluded regions`);
  });
}

// ---------------------------------------------------------------------------
// Excel export of a base: contacts not yet taken into work + НДЗ
// ---------------------------------------------------------------------------

function splitExtraInfo(extraInfo: string | null): { label: string; value: string }[] {
  if (!extraInfo) return [];
  const fields: { label: string; value: string }[] = [];
  let address: { label: string; value: string } | null = null;
  for (const part of extraInfo.split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) {
      // An address cell is often a ";"-separated list of spellings.
      if (address && part.trim()) address.value += `; ${part.trim()}`;
      else fields.push({ label: "Доп. инфа", value: part.trim() });
      continue;
    }
    const field = { label: part.slice(0, sep).trim(), value: part.slice(sep + 1).trim() };
    address = /^(адрес|адреса|адрес клиента|адреса клиента|address)$/i.test(field.label) ? field : null;
    fields.push(field);
  }
  return fields.filter((f) => f.value);
}

// Same shape as an upload (Телефон, Имя, then one column per extra field), so
// the file can be loaded back as a new base; "Статус" is an extra last column.
export async function exportBatchWorkbook(id: number, branchId: number) {
  const batch = await prisma.contactBatch.findFirst({ where: { id, branchId, ownerId: null }, select: { id: true, fileName: true } });
  if (!batch) return null;

  const contacts = await prisma.contact.findMany({
    where: { batchId: id, status: { in: [ContactStatus.NEW, ContactStatus.NOT_REACHED] } },
    orderBy: { id: "asc" },
  });

  const labels: string[] = [];
  const parsed = contacts.map((c) => {
    const fields = splitExtraInfo(c.extraInfo);
    for (const f of fields) if (!labels.includes(f.label)) labels.push(f.label);
    return fields;
  });

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("НДЗ и не взятые");
  sheet.addRow(["Телефон", "Имя", ...labels, "Статус"]);
  sheet.getRow(1).font = { bold: true };
  contacts.forEach((c, i) => {
    const byLabel = new Map(parsed[i].map((f) => [f.label, f.value]));
    sheet.addRow([
      c.phone,
      c.fullName ?? "",
      ...labels.map((l) => byLabel.get(l) ?? ""),
      c.status === ContactStatus.NEW ? "Не взят в работу" : "НДЗ",
    ]);
  });
  sheet.columns.forEach((col) => (col.width = 22));

  return { workbook, fileName: batch.fileName, count: contacts.length };
}
