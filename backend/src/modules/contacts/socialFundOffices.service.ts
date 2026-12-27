import { prisma } from "../../lib/prisma";
import { extractCity } from "../../utils/extractCity";
import { findCapitalForRegion } from "../../utils/regionCapitals";
import { findNearestSfr, sfrInRegion } from "../../utils/sfrOffices";
import { distanceKm, Point } from "../../utils/twogisGeocode";
import { stripPostalIndex } from "../../utils/stripPostalIndex";

// The DB's @unique on `city` is case-sensitive, so "Москва" and "москва"
// would otherwise both insert fine — but lookupSocialFundAddress matches
// case-insensitively, so two such rows would be ambiguous. Checked
// explicitly here instead of relying on the DB constraint.
export class DuplicateCityError extends Error {}

async function findByCityInsensitive(city: string, excludeId?: number) {
  return prisma.socialFundOffice.findFirst({
    where: { city: { equals: city, mode: "insensitive" }, ...(excludeId ? { id: { not: excludeId } } : {}) },
  });
}

export function listSocialFundOffices() {
  return prisma.socialFundOffice.findMany({ orderBy: { city: "asc" } });
}

// Powers the editor modal: the table can be thousands of rows, so it's
// searched server-side (city OR address contains, case-insensitive) and
// capped. `limit` is the max rows returned; the caller learns there are more
// matches from `hasMore` and narrows the search.
export async function searchSocialFundOffices(search: string, limit: number) {
  const where = search
    ? {
        OR: [
          { city: { contains: search, mode: "insensitive" as const } },
          { address: { contains: search, mode: "insensitive" as const } },
        ],
      }
    : {};
  const offices = await prisma.socialFundOffice.findMany({
    where,
    orderBy: { city: "asc" },
    take: limit + 1,
  });
  const hasMore = offices.length > limit;
  return { offices: hasMore ? offices.slice(0, limit) : offices, hasMore };
}

// Powers the admin page's count display — the full list can be thousands
// of rows, too many to render, so the page only shows how many there are
// plus a download link (see exportSocialFundOfficesCsv below).
export function countSocialFundOffices() {
  return prisma.socialFundOffice.count();
}

export async function createSocialFundOffice(city: string, address: string) {
  if (await findByCityInsensitive(city)) throw new DuplicateCityError();
  return prisma.socialFundOffice.create({ data: { city, address: stripPostalIndex(address) } });
}

export async function updateSocialFundOffice(
  id: number,
  data: { city?: string; address?: string }
) {
  if (data.city && (await findByCityInsensitive(data.city, id))) throw new DuplicateCityError();
  const patch = { ...data, ...(data.address !== undefined ? { address: stripPostalIndex(data.address) } : {}) };
  const result = await prisma.socialFundOffice.updateMany({ where: { id }, data: patch });
  if (result.count === 0) return null;
  return prisma.socialFundOffice.findUnique({ where: { id } });
}

export async function deleteSocialFundOffice(id: number) {
  const result = await prisma.socialFundOffice.deleteMany({ where: { id } });
  return result.count > 0;
}

// A city/address starting with =, +, - or @ would otherwise be interpreted
// as a formula when the export is opened in Excel/Sheets — prefixing with a
// literal quote (Excel's own "treat as text" convention) neutralizes that.
function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// Builds the downloadable CSV for the admin page. Prefixed with a UTF-8 BOM
// (﻿) so Excel opens Cyrillic text correctly instead of mangling it.
export async function exportSocialFundOfficesCsv(): Promise<string> {
  const offices = await listSocialFundOffices();
  const lines = ["Город,Адрес", ...offices.map((o) => `${csvField(o.city)},${csvField(o.address)}`)];
  return "﻿" + lines.join("\r\n");
}

async function findOfficeByCity(city: string) {
  return prisma.socialFundOffice.findFirst({ where: { city: { equals: city, mode: "insensitive" } } });
}

const PARALLEL = 8;
const NEAREST_SHOWN = 3;

// The offices of the client's region closest to their address, by straight line.
// null = can't be done properly, so the town/district match is used instead.
// Address → coordinates, by whichever geocoder the branch uses.
export type Geocode = (address: string) => Promise<Point | null | undefined>;

export async function nearestByDistance(address: string, geocode: Geocode, regionHint?: string) {
  const found = address ? sfrInRegion(address, regionHint) : null;
  if (!found || found.offices.length === 0) return null;
  const named = address.toLowerCase().includes(found.region.toLowerCase());
  const client = await geocode(named ? address : `${found.region}, ${address}`);
  if (!client) return null;

  const placed: { address: string; point: Point }[] = [];
  for (let i = 0; i < found.offices.length; i += PARALLEL) {
    const chunk = found.offices.slice(i, i + PARALLEL);
    const points = await Promise.all(chunk.map((o) => geocode(o.query)));
    // Without an answer for some office the "nearest" could be a wrong one.
    if (points.includes(undefined)) return null;
    points.forEach((point, j) => point && placed.push({ address: chunk[j].address, point }));
  }
  if (placed.length === 0) return null;
  return placed
    .map((o) => ({ address: o.address, km: distanceKm(client, o.point) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, NEAREST_SHOWN)
    .map((o) => ({ address: o.address, km: Math.round(o.km * 10) / 10 }));
}

// `city` is null when no city could be parsed out of the address at all;
// `address` is null if nothing in the admin-curated (regional-capital-only)
// list matches that city either — the frontend renders the same "не
// найден" state for both. Only capitals are kept in the table, so a client
// in a smaller town/district falls back to their region's capital office
// (via the separate "Регион" field, when the caller has it) instead of
// coming back empty.
export async function lookupSocialFundAddress(
  rawAddress: string,
  regionHint?: string,
  cell?: string,
  geo?: { by: "2gis" | "osm"; geocode: Geocode } | null
): Promise<{
  city: string | null;
  address: string | null;
  others?: string[];
  by?: "city" | "district" | "2gis" | "osm";
  // When a geocoder chose: the closest offices with their distances, nearest first.
  nearest?: { address: string; km: number }[];
}> {
  if (geo) {
    const byDistance = await nearestByDistance(rawAddress, geo.geocode, regionHint);
    if (byDistance) return { city: null, address: byDistance[0].address, by: geo.by, nearest: byDistance };
  }

  const nearest = findNearestSfr(rawAddress, regionHint, cell);
  if (nearest) {
    const [address, ...others] = nearest.addresses;
    return { city: null, address, others: others.slice(0, 9), by: nearest.by };
  }

  // Not in the collected list: the admin-curated table, then the regional one.
  const city = extractCity(rawAddress);
  if (city) {
    const office = await findOfficeByCity(city);
    if (office) return { city, address: office.address };
  }

  if (regionHint) {
    const capital = findCapitalForRegion(regionHint);
    if (capital) {
      const office = await findOfficeByCity(capital);
      if (office) return { city: capital, address: office.address };
    }
  }

  return { city, address: null };
}

// Minimal RFC-4180 CSV reader (quoted fields, "" escapes, CRLF) — enough for
// the "Город,Адрес" file produced by exportSocialFundOfficesCsv.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

// Bulk-loads "Город,Адрес" rows: a city that already exists (case-insensitive)
// gets its address updated, new ones are added. Header row is skipped.
export async function importSocialFundOfficesCsv(text: string) {
  const rows = parseCsv(text);
  if (rows.length && /^город$/i.test(rows[0][0].trim())) rows.shift();

  let added = 0;
  let updated = 0;
  let skipped = 0;
  const seen = new Set<string>();
  for (const [rawCity, rawAddress] of rows) {
    const city = rawCity?.trim();
    const address = stripPostalIndex((rawAddress ?? "").trim());
    if (!city || !address || seen.has(city.toLowerCase())) {
      skipped++;
      continue;
    }
    seen.add(city.toLowerCase());
    const existing = await findByCityInsensitive(city);
    if (existing) {
      if (existing.address !== address) {
        await prisma.socialFundOffice.update({ where: { id: existing.id }, data: { address } });
        updated++;
      }
    } else {
      await prisma.socialFundOffice.create({ data: { city, address } });
      added++;
    }
  }
  return { added, updated, skipped };
}
