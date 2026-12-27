import fs from "fs";
import path from "path";
import { NextFunction, Request, Response, Router } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { asyncHandler } from "../../utils/asyncHandler";
import { resolveBranchId } from "../../utils/branchScope";
import { DomainError } from "../../utils/DomainError";
import { isContactsEnabled } from "../branches/branches.service";
import { RECORDINGS_DIR } from "./telephony.calls";
import { branchTelephony, deleteAccount, myTelephony, saveAccount, setBranchSettings } from "./telephony.service";

export const telephonyRouter = Router();

telephonyRouter.use(requireAuth, requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN));
// Telephony is part of «Прозвон» and follows its switch.
telephonyRouter.use(
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const branchId = await resolveBranchId(req);
    if (branchId !== null && !(await isContactsEnabled(branchId))) {
      return res.status(403).json({ error: "Модуль «Прозвон» отключён для этого филиала" });
    }
    next();
  })
);

const isAdmin = (req: Request) => req.user!.role === Role.ADMIN || req.user!.role === Role.SUPERADMIN;
const admins = requireRole(Role.ADMIN, Role.SUPERADMIN);

async function branchOf(req: Request): Promise<number> {
  const branchId = await resolveBranchId(req);
  if (branchId === null) throw new DomainError(400, "Выберите филиал");
  return branchId;
}

const accountSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().max(30).default(""),
  server: z.string().max(200).default(""),
  transport: z.enum(["udp", "tcp"]).default("udp"),
  login: z.string().max(64).default(""),
  password: z.string().max(128).optional(),
});

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  recordingDays: z.number().int().min(1).max(365).optional(),
});

function parsed<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new DomainError(400, "Некорректные данные");
  return result.data;
}

const numberParam = (req: Request, name: string) => {
  if (!/^\d+$/.test(req.params[name])) throw new DomainError(400, "Некорректный запрос");
  return Number(req.params[name]);
};

// The caller's own softphone.
telephonyRouter.get("/me", asyncHandler(async (req, res) => {
  const branchId = await resolveBranchId(req);
  if (branchId === null) return res.json({ enabled: false, sip: null });
  res.json(await myTelephony(req.user!.id, branchId));
}));
telephonyRouter.put("/account", asyncHandler(async (req, res) => {
  await saveAccount(await branchOf(req), req.user!.id, parsed(accountSchema, req.body));
  res.status(204).end();
}));
telephonyRouter.delete("/account/:id", asyncHandler(async (req, res) => {
  await deleteAccount(await branchOf(req), req.user!.id, numberParam(req, "id"));
  res.status(204).end();
}));

// The branch's accounts; userId 0 = «для всех».
telephonyRouter.get("/accounts", admins, asyncHandler(async (req, res) => {
  res.json(await branchTelephony(await branchOf(req)));
}));
telephonyRouter.put("/accounts/:userId", admins, asyncHandler(async (req, res) => {
  await saveAccount(await branchOf(req), numberParam(req, "userId"), parsed(accountSchema, req.body));
  res.status(204).end();
}));
telephonyRouter.delete("/accounts/:userId/:id", admins, asyncHandler(async (req, res) => {
  await deleteAccount(await branchOf(req), numberParam(req, "userId"), numberParam(req, "id"));
  res.status(204).end();
}));
telephonyRouter.patch("/settings", admins, asyncHandler(async (req, res) => {
  await setBranchSettings(await branchOf(req), parsed(settingsSchema, req.body));
  res.status(204).end();
}));

// Who is calling, for the incoming-call popup.
telephonyRouter.get("/lookup", asyncHandler(async (req, res) => {
  const branchId = await branchOf(req);
  const tail = String(req.query.phone ?? "").replace(/\D/g, "").slice(-10);
  const contact = tail.length === 10
    ? await prisma.contact.findFirst({
        where: { branchId, phone: { endsWith: tail } },
        orderBy: { claimedAt: { sort: "desc", nulls: "last" } },
        select: { fullName: true },
      })
    : null;
  res.json({ fullName: contact?.fullName ?? null });
}));

// The call journal: admins see the branch, a manager only their own calls.
telephonyRouter.get("/calls", asyncHandler(async (req, res) => {
  const branchId = await branchOf(req);
  const userId = Number(req.query.userId) || undefined;
  const calls = await prisma.callRecord.findMany({
    where: { branchId, userId: isAdmin(req) ? userId : req.user!.id },
    orderBy: { startedAt: "desc" },
    take: 200,
  });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(calls.map((c) => c.userId))] } },
    select: { id: true, fullName: true },
  });
  const contacts = await prisma.contact.findMany({
    where: { id: { in: calls.flatMap((c) => (c.contactId ? [c.contactId] : [])) } },
    select: { id: true, fullName: true },
  });
  res.json({
    calls: calls.map(({ recording, uid: _uid, ...c }) => ({
      ...c,
      hasRecording: !!recording,
      userName: users.find((u) => u.id === c.userId)?.fullName ?? "—",
      contactName: contacts.find((x) => x.id === c.contactId)?.fullName ?? null,
    })),
  });
}));

telephonyRouter.get("/calls/:id/recording", asyncHandler(async (req, res) => {
  const branchId = await branchOf(req);
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : 0;
  const call = await prisma.callRecord.findFirst({
    where: { id, branchId, ...(isAdmin(req) ? {} : { userId: req.user!.id }) },
  });
  const file = call?.recording ? path.resolve(RECORDINGS_DIR, path.basename(call.recording)) : null;
  if (!file || !fs.existsSync(file)) throw new DomainError(404, "Записи нет (или она ещё обрабатывается)");
  res.type("audio/mpeg").sendFile(file);
}));
