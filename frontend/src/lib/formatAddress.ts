// Normalizes the client address shown in the call card. Rules:
// docs/address-normalization.md.
// The same file lives in frontend/src/lib and backend/src/utils (separate Docker
// build contexts) — edit both, together with knownCities and russianCities. An uploaded cell usually holds several
// ";"-separated spellings of the address (and sometimes other addresses), so
// the cell is split, every variant parsed, and the most repeated one wins.
// (\b doesn't work with Cyrillic, hence the explicit space/comma handling.)

import { expandAbbreviations } from "./expandAbbreviations";
import { CITY_REGIONS } from "./cityRegions";
import { KNOWN_CITIES } from "./knownCities";
import { RUSSIAN_CITIES } from "./russianCities";

interface Parsed {
  district: string;
  settlementType: string;
  settlement: string;
  streetType: string;
  street: string;
  locality: string; // a place named without any type, kept as written
  house: string;
  corpus: string;
  building: string;
  flat: string;
  // The corpus is a guess from bare numbers ("35 45 24"), not written as one.
  corpusGuessed?: boolean;
}

export interface NormalizedAddress {
  main: string;
  // Other, different addresses found in the same cell.
  others: string[];
  // The town or village of the main address, lower case ("" if none).
  city: string;
  // No confident result: no house/street found, or no town at all.
  unclear: boolean;
}

const STREET_TYPES: Record<string, string> = {
  ул: "ул.", улица: "ул.",
  "пр-кт": "пр-т", "пр-т": "пр-т", проспект: "пр-т", просп: "пр-т", пр: "пр-т",
  пер: "пер.", переулок: "пер.",
  "б-р": "б-р", бульвар: "б-р", бул: "б-р",
  ш: "ш.", шоссе: "ш.",
  наб: "наб.", набережная: "наб.",
  пл: "пл.", площадь: "пл.",
  проезд: "проезд", "пр-д": "проезд",
  мкр: "мкр", "мкр-н": "мкр", мкрн: "мкр", микрорайон: "мкр", "м-н": "мкр",
  тракт: "тракт", аллея: "аллея", тупик: "туп.", туп: "туп.",
  квартал: "кв-л", "кв-л": "кв-л",
};

const SETTLEMENT_TYPES: Record<string, string> = {
  г: "г.", гор: "г.", город: "г.",
  п: "п.", пос: "п.", поселок: "п.", "посёлок": "п.",
  с: "с.", село: "с.",
  дер: "дер.", деревня: "дер.",
  пгт: "пгт", рп: "пгт",
  "ст-ца": "ст-ца", станица: "ст-ца",
  х: "х.", хутор: "х.", хут: "х.", ст: "ст-ца",
  сл: "сл.",
};

// Cities recognised even without "г." — the region capitals and the towns of
// the regions being called. Cities written as "г. X" anywhere in the same cell
// are recognised too.
const MAJOR_CITIES = [
  // Towns of ДНР and Харьковская область — recognised so they can be excluded.
  "донецк", "макеевка", "горловка", "мариуполь", "енакиево", "краматорск", "славянск", "дружковка", "торез", "харцызск", "дебальцево", "ясиноватая", "докучаевск", "амвросиевка", "новоазовск", "волноваха",
  "харьков", "изюм", "купянск", "балаклея", "чугуев", "лозовая", "богодухов", "мерефа", "люботин", "змиев",
  "москва", "санкт-петербург", "новосибирск", "екатеринбург", "казань", "нижний новгород", "челябинск",
  "самара", "омск", "ростов-на-дону", "уфа", "красноярск", "воронеж", "пермь", "волгоград", "краснодар",
  "саратов", "тюмень", "тольятти", "ижевск", "барнаул", "ульяновск", "иркутск", "хабаровск", "ярославль",
  "владивосток", "махачкала", "томск", "оренбург", "кемерово", "новокузнецк", "рязань", "астрахань",
  "пенза", "липецк", "киров", "чебоксары", "тула", "калининград", "курск", "ставрополь", "улан-удэ",
  "тверь", "магнитогорск", "иваново", "брянск", "белгород", "сургут", "владимир", "архангельск", "калуга",
  "чита", "смоленск", "курган", "орел", "орёл", "череповец", "вологда", "саранск", "тамбов", "кострома",
  "новгород", "великий новгород", "псков", "йошкар-ола", "сыктывкар", "петрозаводск", "мурманск",
  "златоуст", "миасс", "копейск", "озерск", "озёрск", "троицк", "снежинск", "трехгорный", "трёхгорный",
  "кыштым", "сатка", "южноуральск", "чебаркуль", "еманжелинск", "коркино", "аша", "миньяр", "сим",
  "куса", "бакал", "юрюзань", "катав-ивановск", "усть-катав", "верхний уфалей", "нязепетровск", "карабаш",
  "пласт", "карталы", "верхнеуральск", "касли", "нижний тагил", "каменск-уральский",
];

const MONTHS: Record<string, number> = {
  янв: 1, фев: 2, мар: 3, апр: 4, май: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12,
};

const LOWERCASE_WORDS = new Set(["лет", "им", "им.", "имени", "на", "года", "и"]);
const UPPERCASE_WORDS = new Set(["влксм", "снт", "гск", "кмк", "ммк", "чтз", "аэс"]);

const NUMBER = /^\d+[а-я]?(?:\/\d*[а-я0-9]+)?(?:-\d+[а-я]?){0,2}$/;
const NOT_AN_ADDRESS = /(^|[\s,])(uk\d*|put\d*|tal\d*|пвз|бэк|сервисн\S*|компани\S*|ооо|пао|офис)(?=[\s,.]|$)/;

function capitalizeName(name: string): string {
  return name
    .split(" ")
    .map((word, wi) => {
      if (UPPERCASE_WORDS.has(word)) return word.toUpperCase();
      if (wi > 0 && LOWERCASE_WORDS.has(word)) return word;
      if (/^\d/.test(word)) return word; // "50-летия", "5-я"
      if (/^([а-я]\.)+$/.test(word)) return word.toUpperCase(); // initials
      return word
        .split("-")
        .map((p, i) => (i > 0 && LOWERCASE_WORDS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
        .join("-");
    })
    .join(" ");
}

const REPUBLICS =
  "татарстан|башкортостан|башкирия|крым|коми|карелия|мордовия|марий эл|чувашия|чувашская|удмуртия|удмуртская|дагестан|адыгея|якутия|саха|бурятия|калмыкия|хакасия|тыва|чеченская|ингушетия|кабардино-балкарская|карачаево-черкесская|северная осетия(?:\\s*-\\s*алания)?";

// The first adjective is a street or district name ("дегунинская ул",
// "ковровский р-н"), so it must not be dropped as a region.
const STARTS_WITH_NAME =
  /^[\s,.-]*(?:[а-я-]+\s+)?[а-я-]+(?:ая|ий|ый|ой)\s+(?:ул|улица|пр-кт|пр-т|пр|проспект|пер|переулок|б-р|бульвар|ш|шоссе|наб|набережная|проезд|тракт|аллея|туп|р-н|р-он|район|мкр)(?=[\s,.]|$)/;

const LOOKALIKES: Record<string, string> = {
  a: "а", c: "с", e: "е", o: "о", p: "р", x: "х", y: "у", k: "к", m: "м", t: "т", b: "в", h: "н",
};

function preprocess(variant: string): string {
  let t = ` ${expandAbbreviations(variant).toLowerCase()} `.replace(/ё/g, "е");
  // Latin look-alikes typed inside a Russian word ("воpонежская").
  t = t.replace(/[a-zа-я]{2,}/g, (w) => (/[а-я]/.test(w) ? w.replace(/[aceopxykmtbh]/g, (c) => LOOKALIKES[c]) : w));
  t = t.replace(/(^|[\s,])р\.\s*п\.?(?=[\s,])/g, "$1пгт ");
  // "ул.бр никитиных" — братьев.
  t = t.replace(/(^|[\s,.])бр\.?\s+(?=[а-я]{4,})/g, "$1братьев ");
  // "2й детский" → "2-й детский".
  t = t.replace(/(^|[\s,.])(\d{1,2})(й|я|е)(?=\s+[а-я])/g, "$1$2-$3");
  t = t.replace(/(^\s*|,\s*)слобода\s+/g, "$1сл. ");
  t = t.replace(/([а-я]+(?:ский|цкий))\s+р\.?(?=\s+[а-я]{3,})/g, "$1 р-н");
  // Excel turned "8/1" into the date "08.янв".
  t = t.replace(/(\d{1,2})\.(янв|фев|мар|апр|май|июн|июл|авг|сен|окт|ноя|дек)\.?/g, (_m, d, mon) => `${Number(d)}/${MONTHS[mon]}`);
  t = t.replace(/\sот\s+\d{1,2}[\s./]\d{1,2}[\s./]\d{2,4}.*$/, " ");
  // Labels inside the cell; "район: дзержинск" often names the city itself.
  t = t.replace(/(^|[\s,])адрес\s*:/g, "$1");
  t = t.replace(/(^|[\s,])(?:р-н|район)\s*:\s*(?:г\.\s*)?([а-я-]+(?: [а-я-]+)?)(?=\s*(?:[,.]|$))/g, (m, sep, name) =>
    ALL_CITIES.has(name) ? `${sep}г. ${name}` : m
  );
  t = t.replace(/(^|[\s,])(?:л|лен|ленинск)(?:\.\s*|\s+)комсомола/g, "$1ленинского комсомола");
  // Country / region codes around the postal index, then the index itself.
  t = t.replace(/(^|[\s,])643[\s,]+(?=\d{6})/g, "$1");
  t = t.replace(/(\d{6})[\s,]+74(?=[\s,])/g, "$1");
  t = t.replace(/(643[\s,]+\d{6})[\s,]+\d{2}(?=[\s,])/g, "$1");
  t = t.replace(/(\d{6})[\s,]+\d{2}(?=\s*,)/g, "$1");
  t = t.replace(/(край[\s,]+\d{6})\s+\d{2}(?=\s)/g, "$1");
  // Register codes between the index and the street: "410005 саратов г 259 посадского".
  t = t.replace(/(\d{6})((?:[\s,]+(?:0|\d{3,4})){1,2})(?=[\s,]+[а-я])/g, "$1");
  t = t.replace(/(^|[\s,])г\s+(?:0|\d{3,4})(?=\s+[а-я])/g, "$1г");
  t = t.replace(/(^|[^\d])\d{6,8}(?!\d)/g, "$1 ");
  t = t.replace(/(^|[\s,])(россия|российская федерация|рф|rus|ru)(?=[\s,.]|$)/g, "$1");
  t = t.replace(/№\s*квартиры\s*\/?\s*(?:№\s*офиса)?/g, " кв ");
  t = t.replace(/№/g, " ");
  t = t.replace(/_/g, " ");
  t = t.replace(/\([^)]*\)?/g, " ");
  t = t.replace(/ростов-н[\/-]д(?:ону)?/g, "ростов-на-дону");
  t = t.replace(/ниж\.?\s*новгор(?:од)?(?![а-я])/g, "нижний новгород");
  t = t.replace(/(^|[\s,])р\s+н(?=[\s,.]|$)/g, "$1р-н");
  // Administrative wrappers that add nothing to a postal address.
  t = t.replace(/(^|[\s,])вн\.?\s*тер\.?\s*г\.?/g, "$1");
  t = t.replace(/(^|[\s,])(?:муниципальный|городской)\s+округ\s+[а-я-]+/g, "$1");
  t = t.replace(/(^|[\s,])(?:г\.\s*о\.|мо\s)\s*(?=[а-я])/g, "$1");
  t = t.replace(/(^|[\s,])пр\.?\s+кт(?=[\s,.]|$)/g, "$1пр-кт");
  t = t.replace(/(^|[\s,])(?:н\.\s*п\.|нп(?=[\s,]))/g, "$1");
  t = t.replace(/(?:а\.\s*окр\.\s*|ао\.?\s+)?(?:ханты-мансийский|ямало-ненецкий)\s+(?:автономный округ|ао)(?:\s*-\s*югра)?(?:\s+ао)?/g, " ");
  t = t.replace(/(^|[\s,])(?:внутригородской\s+)?округ\s+[а-я-]+(?:ий|ый)(?=\s*,)/g, "$1");
  t = t.replace(/[а-я-]+\s+внутригородской\s+округ/g, " ");
  t = t.replace(/(^|[\s,])край\.?\s+[а-я-]+(?:ский|цкий)(?=[\s,]|$)/g, "$1");
  t = t.replace(/(^|[\s,])(?:край|рб|татарстн)(?=\s*[\s,])/g, "$1");
  // "17-а" / "22 лит.д" → one house token.
  t = t.replace(/(\d+)\s*-\s*([а-д])(?![а-я])/g, "$1$2");
  t = t.replace(/(\d+)\s*,?\s*лит(?:ера|\.)?\s*([а-д])(?![а-я])/g, "$1$2");
  t = t.replace(/(^|[\s,])общ\.(?=[\s,]|$)/g, "$1");
  t = t.replace(/р-(?:н|он)\./g, "р-н ");
  // "ул.труда" → "ул. труда" (but keep initials like "ю.а." readable).
  t = t.replace(/\./g, ". ");
  // "4 а" / "19/а" / "27, а," → one house token.
  t = t.replace(/(\d+)\s*\/\s*([а-г])(?=[\s,.\-]|$)/g, "$1$2");
  t = t.replace(/(\d+)\s+([абв])(?=[\s,\-]|$)/g, "$1$2");
  t = t.replace(/(\d+)\s*,\s*([абв])\s*(?=,)/g, "$1$2");
  // "41кв 99" / "10кв3" / "д7"
  t = t.replace(/(\d+[а-я]?)\s*(кв|корп|стр)(?=[.\s\d])/g, "$1 $2");
  t = t.replace(/(^|[\s,])(кв|корп|стр|дом|д)(?=\d)/g, "$1$2 ");
  // Region: "челябинская обл(асть)", "обл. челябинская", "краснодарский край".
  t = t.replace(/(^|[\s,])[а-я-]+(?:ая|ий)\s+(?:обл\.?|область|край)(?=[\s,.]|$)/g, "$1, ");
  t = t.replace(/(^|[\s,])(?:обл\.?|область)\s+[а-я-]+(?:ая|ой)(?=[\s,.]|$)/g, "$1, ");
  // Any other "<region> обл." spelling ("калуж.обл", "смол. обл") — but not a
  // city that merely stands before the word.
  t = t.replace(/(^|[\s,])([а-я-]{3,})\.?\s*обл\.?(?![а-я])/g, (m, sep, word) => (ALL_CITIES.has(word) ? m : `${sep}, `));
  t = t.replace(/(^|[\s,])(?:обл\.?|область)(?=[\s,.]|$)/g, "$1 ");
  t = t.replace(/(^|[\s,])[а-я-]+(?:ой|ей)\s+(?:области|края)(?=[\s,.]|$)/g, "$1, ");
  t = t.replace(/(^|[\s,])нас(?:еленный|\.)?\s*пункт(?=[\s,.]|$)/g, "$1 ");
  t = t.replace(/ростов[\s_]+на[\s_]+дону/g, "ростов-на-дону");
  t = t.replace(/(^|[\s,])\d{0,2}\s*(?:область|обл\.?)(?=[\s,.]|$)/g, "$1 ");
  t = t.replace(new RegExp(`(^|[\\s,])(?:(?:респ\\.?|республика)\\s*(?:${REPUBLICS})|(?:${REPUBLICS})\\s+(?:респ\\.?|республика))(?=[\\s,.]|$)`, "g"), "$1, ");
  t = t.replace(new RegExp(`^[\\s,.-]*(?:${REPUBLICS}|[а-я-]+ (?:край|округ)|хмао|янао|югра)(?=[\\s,])`), " ");
  // A lone region adjective opening the line: "челябинская магнитогорск …".
  if (!STARTS_WITH_NAME.test(t)) t = t.replace(/^[\s,.-]*(?:[а-я-]+(?:ская|цкая|ский|цкий)\s+)+(?=[а-я-]+[\s,])/, (m) =>
    m.split(/[\s,.-]+(?=[а-я])/).some((w) => ALL_CITIES.has(w.trim())) ? m : " "
  );
  return dropDistrictAfterCity(t.replace(/\s+/g, " ").trim());
}

// City districts named like an adjective ("саратов волжский ул.мичурина").
const CITY_DISTRICTS =
  "волжский|кировский|ленинский|октябрьский|фрунзенский|заводской|железнодорожный|советский|центральный|индустриальный|кировский|московский|ленинградский|дзержинский|первомайский|промышленный|самарский|северный|южный|западный|восточный|калининский|красноармейский|привокзальный|пролетарский|нагорный|орджоникидзевский|тракторозаводский|засвияжский|заволжский";
// An adjective before these is a street ("ленинский пр-кт"); before "ул" a district.
const STREET_WORD = /^(?:пр-кт|пр-т|просп|проспект|пр|пер|переулок|ш|шоссе|б-р|бульвар|наб|пл|площадь|проезд|тракт|мкр|аллея)$/;

function dropDistrictAfterCity(t: string): string {
  return t.replace(new RegExp(`(^|[\\s,])([а-я-]{3,})\\s+(${CITY_DISTRICTS})(?:\\s+(?:округ|район|р-н))?(?=[\\s,])\\s*,?\\s*([а-я.-]*)`, "g"), (m, sep, city, _d, next) =>
    ALL_CITIES.has(city) && next && !STREET_WORD.test(next.replace(/\.$/, "")) ? `${sep}${city} ${next}` : m
  );
}

const ALL_CITIES = new Set([...RUSSIAN_CITIES, ...KNOWN_CITIES, ...MAJOR_CITIES].map((c) => c.replace(/ё/g, "е")));

// Cities written as "г. X" somewhere in the cell, on top of the known ones.
function citiesInCell(variants: string[]): Set<string> {
  const found = new Set<string>();
  for (const v of variants) {
    const re = /(?:^|[\s,])г\.\s*([а-я-]{3,})(?=\s*(?:,|$|ул|пр|пер))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(v.toLowerCase().replace(/ё/g, "е")))) found.add(m[1]);
  }
  return found;
}

// The first city named in the text. A word that is also a street name is
// skipped when the context says so ("ул. москва", "артем ул", "артема 5").
function findCity(text: string, inCell: Set<string>): { name: string; start: number; end: number } | null {
  const words = [...text.matchAll(/[^\s,]+/g)].map((m) => ({ w: m[0].replace(/\.+$/, ""), start: m.index!, end: m.index! + m[0].length }));
  const marker = /^(г|гор|город)$/;
  for (let i = 0; i < words.length; i++) {
    for (const size of [3, 2, 1]) {
      if (i + size > words.length) continue;
      let name = words.slice(i, i + size).map((x) => x.w).join(" ");
      let start = words[i].start;
      const glued = /^(?:г|гор)\.(.+)$/.exec(name); // "г.пермь"
      if (glued) name = glued[1];
      if (!ALL_CITIES.has(name) && !inCell.has(name)) continue;
      const before = words[i - 1]?.w ?? "";
      const after = words[i + size]?.w ?? "";
      const afterNext = words[i + size + 1]?.w ?? "";
      const marked = !!glued || marker.test(before) || marker.test(after);
      // "советский воронеж": the city district in front of a big city.
      if (!marked && /(ий|ый|ой)$/.test(name) && MAJOR_CITIES.includes(after)) continue;
      if (STREET_TYPES[before]) continue;
      // "п. заречный" is a village even though a town shares the name.
      if (!marked && before !== "ст" && SETTLEMENT_TYPES[before]) continue;
      // "нововоронеж набережная 34": the city, then Набережная street.
      if (!marked && STREET_TYPES[after] && after !== "набережная" && !/^[а-я]{3,}/.test(afterNext)) continue;
      if (!marked && /^\d/.test(after) && !/^[а-я]{2,}/.test(afterNext)) continue;
      let end = words[i + size - 1].end;
      if (marker.test(before)) start = words[i - 1].start;
      if (marker.test(after)) end = words[i + size].end;
      if (text[end] === ".") end++;
      return { name, start, end };
    }
  }
  return null;
}

// Streets whose type spellings usually leave out, by city.
const KNOWN_STREET_TYPES: Record<string, string> = {
  "дзержинск|ленинского комсомола": "пр-т",
};

function parseVariant(variant: string, cities: Set<string>, cityHint: string): Parsed | null {
  let text = preprocess(variant);
  if (!text || NOT_AN_ADDRESS.test(` ${text} `)) return null;

  const p: Parsed = {
    district: "", settlementType: "", settlement: "", streetType: "", street: "", locality: "",
    house: "", corpus: "", building: "", flat: "",
  };

  // 1. Known city, wherever it stands (with its "г" before or after).
  const city = findCity(text, cities);
  if (city) {
    p.settlement = city.name;
    p.settlementType = "г.";
    // Region / district adjectives in front of the city add nothing.
    const head = text
      .slice(0, city.start)
      .replace(/[а-я-]+(?:ский|цкий|ская|цкая)(?=[\s,])(?!\s+(?:р-н|р-он|район|ул|пр|пер|ш|шоссе|наб|мкр)(?![а-я]))/g, "")
      .replace(/(^|[\s,])\d{1,2}(?=[\s,]*$)/, "$1");
    const escaped = city.name.replace(/-/g, "\\-");
    const repeats = new RegExp(`(^|[\\s,])(?:(?:г|гор|город)\\.?\\s*)?${escaped}(?:\\s+г\\.?)?(?=[\\s,.]|$)`, "g");
    text = `${head}, ${text.slice(city.end).replace(repeats, "$1,")}`;
  }

  // 2. Token scan. "," ends a name.
  const words = text.replace(/,/g, " , ").split(/\s+/);
  const letter = (w: string | undefined) => !!w && /^[а-я]\.$/.test(w) && w !== "к.";
  const tokens = words
    .map((w, i) => {
      const initial =
        letter(w) && (letter(words[i - 1]) || letter(words[i + 1]) || /^(им\.?|имени)$/.test(words[i - 1] ?? ""));
      return initial ? w : w.replace(/\.+$/, "").replace(/^[.\-:]+/, "");
    })
    .filter((w) => w && w !== "-");

  let buf: string[] = [];
  const loose: string[] = []; // numbers not labelled as house / flat / …
  const isWord = (w: string | undefined) =>
    !!w && w !== "," && !NUMBER.test(w) && !STREET_TYPES[w] && !SETTLEMENT_TYPES[w] && !/^(д|дом|кв|квартира|корп|корпус|кор|к|стр|строение|р-н|р-он|район)$/.test(w);

  const setStreet = (type: string, name: string) => {
    if (!p.street && name) {
      p.street = name;
      p.streetType = type;
    }
  };
  // Words that ended without a type: a street if a number follows.
  const flush = (numberFollows: boolean) => {
    if (buf.length === 0) return;
    const name = buf.join(" ");
    buf = [];
    if (/(ский|цкий)$/.test(name) && !numberFollows) return; // district without "р-н"
    if (numberFollows) setStreet("ул.", name);
  };

  let pendingStreet = "";
  let pendingPlace = "";

  const closePending = () => {
    if (pendingStreet && buf.length) {
      setStreet(pendingStreet, buf.join(" "));
      buf = [];
    } else if (pendingPlace && buf.length) {
      if (!p.settlement) {
        p.settlement = buf.join(" ");
        p.settlementType = pendingPlace;
      }
      buf = [];
    }
    pendingStreet = "";
    pendingPlace = "";
  };

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    const next = tokens[i + 1];
    const nextIsNumber = !!next && NUMBER.test(next);

    if (w === ",") {
      if (pendingStreet || pendingPlace) {
        if (buf.length) closePending();
      } else {
        let j = i + 1;
        while (tokens[j] === ",") j++;
        const after = tokens[j];
        // "труда, 161" keeps the words as the street; "труда, ул" keeps them for the type.
        if (after && (STREET_TYPES[after] || SETTLEMENT_TYPES[after])) continue;
        flush(!!after && (NUMBER.test(after) || /^(д|дом)$/.test(after)));
      }
      continue;
    }

    if ((w === "д" || w === "дом") && nextIsNumber) {
      closePending();
      flush(true);
      p.house = next!;
      i++;
      continue;
    }
    if (/^(кв|квартира)$/.test(w)) {
      closePending();
      flush(true);
      if (nextIsNumber) {
        if (!p.flat) p.flat = next!;
        i++;
      }
      continue;
    }
    if (/^(корп|корпус|кор|к)$/.test(w) && next && /^(\d+[а-я]?|[а-д])$/.test(next)) {
      closePending();
      flush(true);
      p.corpus = next;
      i++;
      continue;
    }
    if (/^(стр|строение)$/.test(w) && nextIsNumber) {
      closePending();
      p.building = next!;
      i++;
      continue;
    }
    if (/^(р-н|р-он|район)$/.test(w)) {
      if (buf.length) p.district = p.district || buf.pop()!;
      else if (isWord(next)) {
        p.district = p.district || next!;
        i++;
      }
      continue;
    }

    if (w === "микрорайон" || w === "мкр") {
      if (buf.length === 0 && i > 0 && NUMBER.test(tokens[i - 1]) && loose[loose.length - 1] === tokens[i - 1]) {
        setStreet("мкр", loose.pop()!);
        continue;
      }
    }

    const endsName = !next || next === "," || NUMBER.test(next) || next === "д" || next === "дом";
    if (w === "набережная" && buf.length === 0 && (endsName || !!STREET_TYPES[next!])) {
      buf.push(w);
      continue;
    }

    if (STREET_TYPES[w]) {
      const type = STREET_TYPES[w];
      if (pendingStreet && buf.length) closePending();
      if (pendingPlace) closePending();
      const prefixOfNext = isWord(next);
      if (buf.length && !pendingStreet && prefixOfNext) {
        if (!p.locality) p.locality = buf.join(" ");
        buf = [];
        pendingStreet = type;
      } else if (buf.length && !pendingStreet) {
        // postfix: "курчатова ул"
        setStreet(type, buf.join(" "));
        buf = [];
      } else pendingStreet = type;
      continue;
    }

    if (SETTLEMENT_TYPES[w] || (w === "д" && isWord(next))) {
      const type = SETTLEMENT_TYPES[w] ?? "дер.";
      if (pendingStreet && buf.length) closePending();
      if (pendingPlace && buf.length) {
        closePending();
        continue; // "п путь октября п"
      }
      if (buf.length) {
        if (!p.settlement) {
          p.settlement = buf.join(" ");
          p.settlementType = type;
        }
        buf = [];
      } else if (isWord(next)) pendingPlace = type;
      continue;
    }

    if (NUMBER.test(w)) {
      // "терновка 70 лет октября": the number is part of the name, not a house.
      if (next === "лет" && /^\d+$/.test(w)) {
        buf.push(w);
        continue;
      }
      // "8 марта", "40 лет октября", "5-я линия": part of a street name.
      const startsName = buf.length === 0 && !p.street && isWord(next) && !/^[а-д]$/.test(next!);
      if (startsName && /^\d+$/.test(w)) {
        buf.push(w);
        continue;
      }
      if (buf.length === 1 && /^(им|имени)$/.test(buf[0])) {
        buf.push(w);
        continue;
      }
      closePending();
      flush(true);
      loose.push(w);
      continue;
    }

    buf.push(w);
  }
  closePending();
  flush(false);

  // 3. Numbers: "19-10" is house-flat; three bare numbers are house, corpus, flat.
  const numbers = loose.flatMap((n) => n.split("-"));
  if (!p.house && numbers.length) p.house = numbers.shift()!;
  if (!p.flat && numbers.length) {
    if (!p.corpus && numbers.length >= 2 && numbers[0] !== numbers[1]) {
      p.corpus = numbers.shift()!;
      p.corpusGuessed = true;
    }
    p.flat = numbers.shift()!;
  }
  if (p.flat === "0") p.flat = "";
  if (!p.settlement && cityHint) {
    p.settlement = cityHint;
    p.settlementType = "г.";
  }
  p.streetType = KNOWN_STREET_TYPES[`${p.settlement}|${p.street}`] ?? p.streetType;

  if (/[a-z]/.test(p.street)) return null;
  if (!p.street && !p.house) return null;
  return p;
}

function format(p: Parsed): string {
  const out: string[] = [];
  const isCity = p.settlementType === "г.";
  if (p.district && !isCity) out.push(`${capitalizeName(p.district)} р-н`);
  if (p.settlement) out.push(`${p.settlementType} ${capitalizeName(p.settlement)}`);
  if (p.locality) out.push(capitalizeName(p.locality));
  if (p.street) out.push(`${p.streetType} ${capitalizeName(p.street)}`);
  if (p.house) out.push(`д. ${p.house}`);
  if (p.corpus && p.corpus !== "0") out.push(`корп. ${p.corpus}`);
  if (p.building) out.push(`стр. ${p.building}`);
  if (p.flat) out.push(`кв. ${p.flat}`);
  return out.join(", ");
}

// Fields compared when deciding that two variants are the same address. The
// street is compared by its last word ("карла маркса" = "маркса").
function keys(p: Parsed): string[] {
  return [p.settlement, p.street.split(" ").pop() ?? "", p.flat];
}

// "27/2" and "27 корп. 2" are one house; a spelling that simply leaves the
// corpus out ("27") also matches one that has it.
function sameHouse(a: Parsed, b: Parsed): boolean {
  const full = (p: Parsed) => (p.corpus && p.corpus !== "0" ? `${p.house}/${p.corpus}` : p.house);
  return full(a) === full(b) || (a.house === b.house && (!a.corpus || !b.corpus));
}

// True when `part` says nothing that contradicts `full`.
function fitsInto(part: string[], full: string[]): boolean {
  return part.every((v, i) => !v || v === full[i]);
}

const filled = (p: Parsed) => [p.settlement, p.street, p.house, p.flat, p.corpus].filter(Boolean).length;

// Spellings are separated by ";", "||" or line breaks. Some files tag each with
// the register it came from: "ГИБДД РФ 2020 03 VE: 614068 г пермь …".
// Everything before the first ":" in capitals is the source, not the address;
// a lone capitalised label ("РАЙОН: …") is left alone.
const SOURCE_PREFIX = /^\s*(?:[A-ZА-ЯЁ0-9._-]+(?: +[A-ZА-ЯЁ0-9._-]+)+|[A-ZА-ЯЁ._-]*[0-9][A-ZА-ЯЁ0-9._-]*|(?!(?:АДРЕС|АДРЕСА|РАЙОН|ГОРОД|ОБЛАСТЬ|РЕГИОН|УЛИЦА|ДОМ|КВАРТИРА|ИНДЕКС|КРАЙ|РЕСПУБЛИКА|СЕЛО|ПОСЕЛОК|ОБЛ|ГОР)\s*:)[A-ZА-ЯЁ._-]{3,})(?: *- *[A-ZА-ЯЁ0-9._]+)*\s*:\s*/;

export interface Spelling {
  text: string;
  // Newer registers are more trustworthy than the ones of the 2000s–2010s.
  weight: number;
}

export function splitSpellings(cell: string): Spelling[] {
  return cell
    .split(/;|\|\||\n/)
    .map((raw) => {
      const tag = SOURCE_PREFIX.exec(raw);
      const year = tag ? Math.max(...(tag[0].match(/(?:19|20)\d{2}/g) ?? ["0"]).map(Number)) : 0;
      return { text: raw.replace(SOURCE_PREFIX, "").trim(), weight: year >= 2020 ? 2 : 1 };
    })
    .filter((s) => s.text);
}

// `district` is the file's separate "Район" column: when it holds a city name,
// it supplies the city an address leaves out.
// The file's own "Регион" column (e.g. "Регион прописки") says which spellings
// are the client's: ones in a town of another region are only a fallback.
function regionStem(region: string | null | undefined): string {
  const word = (region ?? "").toLowerCase().replace(/ё/g, "е").match(/[а-я-]{4,}/g)?.find((w) => !/^(республика|область|край|автономный|округ|федеральный|город)$/.test(w));
  const stem = word ? word.replace(/(ская|ский|цкая|цкий|ая|ий|ой)$/, "") : "";
  // "Несколько регионов" and the like name no region.
  return stem && REGION_NAMES.some((name) => name.includes(stem)) ? stem : "";
}

const REGION_NAMES = [...new Set(Object.values(CITY_REGIONS))].map((r) => r.toLowerCase().replace(/ё/g, "е"));

const FOREIGN = /(?:^|[\s,])(?:казахстан|беларусь|белоруссия|украина|узбекистан|армения|азербайджан|киргизия|кыргызстан|таджикистан|молдова|грузия|литва|латвия|эстония|туркменистан)(?=[\s,]|$)/;

export function normalizeAddress(cell: string, district?: string | null, regionHint?: string | null): NormalizedAddress {
  const hint = (district ?? "").toLowerCase().replace(/ё/g, "е").replace(/^\s*(?:г\.|г\s|город\s)\s*/, "").replace(/[\s.,]+$/, "").trim();
  const cityHint = ALL_CITIES.has(hint) ? hint : "";
  let spellings = splitSpellings(cell);
  // Other countries' registers: only if nothing else is left.
  const domestic = spellings.filter((s) => !FOREIGN.test(s.text.toLowerCase()));
  if (domestic.length) spellings = domestic;
  const variants = spellings.map((s) => s.text);
  const cities = citiesInCell(variants);
  const stem = regionStem(regionHint);
  const parsedAll = variants
    .map((v, order) => ({ p: parseVariant(v, cities, cityHint), order, weight: spellings[order].weight }))
    .filter((x): x is { p: Parsed; order: number; weight: number } => x.p !== null);
  // A spelling whose town is known to lie in the stated region counts more.
  if (stem) {
    for (const x of parsedAll) if (CITY_REGIONS[x.p.settlement]?.toLowerCase().includes(stem)) x.weight += 2;
  }
  const inHintedRegion = (x: { p: Parsed }) => {
    const region = CITY_REGIONS[x.p.settlement];
    return !stem || !region || region.toLowerCase().includes(stem);
  };
  const parsed = (parsedAll.some((x) => x.p.house && inHintedRegion(x)) ? parsedAll.filter(inHintedRegion) : parsedAll)
    .filter((x) => x.p.house)
    // "пермь 224 53": a town's name taken for a street, with no town found.
    .filter((x) => x.p.settlement || !ALL_CITIES.has(x.p.street.toLowerCase().replace(/^(?:ул|пр-кт|пер|ш)\.\s*/, "")));
  // Villages often have no streets: accept "п. Заречный, д. 51" when no
  // spelling in the cell names one.
  const withStreet = parsed.filter((x) => x.p.street);
  const usable = withStreet.length
    ? withStreet
    : parsed.filter((x) => x.p.settlement && x.p.settlementType !== "г.");
  if (usable.length === 0) return { main: variants[0] ?? cell, others: [], city: "", unclear: true };

  // Group equal addresses, fullest first, so partial spellings join them.
  const groups: { p: Parsed; key: string[]; votes: number; order: number; explicitCorpus: boolean; slashes: Set<string> }[] = [];
  for (const x of [...usable].sort((a, b) => filled(b.p) - filled(a.p) || a.order - b.order)) {
    const key = keys(x.p);
    const group = groups.find((g) => fitsInto(key, g.key) && sameHouse(x.p, g.p));
    if (group) {
      group.votes += x.weight;
      group.order = Math.min(group.order, x.order);
      if (x.p.corpus && !x.p.corpusGuessed) group.explicitCorpus = true;
      if (x.p.house.includes("/")) group.slashes.add(x.p.house);
      // Fill details the representative spelling lacks.
      // "27/2" turns into "27, корп. 2" when another spelling says so.
      if (!group.p.corpus && x.p.corpus) {
        if (group.p.house === `${x.p.house}/${x.p.corpus}`) group.p.house = x.p.house;
        group.p.corpus = x.p.corpus;
        group.p.corpusGuessed = x.p.corpusGuessed;
      }
      // "ул." is the default guess — an explicit type from another spelling wins.
      if (group.p.streetType === "ул." && x.p.streetType !== "ул.") group.p.streetType = x.p.streetType;
    } else {
      groups.push({
        p: { ...x.p },
        key,
        votes: x.weight,
        order: x.order,
        explicitCorpus: !!x.p.corpus && !x.p.corpusGuessed,
        slashes: new Set(x.p.house.includes("/") ? [x.p.house] : []),
      });
    }
  }
  // "35/45" written with a slash somewhere and a corpus never named as one: a
  // corner house, not a corpus guessed from bare numbers.
  for (const g of groups) {
    const slash = `${g.p.house}/${g.p.corpus}`;
    if (g.p.corpus && !g.explicitCorpus && g.slashes.has(slash)) {
      g.p.house = slash;
      g.p.corpus = "";
    }
  }
  // On equal votes a spelling that names the town or village wins.
  groups.sort((a, b) => b.votes - a.votes || Number(!!b.p.settlement) - Number(!!a.p.settlement) || filled(b.p) - filled(a.p) || a.order - b.order);

  // Spellings without the town may be the majority: take the town's name from
  // a variant that agrees on the house.
  const top = groups[0];
  if (!top.p.settlement) {
    // The same address: the house agrees, or the "street" swallowed that town's name.
    const named = groups.findIndex(
      (g) => g.p.settlement && (sameHouse(g.p, top.p) || top.p.street.includes(g.p.settlement))
    );
    if (named > 0) groups.unshift(...groups.splice(named, 1));
  }

  const [best, ...rest] = groups;
  return { main: format(best.p), others: rest.map((g) => format(g.p)), city: best.p.settlement, unclear: !best.p.settlement };
}
