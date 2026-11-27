/**
 * Normalizes URLs for external links and internal demo project routes.
 *
 * Rules:
 * 1. If null, undefined, or empty/whitespace-only, returns null.
 * 2. If it is an intentional internal route path (e.g. "/demo-projects/ecommerce/novacart"),
 *    it trims and preserves it as an internal path.
 * 3. If it already starts with "http://" or "https://", it trims and returns it as-is.
 * 4. If it starts with "//" (protocol-relative), it prepends "https:".
 * 5. Otherwise (e.g. "example.com", "novacart.vercel.app", "www.domain.in"),
 *    it automatically prepends "https://".
 */
export function normalizeExternalUrl(url?: string | null): string | null {
  if (url === undefined || url === null) return null;
  const trimmed = url.trim();
  if (trimmed.length === 0) return null;

  // Preserve intentional internal route paths
  if (trimmed.startsWith("/")) {
    return trimmed;
  }

  // Protocol-relative URLs
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }

  // Already has explicit HTTP or HTTPS protocol
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // Otherwise, automatically prepend https://
  return `https://${trimmed}`;
}

/**
 * Checks whether a normalized URL points to an external site.
 */
export function isExternalUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith("//");
}
