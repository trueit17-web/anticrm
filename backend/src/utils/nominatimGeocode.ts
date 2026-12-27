// Our own geocoder (Nominatim on OpenStreetMap data): address → coordinates.
// Free and unlimited, but it reads Russian addresses worse than 2GIS does, so
// the query is cleaned up and then shortened until something precise is found.
import { prisma } from "../lib/prisma";
import type { Point } from "./twogisGeocode";

const BASE_URL = process.env.NOMINATIM_URL ?? "http://nominatim:8080";

// Nominatim's rank of the match: 16 and above is a town, a village, a street or
// a house. A district or a region says nothing about where the client is.
const PRECISE_RANK = 16;

export function cleanAddress(address: string): string {
  return (
    address
      .toLowerCase()
      // postal index
      .replace(/(^|[\s,])\d{6}(?=$|[\s,])/g, "$1")
      // flat, office, room — a geocoder only needs the building
      .replace(/(^|[\s,])(квартира|кв|офис|оф|комната|комн|ком|помещение|помещ|пом)(\.\s*|\s+)№?\s*[\d-]+[а-я]?(?=$|[\s,])/g, "$1")
      .replace(/(^|[\s,])(россия|российская федерация|рф)(?=$|[\s,])/g, "$1")
      // «д. 5», «г. Энгельс», «гор. Энгельс»
      .replace(/(^|[\s,])(дом|д)\.?\s*(?=\d)/g, "$1")
      .replace(/(^|[\s,])(город|гор\.|г\.|г(?=\s))\s*/g, "$1")
      .replace(/\s+/g, " ")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .join(", ")
  );
}

// The full address first, then without its last part (flat or house, then the
// street), never shorter than two parts.
export function queriesFor(address: string): string[] {
  const parts = cleanAddress(address).split(", ").filter(Boolean);
  const queries: string[] = [];
  for (let length = parts.length; length >= Math.min(2, parts.length) && queries.length < 4; length--) {
    if (length > 0) queries.push(parts.slice(0, length).join(", "));
  }
  return queries;
}

async function search(query: string): Promise<Point | null> {
  const url = new URL("/search", BASE_URL);
  url.search = new URLSearchParams({ q: query, format: "jsonv2", limit: "1", countrycodes: "ru" }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Nominatim answered ${res.status}`);
  const [item] = (await res.json()) as { lat: string; lon: string; place_rank?: number }[];
  return item && (item.place_rank ?? 0) >= PRECISE_RANK ? { lat: Number(item.lat), lon: Number(item.lon) } : null;
}

// null = not found; undefined = the server didn't answer, which is not remembered.
export async function geocodeOsm(address: string): Promise<Point | null | undefined> {
  const cleaned = cleanAddress(address).slice(0, 500);
  if (!cleaned) return null;
  // Kept apart from 2GIS answers for the same address.
  const query = `osm|${cleaned}`;
  const known = await prisma.geoPoint.findUnique({ where: { query } });
  if (known) return known.lat !== null && known.lon !== null ? { lat: known.lat, lon: known.lon } : null;

  let point: Point | null = null;
  try {
    for (const attempt of queriesFor(cleaned)) {
      point = await search(attempt);
      if (point) break;
    }
  } catch (err) {
    console.warn("Nominatim request failed", err instanceof Error ? err.message : err);
    return undefined;
  }
  await prisma.geoPoint.upsert({ where: { query }, create: { query, lat: point?.lat, lon: point?.lon }, update: {} });
  return point;
}
