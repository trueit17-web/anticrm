// The nearest SFR client service for a client's address, from the list
// collected off sfr.gov.ru (scripts/sfr_offices.py). "Nearest" means: in the
// client's town or village, otherwise in their district.
import rows from "../data/sfrOffices.json";
import { regionsNamedIn } from "./addressRegion";
import { CITY_REGIONS } from "./cityRegions";
import { normalizeAddress } from "./formatAddress";

// The site's branch slug → the regions that branch serves.
const BRANCH_REGIONS: Record<string, string[]> = {
  adygea: ["Республика Адыгея"], alania: ["Республика Северная Осетия — Алания"], altai: ["Республика Алтай"],
  altaikr: ["Алтайский край"], amur: ["Амурская область"], arkhangelsk: ["Архангельская область", "Ненецкий автономный округ"],
  astrakhan: ["Астраханская область"], bashkortostan: ["Республика Башкортостан"], belgorod: ["Белгородская область"],
  bryansk: ["Брянская область"], buryatia: ["Республика Бурятия"], chechnya: ["Чеченская Республика"],
  chelyabinsk: ["Челябинская область"], chukotka: ["Чукотский автономный округ"], chuvashia: ["Чувашская Республика"],
  dagestan: ["Республика Дагестан"], habarovsk: ["Хабаровский край", "Еврейская автономная область"],
  hmao: ["Ханты-Мансийский автономный округ — Югра"], ingush: ["Республика Ингушетия"], irkutsk: ["Иркутская область"],
  ivanovo: ["Ивановская область"], kaliningrad: ["Калининградская область"], kalmikia: ["Республика Калмыкия"],
  kaluga: ["Калужская область"], kamchatka: ["Камчатский край"], karelia: ["Республика Карелия"],
  kbr: ["Кабардино-Балкарская Республика"], kchr: ["Карачаево-Черкесская Республика"], khakasia: ["Республика Хакасия"],
  kirov: ["Кировская область"], komi: ["Республика Коми"], kostroma: ["Костромская область"],
  krasnodar: ["Краснодарский край"], krasnoyarsk: ["Красноярский край"], kurgan: ["Курганская область"],
  kursk: ["Курская область"], kuzbass: ["Кемеровская область"], lipeck: ["Липецкая область"],
  magadan: ["Магаданская область"], mariel: ["Республика Марий Эл"], mordovia: ["Республика Мордовия"],
  moscow: ["Москва", "Московская область"], murmansk: ["Мурманская область"], nizhnynovgorod: ["Нижегородская область"],
  novgorod: ["Новгородская область"], novosibirsk: ["Новосибирская область"], omsk: ["Омская область"],
  orel: ["Орловская область"], orenburg: ["Оренбургская область"], penza: ["Пензенская область"], perm: ["Пермский край"],
  primorye: ["Приморский край"], pskov: ["Псковская область"], rostov: ["Ростовская область"], ryazan: ["Рязанская область"],
  sakha: ["Республика Саха (Якутия)"], sakhalin: ["Сахалинская область"], samara: ["Самарская область"],
  saratov: ["Саратовская область"], smolensk: ["Смоленская область"], spb: ["Санкт-Петербург", "Ленинградская область"],
  stavropol: ["Ставропольский край"], sverdlovsk: ["Свердловская область"], tambov: ["Тамбовская область"],
  tatarstan: ["Республика Татарстан"], tomsk: ["Томская область"], tula: ["Тульская область"], tuva: ["Республика Тыва"],
  tver: ["Тверская область"], tyumen: ["Тюменская область"], udmurtia: ["Удмуртская Республика"],
  ulyanovsk: ["Ульяновская область"], vladimir: ["Владимирская область"], volgograd: ["Волгоградская область"],
  vologda: ["Вологодская область"], voronezh: ["Воронежская область"], yanao: ["Ямало-Ненецкий автономный округ"],
  yaroslavl: ["Ярославская область"], zabbal: ["Забайкальский край"],
};

const lower = (s: string) => s.toLowerCase().replace(/ё/g, "е");

// "Усть-Лабинском районе" and "усть-лабинский р-н" → "усть-лабинск".
function districtStems(text: string): string[] {
  const t = lower(text);
  if (!/район|р-н|р-он/.test(t)) return [];
  const stems: string[] = [];
  for (const m of t.matchAll(/([а-я-]{3,}(?:ск|цк|н|ов|ев))(?:ий|ый|ой|ом|ем|ого|их|ых)(?=[\s,.)])(?!\s+(?:област|край|крае|края|республик|округ))/g)) {
    stems.push(m[1]);
  }
  return stems;
}

interface Office {
  branch: string;
  address: string;
  city: string;
  districts: Set<string>;
}

let cache: Office[] | null = null;
function offices(): Office[] {
  cache ??= (rows as string[][]).map(([branch, name, address]) => ({
    branch,
    address,
    city: normalizeAddress(address).city,
    districts: new Set([...districtStems(name), ...districtStems(address)]),
  }));
  return cache;
}

export interface NearestSfr {
  // Offices in the client's town (or district), the one on their street first.
  addresses: string[];
  by: "city" | "district";
}

const unique = (list: Office[]) => [...new Set(list.map((o) => o.address))];

function regionOf(address: string, city: string | null | undefined, regionHint?: string): string | null {
  const hinted = regionsNamedIn(regionHint ?? "");
  return hinted.length === 1 ? hinted[0] : ((city && CITY_REGIONS[city]) || regionsNamedIn(address)[0]) ?? null;
}

// Every office serving the client's region, as texts a geocoder can place.
// null = the region can't be told.
export function sfrInRegion(address: string, regionHint?: string): { region: string; offices: { address: string; query: string }[] } | null {
  const region = regionOf(address, normalizeAddress(address).city, regionHint);
  if (!region) return null;
  const list = offices().filter((o) => BRANCH_REGIONS[o.branch]?.includes(region));
  return {
    region,
    offices: unique(list).map((a) => {
      // The site's addresses leave the region out; a branch serving two
      // (Москва and область) doesn't say which, so nothing is added there.
      const served = BRANCH_REGIONS[list.find((o) => o.address === a)!.branch];
      return { address: a, query: served.length === 1 ? `${served[0]}, ${a}` : a };
    }),
  };
}

// `address` is the normalized main address, `cell` the whole uploaded cell.
export function findNearestSfr(address: string, regionHint?: string, cell?: string): NearestSfr | null {
  const { city } = normalizeAddress(address);
  const region = regionOf(address, city, regionHint);
  const special = city === "москва" || city === "санкт-петербург";
  let pool = region ? offices().filter((o) => BRANCH_REGIONS[o.branch]?.includes(region)) : offices();

  if (city) {
    const inCity = pool.filter((o) => o.city === city);
    // Without a region a village name may exist all over the country.
    if (inCity.length && (region || special || new Set(inCity.map((o) => o.branch)).size === 1)) {
      const street = lower(address).match(/(?:ул|пр-т|пер|б-р|ш|наб|пл|проезд)\.? ([^,]+)/)?.[1].split(" ").pop();
      const onStreet = (o: Office) => (street && lower(o.address).includes(street) ? 0 : 1);
      return { addresses: unique([...inCity].sort((a, b) => onStreet(a) - onStreet(b))), by: "city" };
    }
  }
  if (!region) return null;

  const about = [address, ...(cell ?? "").split(";").filter((v) => city && lower(v).includes(city))];
  const stems = new Set(about.flatMap(districtStems));
  pool = pool.filter((o) => [...o.districts].some((d) => stems.has(d)));
  return pool.length ? { addresses: unique(pool), by: "district" } : null;
}
