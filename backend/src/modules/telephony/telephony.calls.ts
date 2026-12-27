import fs from "fs";
import path from "path";
import { parse } from "csv-parse/sync";
import { prisma } from "../../lib/prisma";
import { TELEPHONY_DIR, telephonyInstalled } from "./telephony.service";

export const RECORDINGS_DIR = path.join(TELEPHONY_DIR, "recordings");

export interface ParsedCall {
  uid: string;
  direction: "in" | "out";
  branchId: number;
  userId: number;
  phone: string;
  startedAt: Date;
  seconds: number;
  answered: boolean;
}

// Columns (see telephony/entrypoint.sh): uniqueid, userfield, billsec,
// disposition, start (epoch), channel, dstchannel.
export function parseCalls(csv: string): ParsedCall[] {
  const rows: string[][] = parse(csv, { relax_column_count: true, skip_empty_lines: true, relax_quotes: true });
  const calls = new Map<string, ParsedCall>();
  for (const [uid, userfield, billsec, disposition, start, channel, dstchannel] of rows) {
    const [direction, branchId, owner, phone] = (userfield ?? "").split(":");
    if ((direction !== "in" && direction !== "out") || !uid || !Number(branchId)) continue;
    const answered = disposition === "ANSWERED" && Number(billsec) > 0;
    // An incoming call belongs to whoever picked it up.
    const picked = /^PJSIP\/u(\d+)b\d+-/.exec((direction === "in" ? dstchannel : channel) ?? "");
    if (calls.get(uid)?.answered && !answered) continue;
    calls.set(uid, {
      uid,
      direction,
      branchId: Number(branchId),
      userId: answered && picked ? Number(picked[1]) : Number(owner),
      phone: phone ?? "",
      startedAt: new Date(Number(start) * 1000),
      seconds: answered ? Number(billsec) : 0,
      answered,
    });
  }
  return [...calls.values()];
}

async function findContact(branchId: number, phone: string): Promise<number | null> {
  const tail = phone.replace(/\D/g, "").slice(-10);
  if (tail.length < 10) return null;
  const contact = await prisma.contact.findFirst({
    where: { branchId, phone: { endsWith: tail } },
    orderBy: { claimedAt: { sort: "desc", nulls: "last" } },
    select: { id: true },
  });
  return contact?.id ?? null;
}

async function store(csv: string) {
  for (const call of parseCalls(csv)) {
    const data = {
      ...call,
      contactId: await findContact(call.branchId, call.phone),
      recording: call.answered ? `${call.uid}.mp3` : null,
    };
    await prisma.callRecord.upsert({ where: { uid: call.uid }, create: data, update: {} });
  }
}

// Takes over Asterisk's call log. It is renamed first, so calls finishing
// meanwhile start a fresh file; a file left by a failed run is retried.
export async function ingestCalls(): Promise<void> {
  if (!telephonyInstalled()) return;
  const log = path.join(TELEPHONY_DIR, "cdr", "crm.csv");
  const taken = `${log}.processing`;
  if (!fs.existsSync(taken)) {
    if (!fs.existsSync(log)) return;
    fs.renameSync(log, taken);
  }
  await store(fs.readFileSync(taken, "utf8"));
  fs.rmSync(taken, { force: true });
}

// Recordings older than their branch keeps them; files with no call in the
// database (unanswered attempts, leftovers) go after a day.
export async function removeOldRecordings(): Promise<void> {
  if (!telephonyInstalled() || !fs.existsSync(RECORDINGS_DIR)) return;
  const day = 24 * 60 * 60 * 1000;
  for (const branch of await prisma.branch.findMany({ select: { id: true, recordingDays: true } })) {
    const old = await prisma.callRecord.findMany({
      where: { branchId: branch.id, recording: { not: null }, startedAt: { lt: new Date(Date.now() - branch.recordingDays * day) } },
      select: { id: true, recording: true },
    });
    for (const call of old) fs.rmSync(path.join(RECORDINGS_DIR, path.basename(call.recording!)), { force: true });
    await prisma.callRecord.updateMany({ where: { id: { in: old.map((c) => c.id) } }, data: { recording: null } });
  }
  const known = new Set(
    (await prisma.callRecord.findMany({ where: { recording: { not: null } }, select: { recording: true } })).map((c) => c.recording)
  );
  for (const file of fs.readdirSync(RECORDINGS_DIR)) {
    const full = path.join(RECORDINGS_DIR, file);
    if (!known.has(file) && Date.now() - fs.statSync(full).mtimeMs > day) fs.rmSync(full, { force: true });
  }
}
