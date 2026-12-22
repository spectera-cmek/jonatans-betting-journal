// ?next= efter inloggning får bara peka inom appen. Ren funktion, körs i webbläsaren.

const BASE = "http://app.invalid";

export function safeNext(next: string | null): string {
  // Webbläsaren läser \ som / och stryker tabb/radbrytning, så "/\ond.se" och
  // "/<tabb>/ond.se" blir en annan värd.
  if (!next?.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f]/.test(next)) return "/";
  try {
    const url = new URL(next, BASE);
    // "/.//ond.se" normaliseras till sökvägen "//ond.se".
    if (url.origin !== BASE || url.pathname.startsWith("//")) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}
