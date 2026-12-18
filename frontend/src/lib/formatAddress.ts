// Normalizes the client address shown in the call card. Rules:
// docs/address-normalization.md. An uploaded cell usually holds several
// ";"-separated spellings of the address (and sometimes other addresses), so
// the cell is split, every variant parsed, and the most repeated one wins.
// (\b doesn't work with Cyrillic, hence the explicit space/comma handling.)

import { expandAbbreviations } from "./expandAbbreviations";

interface Parsed {
  district: string;
  settlementType: string;
  settlement: string;
  streetType: string;
  street: string;
  house: string;
  corpus: string;
  building: string;
  flat: string;
}

export interface NormalizedAddress {
  main: string;
  // Other, different addresses found in the same cell.
  others: string[];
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
  х: "х.", хутор: "х.",
};

// Cities recognised even without "г." — the region capitals and the towns of
// the regions being called. Cities written as "г. X" anywhere in the same cell
// are recognised too.
const KNOWN_CITIES = [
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
const NOT_AN_ADDRESS = /(^|[\s,])(uk\d*|бэк|сервисн\S*|компани\S*|ооо|пао|офис)(?=[\s,.]|$)/;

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

function preprocess(variant: string): string {
  let t = ` ${expandAbbreviations(variant).toLowerCase()} `.replace(/ё/g, "е");
  // Excel turned "8/1" into the date "08.янв".
  t = t.replace(/(\d{1,2})\.(янв|фев|мар|апр|май|июн|июл|авг|сен|окт|ноя|дек)\.?/g, (_m, d, mon) => `${Number(d)}/${MONTHS[mon]}`);
  t = t.replace(/\sот\s+\d{1,2}[\s./]\d{1,2}[\s./]\d{2,4}.*$/, " ");
  // Country / region codes around the postal index, then the index itself.
  t = t.replace(/(^|[\s,])643[\s,]+(?=\d{6})/g, "$1");
  t = t.replace(/(\d{6})[\s,]+74(?=[\s,])/g, "$1");
  t = t.replace(/(^|[^\d])\d{6}(?!\d)/g, "$1 ");
  t = t.replace(/(^|[\s,])(россия|российская федерация|рф|rus|ru)(?=[\s,.]|$)/g, "$1");
  t = t.replace(/№/g, " ");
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
  t = t.replace(/(^|[\s,])(?:обл\.?|область)(?=[\s,.]|$)/g, "$1 ");
  t = t.replace(/(^|[\s,])[а-я-]+(?:ой|ей)\s+(?:области|края)(?=[\s,.]|$)/g, "$1, ");
  t = t.replace(/(^|[\s,])нас(?:еленный|\.)?\s*пункт(?=[\s,.]|$)/g, "$1 ");
  t = t.replace(/ростов[\s_]+на[\s_]+дону/g, "ростов-на-дону");
  // A lone region adjective opening the line: "челябинская магнитогорск …".
  t = t.replace(/^[\s,.-]*[а-я-]+ская\s+(?=\S)/, " ");
  return t.replace(/\s+/g, " ").trim();
}

// Cities written as "г. X" / "X г" somewhere in the cell.
function citiesInCell(variants: string[]): string[] {
  const found = new Set<string>(KNOWN_CITIES.map((c) => c.replace(/ё/g, "е")));
  for (const v of variants) {
    const re = /(?:^|[\s,])г\.\s*([а-я-]{3,})(?=\s*(?:,|$|ул|пр|пер))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(v.toLowerCase().replace(/ё/g, "е")))) found.add(m[1]);
  }
  // Longest first, so "великий новгород" beats "новгород".
  return [...found].sort((a, b) => b.length - a.length);
}

function parseVariant(variant: string, cities: string[]): Parsed | null {
  let text = preprocess(variant);
  if (!text || NOT_AN_ADDRESS.test(` ${text} `)) return null;

  const p: Parsed = {
    district: "", settlementType: "", settlement: "", streetType: "", street: "",
    house: "", corpus: "", building: "", flat: "",
  };

  // 1. Known city, wherever it stands (with its "г" before or after).
  for (const city of cities) {
    const re = new RegExp(`(^|[\\s,])(?:(?:г|гор|город)\\.?\\s*)?${city}(?:\\s+(?:г|гор)\\.?(?=[\\s,]|$))?(?=[\\s,.]|$)`);
    const m = re.exec(text);
    if (!m) continue;
    const before = text.slice(0, m.index).trim().split(/[\s,]+/).pop()?.replace(/\.$/, "") ?? "";
    if (STREET_TYPES[before]) continue; // "пл. москва" is a street name
    p.settlement = city;
    p.settlementType = "г.";
    text = text.slice(0, m.index) + `${m[1]}, ` + text.slice(m.index + m[0].length);
    // Drop later repeats of the same city.
    text = text.replace(new RegExp(`(^|[\\s,])(?:(?:г|гор|город)\\.?\\s*)?${city}(?:\\s+г\\.?)?(?=[\\s,.]|$)`, "g"), "$1,");
    break;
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
    if (w === "набережная" && buf.length === 0 && endsName) {
      buf.push(w);
      continue;
    }

    if (STREET_TYPES[w]) {
      const type = STREET_TYPES[w];
      if (pendingStreet && buf.length) closePending();
      if (pendingPlace) closePending();
      if (buf.length && !pendingStreet) {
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
    if (!p.corpus && numbers.length >= 2 && numbers[0] !== numbers[1]) p.corpus = numbers.shift()!;
    p.flat = numbers.shift()!;
  }
  if (p.flat === "0") p.flat = "";

  if (/[a-z]/.test(p.street)) return null;
  if (!p.street && !p.house) return null;
  return p;
}

function format(p: Parsed): string {
  const out: string[] = [];
  const isCity = p.settlementType === "г.";
  if (p.district && !isCity) out.push(`${capitalizeName(p.district)} р-н`);
  if (p.settlement) out.push(`${p.settlementType} ${capitalizeName(p.settlement)}`);
  if (p.street) out.push(`${p.streetType} ${capitalizeName(p.street)}`);
  if (p.house) out.push(`д. ${p.house}`);
  if (p.corpus) out.push(`корп. ${p.corpus}`);
  if (p.building) out.push(`стр. ${p.building}`);
  if (p.flat) out.push(`кв. ${p.flat}`);
  return out.join(", ");
}

// Fields compared when deciding that two variants are the same address. The
// street is compared by its last word ("карла маркса" = "маркса").
function keys(p: Parsed): string[] {
  return [p.settlement, p.street.split(" ").pop() ?? "", p.house, p.flat];
}

// True when `part` says nothing that contradicts `full`.
function fitsInto(part: string[], full: string[]): boolean {
  return part.every((v, i) => !v || v === full[i]);
}

const filled = (p: Parsed) => [p.settlement, p.street, p.house, p.flat].filter(Boolean).length;

export function normalizeAddress(cell: string): NormalizedAddress {
  const variants = cell.split(";").map((v) => v.trim()).filter(Boolean);
  const cities = citiesInCell(variants);
  const parsed = variants
    .map((v, order) => ({ p: parseVariant(v, cities), order }))
    .filter((x): x is { p: Parsed; order: number } => x.p !== null)
    .filter((x) => x.p.street && x.p.house);
  if (parsed.length === 0) return { main: variants[0] ?? cell, others: [] };

  // Group equal addresses, fullest first, so partial spellings join them.
  const groups: { p: Parsed; key: string[]; votes: number; order: number }[] = [];
  for (const x of [...parsed].sort((a, b) => filled(b.p) - filled(a.p) || a.order - b.order)) {
    const key = keys(x.p);
    const group = groups.find((g) => fitsInto(key, g.key));
    if (group) {
      group.votes++;
      group.order = Math.min(group.order, x.order);
      // Fill details the representative spelling lacks.
      if (!group.p.corpus && x.p.corpus) group.p.corpus = x.p.corpus;
      // "ул." is the default guess — an explicit type from another spelling wins.
      if (group.p.streetType === "ул." && x.p.streetType !== "ул.") group.p.streetType = x.p.streetType;
    } else {
      groups.push({ p: { ...x.p }, key, votes: 1, order: x.order });
    }
  }
  groups.sort((a, b) => b.votes - a.votes || filled(b.p) - filled(a.p) || a.order - b.order);

  const [best, ...rest] = groups;
  return { main: format(best.p), others: rest.map((g) => format(g.p)) };
}
