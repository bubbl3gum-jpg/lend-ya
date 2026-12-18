import tlds from "tlds";

// Local suffix data only. Never visit a URL or rewrite the original message.
const suffixes = new Set<string>([...tlds, "example", "test", "invalid", "localhost", "local", "onion"]);
const commonEndings = new Set(["com", "net", "org", "io", "tw", "app", "dev", "xyz", "info", "ly", "gg", "co", "me"]);

function linkText(body: string) {
  let text = body;
  // Bound decoding even for nested escapes. Handle pasted URL and HTML punctuation.
  for (let i = 0; i < 2; i++) {
    text = text.replace(/(?:%[0-9a-f]{2})+/gi, (part) => {
      try { return decodeURIComponent(part); } catch { return part; }
    });
  }
  return text.normalize("NFKC").toLowerCase()
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/&(?:period|#0*46|#x0*2e);|[․﹒｡]/g, ".")
    .replace(/&(?:sol|#0*47|#x0*2f);|[\\∕⁄]/g, "/")
    .replace(/&(?:colon|#0*58|#x0*3a);/g, ":")
    .replace(/\s+/gu, " ")
    .replace(/ *[([{] *(?:\.|dot|。) *[)\]}] */g, ".")
    .replace(/ +dot +/g, ".")
    .replace(/\.{2,}(?=[\p{L}\d])/gu, ".")
    .replace(/ *[([{] *: *[)\]}] */g, ":");
}

export function containsChatLink(body: string): boolean {
  const text = linkText(body);
  const compact = text.replaceAll(" ", "");
  // Only join arbitrary spaces for strong markers, never for ordinary sentence breaks.
  if (/\b(?:https?|hxxps?)\b/.test(text)) return true;
  if (/(?:h(?:tt|xx)ps?|ftps?|www\d*)[:./。]|\/\/[\p{L}\d\[]/u.test(compact)) return true;
  if (/\b(?:mailto|tel|sms|javascript|data|file|magnet|intent|whatsapp|tg) *:/.test(text)) return true;
  if (/(?:^|\D)(?:\d{1,3}\.){3}\d{1,3}(?!\d)|\[(?:[a-f\d]*:){2,}[a-f\d:.]*\]|localhost[:/]/.test(compact)) return true;

  // Match inside surrounding punctuation, including a trailing slash or full stop.
  // Check each separator independently so multi-label domains work too.
  for (const match of text.matchAll(/(?<=[\p{L}\p{N}\p{M}])( *)([.。/])( *)(?=[\p{L}\p{N}])/gu)) {
    const [, before, separator, after] = match;
    const start = match.index + match[0].length;
    const tail = text.slice(start, start + 128);
    const spaced = tail.match(/^(?:[a-z] ){1,62}[a-z](?![a-z\d])/)?.[0].replaceAll(" ", "");
    if (spaced && suffixes.has(spaced)) return true;
    // Check the complete international suffix first, then an ASCII suffix
    // followed by unspaced text such as "example.com謝謝".
    const label = tail.match(/^[\p{L}\p{M}\p{N}-]+/u)?.[0] ?? "";
    const ending = suffixes.has(label) ? label : label.match(/^[a-z\d-]+/)?.[0];
    if (!ending || (!suffixes.has(ending) && !ending.startsWith("xn--"))) continue;
    const path = /^(?:[/:]|[?#]\S)/.test(tail.slice(ending.length));
    // "AM/PM", station pairs and "Back soon. It ..." are ordinary rental text.
    if (separator === "/" && !commonEndings.has(ending) && !path) continue;
    if (!before && after && !path && (!commonEndings.has(ending) || ending === "me")) continue;
    return true;
  }
  return false;
}
