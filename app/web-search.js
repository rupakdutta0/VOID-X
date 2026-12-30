// VOID-X v6.0.2 — Built-in Privacy-Friendly Web Search (app/web-search.js)
// Zero API key required (DuckDuckGo HTML/Lite), RAM-only (zero disk writes),
// strict http/https URL validation, and <untrusted_external_data> wrapping.

const { stripHiddenInstructions, wrapUntrustedData } = require("./gatekeeper");
const { validateBrowserUrl } = require("./browser-engine");

const DDG_HTML_URL = "https://html.duckduckgo.com/html/";
const MAX_RESULTS_LIMIT = 10;

function decodeHtmlEntities(raw) {
  return String(raw || "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    });
}

function cleanSnippetText(htmlFragment) {
  const preStripped = stripHiddenInstructions(String(htmlFragment || ""));
  const withoutTags = preStripped.replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(withoutTags);
  return stripHiddenInstructions(decoded).replace(/\s+/g, " ").trim();
}

function unwrapDuckDuckGoUrl(rawHref) {
  const href = decodeHtmlEntities(String(rawHref || "").trim());
  if (!href) return "";
  try {
    const abs = href.startsWith("//")
      ? "https:" + href
      : href.startsWith("/")
        ? "https://duckduckgo.com" + href
        : href;
    const parsed = new URL(abs);
    if (
      parsed.hostname.endsWith("duckduckgo.com") &&
      (parsed.pathname === "/l/" || parsed.pathname === "/l")
    ) {
      const target = parsed.searchParams.get("uddg");
      if (target) {
        const cleanTarget = /^https?%3A/i.test(target)
          ? decodeURIComponent(target)
          : target;
        return validateBrowserUrl(cleanTarget);
      }
      return "";
    }
    // Skip DuckDuckGo ad redirects (/y.js)
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname.includes("y.js")) {
      return "";
    }
    return validateBrowserUrl(abs);
  } catch {
    return "";
  }
}

function parseDuckDuckGoHtml(html, maxResults = 5) {
  const cap = Math.max(1, Math.min(MAX_RESULTS_LIMIT, Number(maxResults) || 5));
  const raw = String(html || "");
  const results = [];
  const seen = new Set();

  // Primary pattern: result__a links paired with nearest result__snippet
  const blockRe =
    /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class="[^"]*result__a[^"]*"|$)/gi;
  let match;
  while ((match = blockRe.exec(raw)) && results.length < cap) {
    const url = unwrapDuckDuckGoUrl(match[1]);
    if (!url || seen.has(url)) continue;
    const title = cleanSnippetText(match[2]).slice(0, 180);
    if (!title) continue;
    const tail = match[3] || "";
    const snipMatch = tail.match(
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i,
    );
    const snippet = snipMatch ? cleanSnippetText(snipMatch[1]).slice(0, 320) : "";
    seen.add(url);
    results.push({ title, url, snippet });
  }

  // Fallback pattern for DuckDuckGo Lite markup (result-link)
  if (!results.length) {
    const liteRe =
      /<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*result-link[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = liteRe.exec(raw)) && results.length < cap) {
      const url = unwrapDuckDuckGoUrl(match[1]);
      if (!url || seen.has(url)) continue;
      const title = cleanSnippetText(match[2]).slice(0, 180);
      if (!title) continue;
      seen.add(url);
      results.push({ title, url, snippet: "" });
    }
  }

  return results;
}

function formatSearchResultsUntrusted(query, results) {
  const safeQuery = stripHiddenInstructions(String(query || "")).slice(0, 200);
  if (!Array.isArray(results) || !results.length) {
    return wrapUntrustedData(`No web results found for: ${safeQuery}`, "web_search");
  }
  const lines = [`Web search results for: ${safeQuery}`, ""];
  results.forEach((r, idx) => {
    lines.push(`${idx + 1}. ${r.title}`);
    lines.push(`   URL: ${r.url}`);
    if (r.snippet) lines.push(`   Snippet: ${r.snippet}`);
  });
  return wrapUntrustedData(lines.join("\n"), "web_search");
}

async function performWebSearch(
  query,
  { maxResults = 5, timeoutMs = 12000, signal, fetchImpl = globalThis.fetch } = {},
) {
  const q = String(query || "").trim();
  if (!q) throw Error("Search query cannot be empty.");
  if (typeof fetchImpl !== "function") throw Error("fetch is unavailable.");
  signal?.throwIfAborted();

  const url = `${DDG_HTML_URL}?q=${encodeURIComponent(q.slice(0, 300))}`;
  const sig = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(Math.max(2000, timeoutMs))])
    : AbortSignal.timeout(Math.max(2000, timeoutMs));

  const resp = await fetchImpl(url, {
    method: "GET",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: sig,
  });

  const html = await resp.text();
  if (!resp.ok) {
    throw Error(`Web search failed (HTTP ${resp.status}).`);
  }

  const results = parseDuckDuckGoHtml(html, maxResults);
  return {
    query: q,
    results,
    formattedUntrusted: formatSearchResultsUntrusted(q, results),
  };
}

module.exports = {
  decodeHtmlEntities,
  unwrapDuckDuckGoUrl,
  parseDuckDuckGoHtml,
  formatSearchResultsUntrusted,
  performWebSearch,
};
