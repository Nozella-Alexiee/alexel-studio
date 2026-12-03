// Helper encode/decode HTTP Basic Auth yang aman untuk UTF-8 (non-Latin1) dan token tak valid.

export function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `Basic ${btoa(bin)}`;
}

export function decodeBasicAuth(header: string): [string, string] {
  try {
    const trimmed = header.trim();
    if (!trimmed) return ["", ""];
    if (/^[a-z]+\s+/i.test(trimmed) && !/^basic\s+/i.test(trimmed)) return ["", ""];
    const raw = trimmed.replace(/^basic\s+/i, "").trim();
    if (!raw) return ["", ""];
    const bin = atob(raw);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      decoded = bin;
    }
    const idx = decoded.indexOf(":");
    return idx < 0 ? [decoded, ""] : [decoded.slice(0, idx), decoded.slice(idx + 1)];
  } catch {
    return ["", ""];
  }
}
