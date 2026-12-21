import { regionFromAddress, regionsNamedIn } from "./addressRegion";
import { expandAbbreviations } from "./expandAbbreviations";
// "Прозвон": contacts are called in a rolling east → west schedule, by the
// operators' clock (Europe/Kyiv, same zone the ТФ shifts use). A contact's
// time group comes from its "Регион"; contacts of a group only enter the
// call queue while the group's window is open. Regions outside the lists (or
// without a region) are never restricted.

export type TimeGroup = "SIBERIA" | "URAL" | "EUROPE" | "OTHER";

export const OPERATORS_TIME_ZONE = "Europe/Kyiv";

export interface CallWindow {
  group: TimeGroup;
  label: string;
  // Operators' clock, minutes since midnight; start inclusive, end exclusive.
  // null = no restriction.
  window: { startMin: number; endMin: number } | null;
  windowText: string;
}

const H = (h: number) => h * 60;

export const CALL_WINDOWS: CallWindow[] = [
  {
    group: "SIBERIA",
    label: "Сибирь (Томск, Новосибирск, Красноярск, Кемерово, Барнаул, Омск)",
    window: { startMin: H(8), endMin: H(10) },
    windowText: "08:00–10:00",
  },
  {
    group: "URAL",
    label: "Урал и Поволжье (Челябинск, Тюмень, Свердловск, Башкортостан, Пермь, Оренбург, Курган, Ульяновск, Удмуртия, Самара, Саратов, Астрахань, ХМАО, ЯНАО)",
    window: { startMin: H(8), endMin: H(13) },
    windowText: "08:00–13:00",
  },
  {
    group: "EUROPE",
    label: "Центр и Европа (Ярославская … Московская, Питер, Мурманск, Архангельск, Коми, Карелия, Калининград, Смоленск, Курск)",
    window: { startMin: H(13), endMin: H(24) },
    windowText: "после 13:00",
  },
  { group: "OTHER", label: "Прочие / регион не указан", window: null, windowText: "без ограничений" },
];

// [stem, canonical name] pairs. Stems are matched against the lower-cased
// region/address text ("Томская область", "новосибирская", "Респ. Башкортостан").
const GROUP_REGIONS: Record<Exclude<TimeGroup, "OTHER">, [string, string][]> = {
  SIBERIA: [
    ["томск", "Томская область"], ["новосибирск", "Новосибирская область"], ["красноярск", "Красноярский край"],
    ["кемеров", "Кемеровская область"], ["кузбасс", "Кемеровская область"], ["алтайск", "Алтайский край"],
    ["барнаул", "Алтайский край"], ["омск", "Омская область"],
  ],
  URAL: [
    ["челябинск", "Челябинская область"], ["тюмен", "Тюменская область"], ["свердловск", "Свердловская область"],
    ["екатеринбург", "Свердловская область"], ["башкортостан", "Башкортостан"], ["башкир", "Башкортостан"],
    ["перм", "Пермский край"], ["оренбург", "Оренбургская область"], ["курган", "Курганская область"],
    ["ульяновск", "Ульяновская область"], ["удмурт", "Удмуртия"], ["самар", "Самарская область"],
    ["астрахан", "Астраханская область"], ["саратов", "Саратовская область"],
    ["ханты", "Ханты-Мансийский автономный округ — Югра"], ["хмао", "Ханты-Мансийский автономный округ — Югра"],
    ["югра", "Ханты-Мансийский автономный округ — Югра"], ["ямало", "Ямало-Ненецкий автономный округ"],
    ["янао", "Ямало-Ненецкий автономный округ"],
  ],
  EUROPE: [
    ["ярослав", "Ярославская область"], ["чуваш", "Чувашия"], ["тульск", "Тульская область"],
    ["твер", "Тверская область"], ["тамбов", "Тамбовская область"], ["ставрополь", "Ставропольский край"],
    ["рязан", "Рязанская область"], ["ростов", "Ростовская область"], ["татарстан", "Татарстан"],
    ["мордов", "Мордовия"], ["марий", "Марий Эл"], ["адыге", "Адыгея"], ["псков", "Псковская область"],
    ["пенз", "Пензенская область"], ["орлов", "Орловская область"], ["новгородск", "Новгородская область"],
    ["нижегород", "Нижегородская область"], ["нижний новгород", "Нижегородская область"], ["липецк", "Липецкая область"], ["краснодар", "Краснодарский край"],
    ["костром", "Костромская область"], ["киров", "Кировская область"], ["калуж", "Калужская область"],
    ["иванов", "Ивановская область"], ["воронеж", "Воронежская область"], ["вологод", "Вологодская область"],
    ["волгоград", "Волгоградская область"], ["владимир", "Владимирская область"], ["брянск", "Брянская область"],
    ["белгород", "Белгородская область"], ["санкт-петербург", "Санкт-Петербург"], ["петербург", "Санкт-Петербург"],
    ["питер", "Санкт-Петербург"], ["ленинградск", "Ленинградская область"], ["москов", "Московская область"],
    ["москва", "Москва"],
    ["мурманск", "Мурманская область"], ["республика коми", "Республика Коми"], ["респ. коми", "Республика Коми"],
    ["архангельск", "Архангельская область"], ["калининград", "Калининградская область"], ["карели", "Республика Карелия"],
    ["смоленск", "Смоленская область"], ["курск", "Курская область"],
  ],
};

function matchRegion(text: string | null | undefined): { group: TimeGroup; name: string } | null {
  let r = expandAbbreviations(text ?? "").trim().toLowerCase();
  if (!r) return null;
  if (r === "коми") r = "республика коми";
  for (const group of ["SIBERIA", "URAL", "EUROPE"] as const) {
    const hit = GROUP_REGIONS[group].find(([stem]) => r.includes(stem));
    if (hit) return { group, name: hit[1] };
  }
  return null;
}

export function timeGroupForRegion(region: string | null | undefined): TimeGroup {
  return matchRegion(region)?.group ?? "OTHER";
}

const ADDRESS_LABELS = ["адрес", "адреса", "адрес клиента", "адреса клиента", "address"];
const REGION_LABELS = ["регион", "область", "обл", "обл.", "регион/область", "область/регион", "регион (область)", "край", "субъект", "регионы по адресам", "регион по адресам", "регионы по адресу", "регион по адресу", "регион прописки", "регионы", "region"];

// Pulls the "Регион: …" value back out of a flattened extraInfo string.
export function extractRegion(extraInfo: string | null | undefined): string | null {
  if (!extraInfo) return null;
  for (const part of extraInfo.split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) continue;
    if (REGION_LABELS.includes(part.slice(0, sep).trim().toLowerCase())) {
      return part.slice(sep + 1).trim() || null;
    }
  }
  return null;
}

const kyivClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: OPERATORS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function operatorsMinutesNow(now: Date = new Date()): number {
  const parts = kyivClock.formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

export function isGroupOpen(group: TimeGroup, now: Date = new Date()): boolean {
  const w = CALL_WINDOWS.find((c) => c.group === group)?.window;
  if (!w) return true;
  const min = operatorsMinutesNow(now);
  return min >= w.startMin && min < w.endMin;
}

export function openGroups(now: Date = new Date()): TimeGroup[] {
  return CALL_WINDOWS.filter((c) => isGroupOpen(c.group, now)).map((c) => c.group);
}

function extractLabeled(extraInfo: string | null | undefined, labels: string[]): string | null {
  if (!extraInfo) return null;
  for (const part of extraInfo.split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) continue;
    if (labels.includes(part.slice(0, sep).trim().toLowerCase())) return part.slice(sep + 1).trim() || null;
  }
  return null;
}

// An uploaded address cell is a ";"-separated list of spellings, which the
// flattened extraInfo continues with unlabelled parts.
function extractAddress(extraInfo: string | null | undefined): string | null {
  if (!extraInfo) return null;
  const variants: string[] = [];
  let inside = false;
  for (const part of extraInfo.split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) {
      if (inside) variants.push(part.trim());
      continue;
    }
    inside = variants.length === 0 && ADDRESS_LABELS.includes(part.slice(0, sep).trim().toLowerCase());
    if (inside) variants.push(part.slice(sep + 1).trim());
  }
  return variants.filter(Boolean).join("; ") || null;
}

// Bump when the rules change: contacts classified by an older version are
// re-checked at server start.
export const REGION_RULE_VERSION = 3;

// The "Регион" column wins when it names one region. Otherwise (no column,
// "Несколько регионов", "Регион не распознан") the region is that of the
// address the parser picks as the main one.
export function resolveRegion(extraInfo: string | null | undefined): { region: string | null; group: TimeGroup } {
  const column = extractLabeled(extraInfo, REGION_LABELS);
  const useless = !column || /несколько|не распознан|отсутствует/i.test(column);
  if (!useless && (matchRegion(column) || regionsNamedIn(column).length === 1)) {
    // One spelling per region: "пермский край", "Пермский край" and "край пермский".
    const named = regionsNamedIn(column);
    const region = named.length === 1 ? named[0] : expandAbbreviations(column);
    return { region, group: timeGroupForRegion(region) };
  }
  const district = extractLabeled(extraInfo, ["район"]);
  const region = regionFromAddress(extractAddress(extraInfo), district) ?? (useless ? null : column);
  return { region, group: timeGroupForRegion(region) };
}
