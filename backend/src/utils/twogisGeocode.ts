// 2GIS Geocoder API: address → coordinates. Every successful answer is paid,
// so answers are kept in GeoPoint and each address is asked about only once.
import { prisma } from "../lib/prisma";

export interface Point {
  lat: number;
  lon: number;
}

// A match on a whole region or district says nothing about where the client is.
const PRECISE_TYPES = ["building", "street", "road", "crossroad"];
const PRECISE_AREAS = ["city", "settlement", "place", "division"];

interface GeocodeItem {
  type?: string;
  subtype?: string;
  point?: Point;
}

// null = 2GIS doesn't know the address; undefined = no answer (key, limit,
// network), which is not remembered.
export async function geocode(address: string, key: string): Promise<Point | null | undefined> {
  const query = address.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 500);
  if (!query) return null;
  const known = await prisma.geoPoint.findUnique({ where: { query } });
  if (known) return known.lat !== null && known.lon !== null ? { lat: known.lat, lon: known.lon } : null;

  let point: Point | null;
  try {
    const url = new URL("https://catalog.api.2gis.com/3.0/items/geocode");
    url.search = new URLSearchParams({ q: query, fields: "items.point", key }).toString();
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const body = (await res.json()) as { meta?: { code?: number }; result?: { items?: GeocodeItem[] } };
    const code = body.meta?.code;
    if (code !== 200 && code !== 404) {
      console.warn(`2GIS geocoder answered ${code ?? res.status}`);
      return undefined;
    }
    const item = body.result?.items?.[0];
    const precise =
      !!item && (PRECISE_TYPES.includes(item.type ?? "") || (item.type === "adm_div" && PRECISE_AREAS.includes(item.subtype ?? "")));
    point = precise && item.point ? { lat: item.point.lat, lon: item.point.lon } : null;
  } catch (err) {
    console.warn("2GIS geocoder request failed", err instanceof Error ? err.message : err);
    return undefined;
  }
  await prisma.geoPoint.upsert({
    where: { query },
    create: { query, lat: point?.lat, lon: point?.lon },
    update: {},
  });
  return point;
}

export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
