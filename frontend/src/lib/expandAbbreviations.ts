// Spellings from uploaded bases that stand for the full name:
// "нижегород.обл." → "Нижегородская область", "г.н.новгород" → "г. Нижний Новгород".
export function expandAbbreviations(text: string): string {
  return text
    .replace(/нижегород(?:ская)?[.\s]*обл(?:асть|\.|(?![а-я]))/gi, "Нижегородская область")
    .replace(/(^|[\s,.;:])(?:г\.?\s*)н\.\s*новгород/gi, "$1г. Нижний Новгород")
    .replace(/(^|[\s,.;:])н\.\s*новгород/gi, "$1Нижний Новгород");
}

