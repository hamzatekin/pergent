// Amazon (the /amazon page): a search of amazon.co.uk for a query, page one, in the order Amazon returned
// it. Nothing here fetches Amazon. Its robots.txt lets a generic crawler read the search page but names AI
// agents out, and its Conditions of Use forbid data mining and robot extraction outright, so the page goes
// through ScraperAPI's Amazon Search endpoint instead (5 credits a call), which fetches the page and hands
// it back as JSON. One request a search, kept 15 minutes: the reader reads Amazon's own first page and
// clicks through to the product.
//
// `has_prime` is in the sample response but has been false on every result seen so far; the badge is drawn
// only when it says true, so nothing claims Prime on a guess.

const ENDPOINT = "https://api.scraperapi.com/structured/amazon/search";
// amazon.co.uk, and page one: the page is for picking from what a search on Amazon itself shows first.
const TLD = "co.uk";
const PAGE = 1;
const CACHE_MS = 15 * 60_000;
const TIMEOUT_MS = 60_000;
const KEPT = 40;

export type AmazonItem = {
  asin: string;
  /** Where Amazon put it on page one, so a sorted list still says what the order was. */
  position: number;
  title: string;
  url: string;
  image: string | null;
  /** The listed price in pounds, or null when Amazon shows none (a used offer, a choice of sizes). */
  price: number | null;
  /** The struck-through was-price, only when there is one above the price. */
  was: number | null;
  /** The was-price as a percentage off, for the badge. */
  off: number | null;
  stars: number | null;
  reviews: number | null;
  prime: boolean;
  bestSeller: boolean;
  amazonChoice: boolean;
  limitedDeal: boolean;
  /** Amazon's own line, such as "10K+ bought in past month". */
  bought: string | null;
};

export type AmazonSearch = {
  q: string;
  items: AmazonItem[];
  /** Seconds the fetch took; 0 from the cache. */
  took: number;
  cached: boolean;
  at: string;
  error: string | null;
};

/** ScraperAPI is keyed, so the page has nothing to show until the reader adds one. */
export const amazonOn = () => !!process.env.SCRAPERAPI_KEY;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ") : null);
const seconds = (started: number) => Math.max(1, Math.round((Date.now() - started) / 1000));

// One search result as the page needs it. A result without an ASIN or a name is a carousel tile or a
// "related searches" chip, not a product, and is dropped.
function toItem(raw: unknown, index: number): AmazonItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const asin = typeof r.asin === "string" ? r.asin.trim() : "";
  const title = text(r.name);
  if (!asin || !title) return null;
  const price = num(r.price);
  const original = r.original_price && typeof r.original_price === "object" ? (r.original_price as Record<string, unknown>) : {};
  const was = num(original.price);
  const cheaper = was !== null && price !== null && was > price;
  const stars = num(r.stars);
  const reviews = num(r.total_reviews);
  const image = typeof r.image === "string" && r.image.startsWith("https://") ? r.image : null;
  return {
    asin,
    position: num(r.position) ?? index + 1,
    title,
    // The clean address: the API's own url carries ref, dib and qid parameters that are no use to a reader.
    url: `https://www.amazon.co.uk/dp/${asin}`,
    image,
    price,
    was: cheaper ? was : null,
    off: cheaper ? Math.round((1 - (price as number) / (was as number)) * 100) : null,
    stars: stars !== null && stars > 0 ? stars : null,
    reviews: reviews !== null && reviews > 0 ? reviews : null,
    prime: r.has_prime === true,
    bestSeller: r.is_best_seller === true,
    amazonChoice: r.is_amazon_choice === true,
    limitedDeal: r.is_limited_deal === true,
    bought: text(r.purchase_history_message),
  };
}

// What went wrong, in the reader's terms: a refused key, no credits, or ScraperAPI's own words, cut short.
function messageFor(status: number, body: string): string {
  const detail = body.trim().replace(/\s+/g, " ").slice(0, 160);
  if (status === 401 || status === 403) return `ScraperAPI refused the key (${status}). Check SCRAPERAPI_KEY in .env.`;
  if (status === 429) return "ScraperAPI is out of credits or rate-limiting this key (429).";
  return `ScraperAPI answered ${status}${detail ? `: ${detail}` : ""}`;
}

// The cache is the process's memory, like the Vinted page's: expired entries first, then the oldest, keeping
// the last 40 searches for a single reader.
const cache = new Map<string, { at: number; result: AmazonSearch }>();
const inflight = new Map<string, Promise<AmazonSearch>>();

function remember(key: string, result: AmazonSearch) {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
  while (cache.size >= KEPT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { at: now, result });
}

export async function searchAmazon(input: { q: string; force?: boolean }): Promise<AmazonSearch> {
  const q = input.q.trim().replace(/\s+/g, " ").slice(0, 120);
  const at = new Date().toISOString();
  const empty = (error: string | null, took = 0): AmazonSearch => ({ q, items: [], took, cached: false, at, error });
  if (!q) return empty("Type what you are looking for.");
  if (!amazonOn())
    return empty(
      "No ScraperAPI key yet: set SCRAPERAPI_KEY (see .env.example) and restart.",
    );

  const key = q.toLowerCase();
  const kept = cache.get(key);
  if (!input.force && kept && Date.now() - kept.at < CACHE_MS) return { ...kept.result, cached: true, took: 0 };
  const running = inflight.get(key);
  if (running && !input.force) return running;

  const job = (async (): Promise<AmazonSearch> => {
    const started = Date.now();
    const url = new URL(ENDPOINT);
    url.searchParams.set("api_key", process.env.SCRAPERAPI_KEY ?? "");
    url.searchParams.set("query", q);
    url.searchParams.set("tld", TLD);
    url.searchParams.set("page", String(PAGE));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
      const body = await res.text();
      if (!res.ok) {
        const result = empty(messageFor(res.status, body), seconds(started));
        remember(key, result);
        return result;
      }
      let data: unknown;
      try {
        data = JSON.parse(body);
      } catch {
        return empty(`ScraperAPI answered with something that was not JSON${body.trim() ? `: ${body.trim().slice(0, 120)}` : ""}.`, seconds(started));
      }
      const results = (data as { results?: unknown } | null)?.results;
      if (!Array.isArray(results)) return empty("ScraperAPI answered without a results list.", seconds(started));
      const seen = new Set<string>();
      const items: AmazonItem[] = [];
      results.forEach((raw, i) => {
        const item = toItem(raw, i);
        if (!item || seen.has(item.asin)) return;
        seen.add(item.asin);
        items.push(item);
      });
      items.sort((a, b) => a.position - b.position);
      const result: AmazonSearch = { q, items, took: seconds(started), cached: false, at, error: null };
      remember(key, result);
      return result;
    } catch (err) {
      // A timeout, DNS, or a dropped connection: the page shows it as a note rather than a 500.
      const why = err instanceof Error ? (err.name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000}s` : err.message) : "unknown error";
      return empty(`ScraperAPI could not be reached: ${why}.`, seconds(started));
    }
  })().finally(() => inflight.delete(key));

  inflight.set(key, job);
  return job;
}
