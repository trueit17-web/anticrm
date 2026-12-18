import { createHash } from "crypto";
import { prisma } from "../lib/prisma";

interface CleanedAddress {
  qc?: number;
  region_with_type?: string | null;
  region_type?: string | null;
  city_with_type?: string | null;
  settlement_with_type?: string | null;
  street_with_type?: string | null;
  house?: string | null;
  block_type?: string | null;
  block?: string | null;
  flat?: string | null;
}

// DaData writes "г Дзержинск", "пр-кт Ленина" — bring it to the card's style.
function dotted(part: string): string {
  return part
    .replace(/^(г|ул|пер|с|п|ш|наб|пл|х) /, "$1. ")
    .replace(/^д /, "дер. ")
    .replace(/^пр-кт /, "пр-т ");
}

function format(a: CleanedAddress): string | null {
  // qc 0 = recognised with confidence; anything else is a guess.
  if (a.qc !== 0 || !a.house) return null;
  const city = a.city_with_type ?? (a.region_type === "г" ? a.region_with_type : null);
  const place = [city, a.settlement_with_type].filter((v): v is string => !!v);
  if (!place.length || (!a.street_with_type && !a.settlement_with_type)) return null;
  const out = [...place, a.street_with_type].filter((v): v is string => !!v).map(dotted);
  out.push(`д. ${a.house}`);
  if (a.block) out.push(`${a.block_type === "стр" ? "стр." : "корп."} ${a.block}`);
  if (a.flat) out.push(`кв. ${a.flat}`);
  return out.join(", ");
}

// Paid DaData standardization (https://dadata.ru/api/clean/address/). The free
// suggestions API must not be used here: its terms forbid automatic
// processing. Returns null when there are no keys, the request fails or DaData
// isn't sure; only real answers are cached.
export async function cleanAddress(
  query: string,
  apiKey: string | null,
  secretKey: string | null
): Promise<string | null> {
  const hash = createHash("sha256").update(query.toLowerCase()).digest("hex");
  const cached = await prisma.addressCleanCache.findUnique({ where: { hash } });
  if (cached) return cached.result;
  if (!apiKey || !secretKey) return null;

  try {
    const res = await fetch("https://cleaner.dadata.ru/api/v1/clean/address", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Token ${apiKey}`,
        "X-Secret": secretKey,
      },
      body: JSON.stringify([query]),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.warn(`DaData clean/address: HTTP ${res.status}`);
      return null;
    }
    const [cleaned] = (await res.json()) as CleanedAddress[];
    if (!cleaned) return null;
    const result = format(cleaned);
    await prisma.addressCleanCache.upsert({ where: { hash }, create: { hash, result }, update: { result } });
    return result;
  } catch {
    return null;
  }
}
