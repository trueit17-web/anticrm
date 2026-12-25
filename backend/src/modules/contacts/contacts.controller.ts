import { DomainError } from "../../utils/DomainError";
import { Request, Response } from "express";
import { DEFAULT_WEIGHT, listRegionWeights, resetRegionWeights, setRegionWeight } from "./regionWeights";
import { ContactStatus, Role } from "@prisma/client";
import { z } from "zod";
import { resolveBranchId } from "../../utils/branchScope";
import { listAccessibleBranches } from "../branches/branches.service";
import { DEPOSIT_KINDS } from "../../utils/deposits";
import { parseContactsFile } from "../../utils/parseContactsFile";
import { lookupOrganizationByInn } from "../../utils/dadataLookup";
import { cleanAddress } from "../../utils/dadataAddress";
import { getDadataApiKey, getDadataSecretKey } from "../branches/branches.service";
import {
  exportBatchWorkbook,
  getRegionSummary,
  setBatchActive,
  setBatchBranches,
  setBatchUsers,
  listAssignableUsers,
  postponeContact,
  searchOwnContacts,
  findContactHolders,
  deleteContact,
  listActiveCalls,
  setCallWindowsEnabled,
  getCallOperators,
  setCallOperators,
  getSharedMix,
  setSharedMix,
  getDepositThreshold,
  setDepositThreshold,
  setSkipNoLocation,
  claimContact,
  claimNext,
  convertToAppeal,
  createBatch,
  deleteBatch,
  getContactStatsForRange,
  getOwnContact,
  listBatches,
  listBranchManagers,
  listPersonalBatches,
  listMine,
  listQueue,
  releaseContact,
  setOutcome,
} from "./contacts.service";
import { auditContactRemoval, auditBatch, auditPersonal, auditQueueSwitch, auditRegionReset, auditRegionWeight, auditUpload } from "./contacts.audit";

// A user's own settings are logged under the branch they're working in.
async function personal(req: Request, change: () => Promise<unknown>) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) await change();
  else await auditPersonal({ userId: req.user!.id, branchId }, change);
}

// ADMIN/SUPERADMIN may act on any contact regardless of who claimed it;
// MANAGER is confined to contacts they claimed themselves.
function canActOnAnyContact(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPERADMIN;
}

// The browser the request came from (see frontend api/client.ts).
function clientId(req: Request): string | null {
  const value = req.headers["x-client-id"];
  return typeof value === "string" && /^[\w-]{8,64}$/.test(value) ? value : null;
}

// multer/busboy decode multipart filenames as latin1, which turns any
// non-ASCII name (e.g. Cyrillic) into mojibake — re-interpreting those bytes
// as UTF-8 recovers the original text. A no-op for plain ASCII filenames.
function fixFilenameEncoding(name: string): string {
  return Buffer.from(name, "latin1").toString("utf8");
}

export async function uploadBatchHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: "Файл не передан" });
  }
  const fileName = fixFilenameEncoding(file.originalname);

  const rows = await parseContactsFile(file.buffer, fileName);
  if (rows.length === 0) {
    return res.status(400).json({ error: "В файле не найдено ни одного номера телефона" });
  }

  // A manager's upload is their own base, served to them alone. An admin may
  // upload one for a manager by naming them in ownerId.
  let ownerId = req.user!.role === Role.MANAGER ? req.user!.id : null;
  if (ownerId === null && req.body?.ownerId) {
    const requested = Number(req.body.ownerId);
    const managers = await listBranchManagers(branchId);
    if (!managers.some((m) => m.id === requested)) return res.status(400).json({ error: "Менеджер не найден в этом филиале" });
    ownerId = requested;
  }
  const result = await createBatch(branchId, req.user!.id, fileName, rows, ownerId);
  if (result.batch) await auditUpload({ userId: req.user!.id, branchId }, result.batch.id, result.added);
  // batch is null when every number was a duplicate — still a success (201),
  // the summary tells the manager nothing new was added.
  res.status(201).json({
    batch: result.batch,
    summary: {
      parsed: result.parsed,
      added: result.added,
      duplicatesInFile: result.duplicatesInFile,
      alreadyInBranch: result.alreadyInBranch,
      excludedRegion: result.excludedRegion,
      excludedOperator: result.excludedOperator,
    },
  });
}

export async function listBatchesHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.json({ batches: [] });
  }
  const batches = await listBatches(branchId);
  res.json({ batches });
}

export async function listBranchManagersHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  res.json({ managers: branchId === null ? [] : await listBranchManagers(branchId) });
}

export async function listPersonalBatchesHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  res.json({ batches: branchId === null ? [] : await listPersonalBatches(branchId) });
}

// An admin switches a manager's personal base on or off.
export async function setPersonalBatchActiveHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const parsed = activeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  const id = Number(req.params.id);
  const batch = (await listPersonalBatches(branchId)).find((b) => b.id === id);
  if (!batch) return res.status(404).json({ error: "База не найдена" });
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () =>
    setBatchActive(id, branchId, parsed.data.active, batch.ownerId)
  );
  if (!result.ok) {
    if (result.error === "archived") return res.status(409).json({ error: "База в архиве — включить её нельзя" });
    return res.status(404).json({ error: "База не найдена" });
  }
  res.status(204).send();
}

// An admin changes a manager's «Миксовать» slider and/or deposit threshold.
export async function setManagerSettingsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const parsed = managerSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте значения" });
  const managerId = Number(req.params.id);
  if (!(await listBranchManagers(branchId)).some((m) => m.id === managerId)) {
    return res.status(404).json({ error: "Менеджер не найден в этом филиале" });
  }
  const { mix, deposit } = parsed.data;
  await auditPersonal(
    { userId: req.user!.id, branchId },
    async () => {
      if (mix !== undefined) await setSharedMix(managerId, mix);
      if (deposit) await setDepositThreshold(managerId, deposit.kind, deposit.min);
    },
    managerId
  );
  res.status(204).send();
}

export async function deleteGivenBatchHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const id = Number(req.params.id);
  // Only the ones an admin uploaded: a manager's own upload is theirs to delete.
  const batch = (await listPersonalBatches(branchId)).find((b) => b.id === id && b.uploadedById !== b.ownerId);
  if (!batch) return res.status(404).json({ error: "База не найдена" });
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () => deleteBatch(id, branchId, batch.ownerId));
  if (!result.ok) return res.status(404).json({ error: "База не найдена" });
  res.json({ archived: result.archived, removed: result.removed });
}

export async function deleteBatchHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () => deleteBatch(id, branchId));
  if (!result.ok) {
    return res.status(404).json({ error: "База не найдена" });
  }
  res.json({ archived: result.archived, removed: result.removed });
}

const activeSchema = z.object({ active: z.boolean() });

export async function setBatchActiveHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const parsed = activeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () => setBatchActive(id, branchId, parsed.data.active));
  if (!result.ok) {
    if (result.error === "archived") return res.status(409).json({ error: "База в архиве — активировать её нельзя" });
    return res.status(404).json({ error: "База не найдена" });
  }
  res.status(204).send();
}

const windowsSchema = z.object({ enabled: z.boolean() });

export async function setCallWindowsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const parsed = windowsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  await auditQueueSwitch({ userId: req.user!.id, branchId }, "callWindowsEnabled", parsed.data.enabled, () =>
    setCallWindowsEnabled(branchId, parsed.data.enabled)
  );
  res.status(204).send();
}

export async function setSkipNoLocationHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const parsed = windowsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  await auditQueueSwitch({ userId: req.user!.id, branchId }, "skipNoLocation", parsed.data.enabled, () =>
    setSkipNoLocation(branchId, parsed.data.enabled)
  );
  res.status(204).send();
}

const CALL_OPERATORS = ["МТС", "МегаФон", "Tele2"] as const;
const operatorsSchema = z.object({ operators: z.array(z.enum(CALL_OPERATORS)).min(1) });

export async function getMyOperatorsHandler(req: Request, res: Response) {
  res.json({ operators: await getCallOperators(req.user!.id) });
}

export async function setMyOperatorsHandler(req: Request, res: Response) {
  const parsed = operatorsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите хотя бы одного оператора" });
  const chosen = CALL_OPERATORS.filter((o) => parsed.data.operators.includes(o));
  // All of them = no filter, so numbers of other carriers come too.
  await personal(req, () => setCallOperators(req.user!.id, chosen.length === CALL_OPERATORS.length ? [] : chosen));
  res.status(204).send();
}

const depositSchema = z.object({ kind: z.enum(DEPOSIT_KINDS).nullable(), min: z.number().min(0).max(1e12) });

export async function getMyDepositHandler(req: Request, res: Response) {
  res.json(await getDepositThreshold(req.user!.id));
}

export async function setMyDepositHandler(req: Request, res: Response) {
  const parsed = depositSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте вид депозита и сумму" });
  await personal(req, () => setDepositThreshold(req.user!.id, parsed.data.kind, parsed.data.min));
  res.status(204).send();
}

const mixSchema = z.object({ mix: z.number().int().min(0).max(100) });

const managerSettingsSchema = z.object({ mix: mixSchema.shape.mix.optional(), deposit: depositSchema.optional() });

export async function getMyMixHandler(req: Request, res: Response) {
  res.json({ mix: await getSharedMix(req.user!.id) });
}

export async function setMyMixHandler(req: Request, res: Response) {
  const parsed = mixSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Укажите число от 0 до 100" });
  await personal(req, () => setSharedMix(req.user!.id, parsed.data.mix));
  res.status(204).send();
}

// The caller's own bases (uploaded by a manager, served to them alone).
export async function listMyBatchesHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.json({ batches: [] });
  res.json({ batches: await listBatches(branchId, req.user!.id) });
}

// A manager takes one of their own bases off the call queue, or back into it.
export async function setMyBatchActiveHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const parsed = activeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () =>
    setBatchActive(id, branchId, parsed.data.active, req.user!.id)
  );
  if (!result.ok) {
    if (result.error === "archived") return res.status(409).json({ error: "База в архиве — включить её нельзя" });
    return res.status(404).json({ error: "База не найдена" });
  }
  res.status(204).send();
}

export async function deleteMyBatchHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () => deleteBatch(id, branchId, req.user!.id));
  if (!result.ok) return res.status(404).json({ error: "База не найдена" });
  res.json(result);
}

export async function regionSummaryHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.json({ groups: [] });
  res.json(await getRegionSummary(branchId));
}

export async function exportBatchHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const result = await exportBatchWorkbook(Number(req.params.id), branchId);
  if (!result) return res.status(404).json({ error: "База не найдена" });
  const base = result.fileName.replace(/\.[^.]+$/, "");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`${base}_ндз_и_не_взятые.xlsx`)}`);
  await result.workbook.xlsx.write(res);
  res.end();
}

export async function listQueueHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.json({ contacts: [] });
  }
  const contacts = await listQueue(branchId, req.user!.id);
  res.json({ contacts });
}

export async function listMineHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.json({ contacts: [] });
  }
  const contacts = await listMine(branchId, req.user!.id);
  res.json({ contacts });
}

export async function claimContactHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const id = Number(req.params.id);
  const contact = await claimContact(id, branchId, req.user!.id, clientId(req));
  if (!contact) {
    return res.status(409).json({ error: "Контакт уже взят в работу" });
  }
  res.json({ contact });
}

// Powers the "Звонить!" button — claims the oldest queued contact instead
// of the manager picking one from a list.
export async function claimNextHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const contact = await claimNext(branchId, req.user!.id, clientId(req));
  res.json({ contact });
}

const outcomeSchema = z.object({
  status: z.enum(["NOT_REACHED", "DECLINED", "CALLBACK", "ANSWERING_MACHINE", "NOT_PUSHED", "SKIP_ON_CODE", "LEP", "SKIP_IMMEDIATE", "OPER", "WRONG_PERSON", "REGION"]),
  resultNote: z.string().nullable().optional(),
  callbackAt: z.string().datetime().optional(),
});

export async function setOutcomeHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const parsed = outcomeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Проверьте поля формы", details: parsed.error.flatten() });
  }

  if (parsed.data.status === "CALLBACK" && !parsed.data.callbackAt) {
    return res.status(400).json({ error: "Укажите, когда перезвонить" });
  }

  const id = Number(req.params.id);
  const result = await setOutcome(
    id,
    branchId,
    req.user!.id,
    canActOnAnyContact(req.user!.role),
    parsed.data.status as ContactStatus,
    parsed.data.resultNote ?? null,
    parsed.data.callbackAt ? new Date(parsed.data.callbackAt) : null
  );
  if ("error" in result) {
    if (result.error === "not_found") return res.status(404).json({ error: "Контакт не найден" });
    return res.status(409).json({ error: "Контакт уже обработан" });
  }
  res.json({ contact: result.contact });
}

export async function resumeContactHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const contact = await getOwnContact(Number(req.params.id), branchId, req.user!.id);
  if (!contact) return res.status(404).json({ error: "Контакт не найден" });
  res.json({ contact });
}

export async function releaseContactHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const id = Number(req.params.id);
  const result = await releaseContact(id, branchId, req.user!.id, canActOnAnyContact(req.user!.role));
  if ("error" in result) {
    if (result.error === "not_found") return res.status(404).json({ error: "Контакт не найден" });
    return res.status(409).json({ error: "Контакт уже обработан" });
  }
  res.json({ contact: result.contact });
}

const convertSchema = z.object({
  dep: z.string().optional(),
  phone: z.string().optional(),
  description: z.string().optional(),
  orgName: z.string().optional(),
  managerName: z.string().optional(),
  // "код в:" field on the call card → the appeal's reportedTime.
  reportedTime: z.string().optional(),
  // "Чья база" — confirmed on the call card, same list as the trubka's field.
  source: z.string().trim().min(1, "Выберите, чья база"),
});

export async function convertToAppealHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const parsed = convertSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "Проверьте поля формы", details: parsed.error.flatten() });
  }

  const id = Number(req.params.id);
  const result = await convertToAppeal(
    id,
    branchId,
    req.user!.id,
    canActOnAnyContact(req.user!.role),
    parsed.data.dep,
    parsed.data.phone,
    parsed.data.description,
    parsed.data.orgName,
    parsed.data.managerName,
    parsed.data.reportedTime,
    parsed.data.source
  );
  if ("error" in result) {
    if (result.error === "not_found") return res.status(404).json({ error: "Контакт не найден" });
    return res.status(409).json({ error: "Контакт уже обработан" });
  }
  res.json({ contact: result.contact, appeal: result.appeal });
}

// `to` is expected exclusive (start of the day after the last wanted day) —
// the Статистика page computes this for each today/week/custom preset, same
// as it does for the appeals stats endpoint. Falls back to "today".
function parseRangeParams(req: Request): { from: Date; to: Date } {
  const rawFrom = req.query.from;
  const rawTo = req.query.to;
  const from = typeof rawFrom === "string" ? new Date(rawFrom) : null;
  const to = typeof rawTo === "string" ? new Date(rawTo) : null;
  if (from && !Number.isNaN(from.getTime()) && to && !Number.isNaN(to.getTime())) {
    return { from, to };
  }
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { from: start, to: end };
}

export async function getContactStatsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.json({
      queueTotal: 0,
      queueNew: 0,
      queueInWork: 0,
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
      handled: 0,
      byManager: [],
    });
  }
  const { from, to } = parseRangeParams(req);
  const stats = await getContactStatsForRange(branchId, from, to);
  res.json(stats);
}

const lookupOrgSchema = z.object({ inn: z.string().min(1) });

// Powers the call card's "ИНН ЮЛ → название организации, руководитель"
// line — looks the INN up via DaData. Never errors out to the client: no
// API key or a failed lookup both just come back as nulls, since this is a
// nice-to-have on top of the manually uploaded client data, not something
// the rest of the card should depend on.
export async function lookupOrgHandler(req: Request, res: Response) {
  const parsed = lookupOrgSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Укажите ИНН" });
  }
  const branchId = await resolveBranchId(req);
  const apiKey = branchId !== null ? await getDadataApiKey(branchId) : process.env.DADATA_API_KEY || null;
  const result = await lookupOrganizationByInn(parsed.data.inn.trim(), apiKey);
  res.json(result);
}

const cleanAddressSchema = z.object({ query: z.string().trim().min(5).max(300) });

// An unclear client address on the call card → DaData standardization. Each
// call may cost money, so only for a contact the user is working on.
export async function cleanAddressHandler(req: Request, res: Response) {
  const parsed = cleanAddressSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Укажите адрес" });
  }
  const branchId = await resolveBranchId(req);
  if (branchId === null) {
    return res.status(400).json({ error: "Выберите филиал" });
  }
  const contact = await getOwnContact(Number(req.params.id), branchId, req.user!.id);
  if (!contact) return res.status(404).json({ error: "Контакт не найден" });
  const address = await cleanAddress(
    parsed.data.query,
    await getDadataApiKey(branchId),
    await getDadataSecretKey(branchId)
  );
  res.json({ address });
}

const batchBranchesSchema = z.object({ branchIds: z.array(z.number().int()) });

export async function setBatchBranchesHandler(req: Request, res: Response) {
  const parsed = batchBranchesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите филиалы" });
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const allowed = (await listAccessibleBranches(req.user!)).map((b) => b.id);
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () =>
    setBatchBranches(id, branchId, parsed.data.branchIds, allowed)
  );
  if (!result.ok) {
    return result.error === "not_found"
      ? res.status(404).json({ error: "База не найдена" })
      : res.status(400).json({ error: "База должна быть доступна хотя бы одному филиалу" });
  }
  res.json({ ok: true });
}

const batchUsersSchema = z.union([
  z.object({ restricted: z.boolean() }).strict(),
  z.object({ includeAssigned: z.boolean() }).strict(),
  z.object({ userId: z.number().int(), selected: z.boolean() }).strict(),
]);

export async function setBatchUsersHandler(req: Request, res: Response) {
  const parsed = batchUsersSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const allowed = (await listAccessibleBranches(req.user!)).map((b) => b.id);
  const id = Number(req.params.id);
  const result = await auditBatch({ userId: req.user!.id, branchId }, id, () => setBatchUsers(id, branchId, parsed.data, allowed));
  if (!result.ok) {
    return result.error === "not_found"
      ? res.status(404).json({ error: "База не найдена" })
      : res.status(400).json({ error: "Пользователь недоступен" });
  }
  res.json({ ok: true });
}

export async function listBatchUsersHandler(req: Request, res: Response) {
  const allowed = (await listAccessibleBranches(req.user!)).map((b) => b.id);
  res.json({ users: await listAssignableUsers(allowed) });
}

export async function postponeContactHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const { count } = await postponeContact(Number(req.params.id), branchId, req.user!.id);
  if (count === 0) return res.status(404).json({ error: "Контакт не найден" });
  res.json({ ok: true });
}

// The picked branch; null = all of them, for a superadmin only.
async function branchOrAll(req: Request) {
  const branchId = await resolveBranchId(req);
  if (branchId === null && req.user!.role !== Role.SUPERADMIN) throw new DomainError(400, "Выберите филиал");
  return branchId;
}

export async function findContactHoldersHandler(req: Request, res: Response) {
  const branchId = await branchOrAll(req);
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  if (query.length < 3) return res.json({ contacts: [] });
  res.json({ contacts: await findContactHolders(branchId, query) });
}

export async function deleteContactHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Некорректный контакт" });
  const contact = await deleteContact(id, await branchOrAll(req));
  if (!contact) return res.status(404).json({ error: "Контакт не найден" });
  await auditContactRemoval(req.user!.id, contact);
  res.status(204).send();
}

export async function activeCallsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  const all = branchId === null && req.user!.role === Role.SUPERADMIN;
  res.json({ calls: branchId !== null || all ? await listActiveCalls(branchId) : [], now: new Date() });
}

const regionWeightSchema = z.object({ region: z.string().min(1).max(200), weight: z.number().int().min(0).max(100) });

export async function listRegionWeightsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  res.json(await listRegionWeights(branchId));
}

export async function setRegionWeightHandler(req: Request, res: Response) {
  const parsed = regionWeightSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля формы" });
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  const { region, weight } = parsed.data;
  await auditRegionWeight({ userId: req.user!.id, branchId }, region, weight, DEFAULT_WEIGHT, () =>
    setRegionWeight(branchId, region, weight)
  );
  res.json({ ok: true });
}

export async function resetRegionWeightsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.status(400).json({ error: "Выберите филиал" });
  await auditRegionReset({ userId: req.user!.id, branchId }, DEFAULT_WEIGHT, () => resetRegionWeights(branchId));
  res.json({ ok: true });
}

export async function searchContactsHandler(req: Request, res: Response) {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.json({ contacts: [] });
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  res.json({ contacts: await searchOwnContacts(branchId, req.user!.id, query) });
}
