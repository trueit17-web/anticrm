import { ContactStatus, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { KNOWN_REGIONS, regionsNamedIn } from "../../utils/addressRegion";

// "Частота регионов": how often each region's contacts are handed out. With
// every region at the default they come as they would anyway; a region's
// chance is (its contacts waiting) × (its weight), so 100 makes it come ten
// times as often as the default, 1 ten times less often and 0 not at all.
export const DEFAULT_WEIGHT = 10;

// Free spellings of one region ("омская обл.", "Омская область") share a slider.
export function regionKey(region: string | null): string {
  const text = region?.trim() ?? "";
  if (!text) return "Не указан";
  const named = regionsNamedIn(text);
  if (named.length === 1) return named[0];
  // Anything else: spellings differing only in case are one region.
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

// A "region" of more than three words is a wrongly parsed address — no slider
// for it (some real names are that long).
function isGarbled(key: string): boolean {
  return !KNOWN_REGIONS.has(key) && key.split(/\s+/).filter((word) => !/^[-—–]+$/.test(word)).length > 3;
}

type Db = Prisma.TransactionClient;

async function getWeights(db: Db, branchId: number): Promise<Record<string, number>> {
  const branch = await db.branch.findUnique({ where: { id: branchId }, select: { regionWeights: true } });
  return (branch?.regionWeights ?? {}) as Record<string, number>;
}

// Narrows `where` to one region drawn by weight; unchanged while no slider has
// been moved.
export async function pickRegion(db: Db, branchId: number, where: Prisma.ContactWhereInput) {
  const weights = await getWeights(db, branchId);
  if (Object.values(weights).every((w) => w === DEFAULT_WEIGHT)) return where;
  const groups = await db.contact.groupBy({ by: ["region"], where, _count: { _all: true } });
  if (groups.length === 0) return where;
  const open = groups
    .map((g) => ({ region: g.region, chance: g._count._all * (weights[regionKey(g.region)] ?? DEFAULT_WEIGHT) }))
    .filter((g) => g.chance > 0);
  // Everything waiting is switched off: match nothing.
  if (open.length === 0) return { AND: [where, { id: -1 }] };
  let roll = Math.random() * open.reduce((sum, g) => sum + g.chance, 0);
  let index = 0;
  while (index < open.length - 1 && (roll -= open[index].chance) >= 0) index++;
  return { AND: [where, { region: open[index].region }] };
}

// Contacts waiting in the active bases this branch calls through, by region.
export async function listRegionWeights(branchId: number) {
  const weights = await getWeights(prisma, branchId);
  const groups = await prisma.contact.groupBy({
    by: ["region"],
    where: { status: ContactStatus.NEW, batch: { isActive: true, branchIds: { has: branchId }, ownerId: null } },
    _count: { _all: true },
  });
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(regionKey(g.region), (counts.get(regionKey(g.region)) ?? 0) + g._count._all);
  const all = [...counts];
  return {
    defaultWeight: DEFAULT_WEIGHT,
    // Contacts without a slider still take their share of the calls.
    otherCount: all.filter(([region]) => isGarbled(region)).reduce((sum, [, count]) => sum + count, 0),
    regions: all
      .filter(([region]) => !isGarbled(region))
      .map(([region, count]) => ({ region, count, weight: weights[region] ?? DEFAULT_WEIGHT }))
      .sort((a, b) => b.count - a.count),
  };
}

export async function setRegionWeight(branchId: number, region: string, weight: number) {
  const patch = JSON.stringify({ [region]: weight });
  await prisma.$executeRaw`UPDATE "Branch" SET "regionWeights" = "regionWeights" || ${patch}::jsonb WHERE "id" = ${branchId}`;
}

export async function resetRegionWeights(branchId: number) {
  await prisma.branch.update({ where: { id: branchId }, data: { regionWeights: {} } });
}
