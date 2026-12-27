import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Role } from "@prisma/client";
import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { DomainError } from "../../utils/DomainError";
import { buildAsteriskConfig, SoftphoneUser, trunkKey, webUserName } from "./telephony.config";

// The volume shared with the Asterisk container. Absent = telephony is not installed.
export const TELEPHONY_DIR = process.env.TELEPHONY_DIR ?? "/telephony";
export const telephonyInstalled = () => fs.existsSync(TELEPHONY_DIR);

// The Asterisk container rewrites this every few seconds; when it stops, the
// call card falls back to the desktop phone (MicroSIP).
export function asteriskRunning(): boolean {
  try {
    return Date.now() - fs.statSync(path.join(TELEPHONY_DIR, "registrations.txt")).mtimeMs < 60_000;
  } catch {
    return false;
  }
}

const secretKey = crypto.createHash("sha256").update(`telephony:${env.jwtSecret}`).digest();

function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

function decrypt(stored: string): string {
  if (!stored) return "";
  try {
    const raw = Buffer.from(stored, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return ""; // JWT_SECRET changed: the password has to be entered again
  }
}

// What the browser signs in to our Asterisk with.
const webPassword = (userId: number, branchId: number) =>
  crypto.createHmac("sha256", env.jwtSecret).update(`sip:${userId}:${branchId}`).digest("hex").slice(0, 32);

type Row = { id: number; userId: number; name: string; server: string; transport: string; login: string; secret: string };

// A user's own fields win, empty ones come from the branch's «для всех».
export function effectiveAccount(own: Row | undefined, shared: Row | undefined) {
  const server = own?.server || shared?.server || "";
  const transport: "udp" | "tcp" = (own?.server ? own.transport : shared?.transport) === "tcp" ? "tcp" : "udp";
  const credentials = own?.login ? own : shared;
  const login = credentials?.login ?? "";
  const password = decrypt(credentials?.secret ?? "");
  return server && login && password ? { server, transport, login, password } : null;
}

// The telephonies one person can call through: each name among the shared rows
// and their own.
export function linesFor(rows: Row[], userId: number) {
  const shared = rows.filter((r) => r.userId === 0);
  const own = rows.filter((r) => r.userId === userId);
  const names = [...new Set([...shared, ...own].map((r) => r.name))].sort((a, b) => a.localeCompare(b, "ru"));
  const lines = new Map<string, { key: string; name: string; account: NonNullable<ReturnType<typeof effectiveAccount>> }>();
  for (const name of names) {
    const account = effectiveAccount(own.find((r) => r.name === name), shared.find((r) => r.name === name));
    if (!account) continue;
    const key = trunkKey(account);
    if (!lines.has(key)) lines.set(key, { key, name: name || account.server, account });
  }
  return [...lines.values()];
}

async function softphoneUsers(): Promise<SoftphoneUser[]> {
  const branches = await prisma.branch.findMany({ where: { softphoneEnabled: true }, select: { id: true } });
  const result: SoftphoneUser[] = [];
  for (const { id: branchId } of branches) {
    const rows = await prisma.telephonyAccount.findMany({ where: { branchId } });
    for (const user of await branchCallers(branchId)) {
      for (const { account } of linesFor(rows, user.id)) {
        result.push({ userId: user.id, branchId, webPassword: webPassword(user.id, branchId), ...account });
      }
    }
  }
  return result;
}

// Everyone who may call in the branch: its own staff, those granted access, and
// whoever entered an account for it (a SUPERADMIN belongs to no branch).
function branchCallers(branchId: number) {
  return prisma.telephonyAccount.findMany({ where: { branchId, userId: { gt: 0 } }, select: { userId: true } }).then((own) =>
    prisma.user.findMany({
      where: {
        active: true,
        role: { in: [Role.MANAGER, Role.ADMIN, Role.SUPERADMIN] },
        OR: [{ branchId }, { branchAccess: { some: { branchId } } }, { id: { in: own.map((r) => r.userId) } }],
      },
      select: { id: true, fullName: true, role: true },
      orderBy: { fullName: "asc" },
    })
  );
}

function writeIfChanged(file: string, content: string) {
  const target = path.join(TELEPHONY_DIR, file);
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === content) return;
  fs.writeFileSync(`${target}.tmp`, content, { mode: 0o600 });
  fs.renameSync(`${target}.tmp`, target);
}

export async function syncAsterisk(): Promise<void> {
  if (!telephonyInstalled()) return;
  const config = buildAsteriskConfig(await softphoneUsers());
  writeIfChanged("pjsip_crm.conf", config.pjsip);
  writeIfChanged("extensions_crm.conf", config.extensions);
}

function dump(file: string): string {
  try {
    return fs.readFileSync(path.join(TELEPHONY_DIR, file), "utf8");
  } catch {
    return "";
  }
}

// trunk key → registered or not, from the list the Asterisk container dumps.
function registrations(): Map<string, boolean> {
  return new Map(
    [...dump("registrations.txt").matchAll(/^\s*trunk-([0-9a-f]{12})\/\S+\s+\S+\s+(\S+)/gm)].map((m) => [m[1], m[2] === "Registered"])
  );
}

// trunk key → round trip to the PBX in ms; null = it doesn't answer pings.
function pings(): Map<string, number | null> {
  return new Map(
    [...dump("contacts.txt").matchAll(/trunk-([0-9a-f]{12})-ping\/\S+\s+\S+\s+(\S+)\s+(\S+)/g)]
      .filter((m) => m[2] === "Avail" || m[2].startsWith("Unavail"))
      .map((m) => [m[1], m[2] === "Avail" && Number.isFinite(Number(m[3])) ? Math.round(Number(m[3])) : null])
  );
}

export async function myTelephony(userId: number, branchId: number) {
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { softphoneEnabled: true } });
  const enabled = !!branch?.softphoneEnabled && asteriskRunning();
  // A SUPERADMIN belongs to no branch: without an account of their own there is nothing to sign in to.
  const caller = (await branchCallers(branchId)).some((u) => u.id === userId);
  const rows = await prisma.telephonyAccount.findMany({ where: { branchId, userId: { in: [0, userId] } }, orderBy: { id: "asc" } });
  const status = registrations();
  const lines = linesFor(rows, userId).map((l) => ({ key: l.key, name: l.name, registered: status.get(l.key) ?? false }));
  return {
    enabled,
    lines,
    sip: enabled && lines.length && caller ? { user: webUserName(userId, branchId), password: webPassword(userId, branchId) } : null,
    accounts: rows.filter((r) => r.userId === userId).map(publicRow),
    // What applies when the user's own fields are left empty.
    shared: rows.filter((r) => r.userId === 0).map((r) => ({ name: r.name, server: r.server, transport: r.transport, login: r.login })),
  };
}

const publicRow = (row: Row) => ({
  id: row.id,
  name: row.name,
  server: row.server,
  transport: row.transport,
  login: row.login,
  hasPassword: !!row.secret,
});

export async function branchTelephony(branchId: number) {
  const branch = await prisma.branch.findUniqueOrThrow({
    where: { id: branchId },
    select: { softphoneEnabled: true, recordingDays: true },
  });
  const rows = await prisma.telephonyAccount.findMany({ where: { branchId }, orderBy: { id: "asc" } });
  const status = registrations();
  const ping = pings();
  // Each PBX in use, for the ping table.
  const servers = new Map<string, { name: string; server: string; ping: number | null | undefined }>();
  const users = (await branchCallers(branchId)).map((u) => {
    const lines = linesFor(rows, u.id).map((l) => {
      servers.set(l.account.server, { name: l.name, server: l.account.server, ping: ping.has(l.key) ? ping.get(l.key) : servers.get(l.account.server)?.ping });
      return { name: l.name, effective: `${l.account.login}@${l.account.server}`, registered: status.get(l.key) ?? false };
    });
    return { id: u.id, fullName: u.fullName, accounts: rows.filter((r) => r.userId === u.id).map(publicRow), lines };
  });
  return {
    installed: asteriskRunning(),
    enabled: branch.softphoneEnabled,
    recordingDays: branch.recordingDays,
    shared: rows.filter((r) => r.userId === 0).map(publicRow),
    users,
    servers: [...servers.values()].map((s) => ({ ...s, ping: s.ping === undefined ? "unknown" : s.ping })),
  };
}

// These values go into Asterisk's config files and decide where it connects to.
const SERVER = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;
const LOCAL = /^(localhost|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;
const LOGIN = /^[a-z0-9._+-]{1,64}$/i;

export interface AccountInput {
  // The row being edited; without it the row of that name is created or updated.
  id?: number;
  name: string;
  server: string;
  transport: "udp" | "tcp";
  login: string;
  // undefined = keep the stored one
  password?: string;
}

export async function saveAccount(branchId: number, userId: number, input: AccountInput) {
  const name = input.name.trim();
  const server = input.server.trim();
  const login = input.login.trim();
  if (server && (!SERVER.test(server) || LOCAL.test(server))) {
    throw new DomainError(400, "Домен указан неверно. Пример: pbx.example.ru или pbx.example.ru:5080");
  }
  if (login && !LOGIN.test(login)) throw new DomainError(400, "Логин: латинские буквы, цифры и знаки . _ + -");
  if (input.password && /[\u0000-\u001f]|^\s|\s$/.test(input.password)) {
    throw new DomainError(400, "Пароль не может начинаться или заканчиваться пробелом");
  }
  if (userId !== 0 && !(await branchCallers(branchId)).some((u) => u.id === userId)) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (user?.role !== Role.SUPERADMIN) throw new DomainError(404, "Менеджер не найден в этом филиале");
  }
  const sameName = await prisma.telephonyAccount.findUnique({ where: { branchId_userId_name: { branchId, userId, name } } });
  let existing = sameName;
  if (input.id !== undefined) {
    existing = await prisma.telephonyAccount.findFirst({ where: { id: input.id, branchId, userId } });
    if (!existing) throw new DomainError(404, "Учётная запись не найдена");
    if (sameName && sameName.id !== existing.id) throw new DomainError(400, "Телефония с таким названием уже есть");
  }
  // A password belongs to its login: a new login needs a new one.
  const secret = input.password ? encrypt(input.password) : existing && existing.login === login ? existing.secret : "";
  const data = { name, server, transport: input.transport, login, secret: login ? secret : "" };
  if (existing) await prisma.telephonyAccount.update({ where: { id: existing.id }, data });
  else await prisma.telephonyAccount.create({ data: { branchId, userId, ...data } });
  await syncAsterisk();
}

export async function deleteAccount(branchId: number, userId: number, id: number) {
  await prisma.telephonyAccount.deleteMany({ where: { id, branchId, userId } });
  await syncAsterisk();
}

export async function setBranchSettings(branchId: number, data: { enabled?: boolean; recordingDays?: number }) {
  await prisma.branch.update({
    where: { id: branchId },
    data: { softphoneEnabled: data.enabled, recordingDays: data.recordingDays },
  });
  await syncAsterisk();
}
