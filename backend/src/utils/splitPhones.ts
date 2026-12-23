// One cell may hold several numbers: "89161234567 89261234567",
// "7916…; 7926…", or glued together. Spaces inside one number
// ("+7 916 123-45-67") stay part of it.

const digitsOf = (s: string) => s.replace(/\D/g, "");

// How many digits a number that starts like this takes.
function fullLength(digits: string): number {
  return digits.startsWith("9") ? 10 : 11;
}

function splitChunk(chunk: string): string[] {
  const text = chunk.trim();
  const total = digitsOf(text).length;
  if (total === 0) return [];
  // A foreign number ("+375 29 123-45-67") is longer than a Russian one.
  if (total <= 11 || (/^\+(?!7)/.test(text) && total <= 15 && text.lastIndexOf("+") === 0)) return [text];

  const found: string[] = [];
  let parts: string[] = [];
  let digits = "";
  for (const token of text.replace(/(?!^)\+/g, " +").split(/\s+/)) {
    parts.push(token);
    digits += digitsOf(token);
    // Several numbers glued into one run of digits.
    while (parts.length === 1 && digits.length >= 2 * fullLength(digits)) {
      found.push(digits.slice(0, fullLength(digits)));
      digits = digits.slice(fullLength(digits));
      parts = [digits];
    }
    if (digits.length >= 10 && digits.length >= fullLength(digits)) {
      found.push(parts.join(" "));
      parts = [];
      digits = "";
    }
  }
  if (digits.length >= 10) found.push(parts.join(" "));
  return found.length ? found : [text];
}

export function splitPhones(raw: string): string[] {
  return raw
    .replace(/\(\s*\d{1,2}\s*\)/g, " ") // "79261234567 (3)" — an occurrence count
    .split(/[;,|/\\\n\r\t]+|\sили\s/i)
    .flatMap(splitChunk);
}
