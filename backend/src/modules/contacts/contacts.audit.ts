// «Журнал изменений»: everything a person does that changes which numbers
// «Звонить!» hands out. Each wrapper reads the value, runs the change and
// records the difference.
import { prisma } from "../../lib/prisma";
import { AdminLogEntityType, recordAdminChange } from "../adminLog/adminLog.service";

export interface Actor {
  userId: number;
  branchId: number;
}

type Snapshot = Record<string, string>;

function record(
  actor: Actor,
  type: AdminLogEntityType,
  entityId: number,
  label: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fieldLabels: Record<string, string> = {}
) {
  return recordAdminChange(prisma, type, entityId, label, before, after, actor.userId, fieldLabels, new Set(), actor.branchId);
}

// --- Bases -----------------------------------------------------------------

const BATCH_LABELS = {
  active: "В обзвоне",
  archived: "В архиве",
  branches: "Доступна филиалам",
  users: "Кому выдаётся",
  includeAssigned: "Выдавать и тем, у кого есть свои назначенные базы",
  uploaded: "Загружена",
  removed: "Удалена",
};

const yesNo = (v: boolean) => (v ? "Да" : "Нет");

async function batchState(id: number): Promise<{ label: string; state: Snapshot } | null> {
  const batch = await prisma.contactBatch.findUnique({ where: { id } });
  if (!batch) return null;
  const owner = batch.ownerId === null ? null : await prisma.user.findUnique({ where: { id: batch.ownerId }, select: { fullName: true } });
  const [branches, users] = await Promise.all([
    prisma.branch.findMany({ where: { id: { in: batch.branchIds } }, select: { name: true }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { id: { in: batch.userIds } }, select: { fullName: true }, orderBy: { fullName: "asc" } }),
  ]);
  return {
    label: batch.ownerId === null ? batch.fileName : `${batch.fileName} (личная: ${owner?.fullName ?? "удалённый пользователь"})`,
    state: {
      active: yesNo(batch.isActive),
      archived: yesNo(!!batch.archivedAt),
      branches: branches.map((b) => b.name).join(", "),
      users: batch.restrictedToUsers ? users.map((u) => u.fullName).join(", ") || "никому" : "всем",
      includeAssigned: yesNo(batch.includeAssigned),
    },
  };
}

// Any change to one base, deletion included.
export async function auditBatch<T>(actor: Actor, id: number, change: () => Promise<T>): Promise<T> {
  const before = await batchState(id);
  const result = await change();
  if (!before) return result;
  const after = await batchState(id);
  // A refused change leaves the base as it was, so nothing gets written.
  await record(actor, "batch", id, before.label, before.state, after ? after.state : { removed: "Да" }, BATCH_LABELS);
  return result;
}

export async function auditUpload(actor: Actor, id: number, added: number) {
  const after = await batchState(id);
  if (!after) return;
  const uploaded = `номеров: ${added}, в обзвоне: ${after.state.active.toLowerCase()}`;
  await record(actor, "batch", id, after.label, {}, { uploaded }, BATCH_LABELS);
}

export async function auditContactRemoval(
  userId: number,
  contact: { fullName: string | null; phone: string; status: string; batch: { id: number; fileName: string; branchId: number } }
) {
  const what = [contact.fullName, contact.phone, contact.status === "NEW" ? "не выдавался" : "уже выдавался"]
    .filter(Boolean)
    .join(", ");
  const actor = { userId, branchId: contact.batch.branchId };
  await record(actor, "batch", contact.batch.id, contact.batch.fileName, {}, { contact: what }, { contact: "Удалён контакт" });
}

// --- «Частота регионов» ------------------------------------------------------

async function branchInfo(branchId: number) {
  const branch = await prisma.branch.findUniqueOrThrow({
    where: { id: branchId },
    select: { name: true, regionWeights: true, callWindowsEnabled: true, skipNoLocation: true },
  });
  return { ...branch, weights: (branch.regionWeights ?? {}) as Record<string, number> };
}

export async function auditRegionWeight(actor: Actor, region: string, weight: number, defaultWeight: number, change: () => Promise<unknown>) {
  const before = await branchInfo(actor.branchId);
  await change();
  await record(actor, "region", actor.branchId, before.name, { [region]: before.weights[region] ?? defaultWeight }, { [region]: weight });
}

export async function auditRegionReset(actor: Actor, defaultWeight: number, change: () => Promise<unknown>) {
  const before = await branchInfo(actor.branchId);
  await change();
  const moved = Object.entries(before.weights).filter(([, w]) => w !== defaultWeight);
  if (moved.length === 0) return;
  await record(
    actor,
    "region",
    actor.branchId,
    before.name,
    { all: moved.map(([region, w]) => `${region}: ${w}`).join(", ") },
    { all: "по умолчанию" },
    { all: "Сброс всех ползунков" }
  );
}

// --- Branch-wide queue switches ---------------------------------------------

const QUEUE_LABELS = {
  callWindowsEnabled: "Автоматически включать регионы по времени",
  skipNoLocation: "Не выдавать контакты без региона и адреса",
};

export async function auditQueueSwitch(
  actor: Actor,
  field: keyof typeof QUEUE_LABELS,
  value: boolean,
  change: () => Promise<unknown>
) {
  const before = await branchInfo(actor.branchId);
  await change();
  await record(actor, "queue", actor.branchId, before.name, { [field]: before[field] }, { [field]: value }, QUEUE_LABELS);
}

// --- A user's own «Звонить!» settings ----------------------------------------

const DEPOSIT_NAMES: Record<string, string> = {
  expected2025: "Ожидаемый депозит 2025",
  actual2025: "Фактический депозит 2025",
  sum2023: "Сумма депозитов 2023",
};

async function personalState(userId: number) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { fullName: true, sharedMix: true, depositKind: true, depositMin: true, callOperators: true },
  });
  return {
    name: user.fullName,
    state: {
      mix: `общие ${user.sharedMix}% / свои ${100 - user.sharedMix}%`,
      deposit: user.depositKind
        ? `${DEPOSIT_NAMES[user.depositKind] ?? user.depositKind} от ${(user.depositMin ?? 0).toLocaleString("ru-RU")}`
        : "без порога",
      operator: user.callOperators.join(", ") || "все",
    },
  };
}

// targetId = whose settings change: the actor's own, or a manager's set by an admin.
export async function auditPersonal(actor: Actor, change: () => Promise<unknown>, targetId = actor.userId) {
  const before = await personalState(targetId);
  await change();
  const after = await personalState(targetId);
  await record(actor, "personal", targetId, before.name, before.state, after.state, {
    mix: "Миксовать",
    deposit: "Порог депозита",
    operator: "Операторы для прозвона",
  });
}
