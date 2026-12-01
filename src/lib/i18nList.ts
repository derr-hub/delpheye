/** A list from the texts (returnObjects): a list, or an object of numbered items, or nothing — never a crash. */
export function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (v && typeof v === "object") return Object.values(v as Record<string, unknown>).map(String);
  return [];
}
