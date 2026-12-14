// eBay (the /ebay page's finder, src/ebay-ask.ts): eBay UK's listings through its official Browse API,
// the only way in: eBay's User Agreement bans robots, scrapers and LLM-driven bots on the site, and its
// robots.txt names AI agents out. The API is free (5,000 calls a day) with an application token from the
// client credentials grant, so it needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET, a production keyset from
// developer.ebay.com; without them the page says what to add. Nothing here buys or bids, and nothing is
// stored: a search is kept 15 minutes in the process, which is what lets the keyset opt out of eBay's
// marketplace account deletion notifications ("not persisting eBay data").
//
// Searches are UK sellers only (itemLocationCountry:GB, the reader's call: no import charges, quick
// delivery, easy returns), Buy It Now and, as a second search, auctions ending within a day. The details
// call (getItem, one request a listing: getItems, 20 at once, is for eBay's partners only) adds what a
// search result lacks: the returns, the product's star rating, the item's specifics and the description.

const API = "https://api.ebay.com";
const MARKETPLACE = "EBAY_GB";
// Where postage is worked out to: the reader's city. Most UK sellers post at a flat rate; a calculated
// rate needs a place to price it.
const DELIVER_TO = "NG1";
const TIMEOUT_MS = 20_000;
const CACHE_MS = 15 * 60_000;
// Results asked for a search: Buy It Now is the bulk of what fits, auctions ending within a day a few.
const FIXED_LIMIT = 100;
const AUCTION_LIMIT = 40;
const AUCTION_HOURS = 24;
// Used as condition ids: eBay's `conditions:{USED}` leaves out the refurbished grades (2000 to 2500), which a
// second-hand buyer wants too, and keeps for parts or not working (7000), which they do not.
const USED_IDS = "2000|2010|2020|2030|2500|3000|4000|5000|6000";

export type EbayItem = {
  id: string;
  title: string;
  url: string;
  image: string | null;
  /** The Buy It Now price, or an auction's current bid, in pounds. */
  price: number;
  /** Postage to the reader in pounds, or null when the listing gives none (collection only, or a rate eBay could not work out). */
  postage: number | null;
  /** The price before the seller's discount, when there is one. */
  was: number | null;
  condition: string;
  conditionId: string | null;
  /** Set for an auction: its bids and when it ends. Its price is the current bid, which will rise. */
  auction: { bids: number; endsAt: string } | null;
  bestOffer: boolean;
  seller: { name: string; percent: number | null; score: number | null; business: boolean };
  /** eBay's Top Rated Plus: a 30-day money-back return, dispatch in a working day with tracking. */
  topRated: boolean;
  /** The town when eBay gives it, else the postcode's district. */
  where: string | null;
  /** eBay's own line from the condition and the item's specifics, often the model, size or colour. */
  short: string | null;
  /** Opened with getItem: the returns, rating and sold count below come from it. */
  deep: boolean;
  returns: { accepted: boolean; days: number | null; free: boolean } | null;
  /** The catalogue product's star rating, when the item is one with reviews. */
  rating: { stars: number; count: number } | null;
  sold: number | null;
  /** Value against the best of the search once src/ebay-ask.ts has scaled it, 0 to 100. */
  score: number;
  reasons: string[];
  flags: string[];
};

export type EbaySearch = {
  items: EbayItem[];
  /** How many eBay says match, beyond the page asked for. */
  total: number;
  error: string | null;
  /** eBay refused the keys or the rate (401, 403, 429): the ask stops asking. */
  refused: boolean;
  /** When eBay answered (ms), so the page can say how old the prices are. */
  at: number;
  /** eBay answers a filter it does not know with a 200 and a warning, and searches without it. */
  warning: string | null;
};

/** The Browse API is keyed, so the page has nothing to show until the reader adds a keyset. */
export const ebayOn = () => !!(process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET);

/** eBay said no to the keys or the rate: stop asking rather than retrying. */
export class EbayRefused extends Error {}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ") : null);
const pounds = (amount: any): number | null => num(amount?.value);

// An eBay error body is { errors: [{ message, longMessage }] }: its first message, else the start of it.
function messageOf(body: string): string {
  try {
    const e = JSON.parse(body)?.errors?.[0] ?? JSON.parse(body);
    return String(e.longMessage || e.message || e.error_description || e.error || body).slice(0, 200);
  } catch {
    return body.replace(/\s+/g, " ").slice(0, 200);
  }
}

// The application token lasts two hours; it is fetched again five minutes before it runs out, or at once
// when a call answers 401.
let token: { value: string; until: number } | null = null;

async function appToken(): Promise<string> {
  if (token && Date.now() < token.until) return token.value;
  const basic = Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(`${API}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.text();
  // Bad keys are a 401 invalid_client; an outage of the token service is not the keyset's fault, and the
  // next search asks for a token again.
  if ([400, 401, 403, 429].includes(res.status)) throw new EbayRefused(`eBay refused the keyset (${res.status}): ${messageOf(body)}`);
  if (!res.ok) throw new Error(`eBay's token service answered ${res.status}: ${messageOf(body)}`);
  const data = JSON.parse(body);
  token = { value: String(data.access_token), until: Date.now() + (Number(data.expires_in) - 300) * 1000 };
  return token.value;
}

async function call(path: string, params: Record<string, string>, retried = false): Promise<any> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${API}${path}${query ? `?${query}` : ""}`, {
    headers: {
      authorization: `Bearer ${await appToken()}`,
      "x-ebay-c-marketplace-id": MARKETPLACE,
      "x-ebay-c-enduserctx": `contextualLocation=${encodeURIComponent(`country=GB,zip=${DELIVER_TO}`)}`,
      "accept-language": "en-GB",
      accept: "application/json",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.text();
  if (res.status === 401 && !retried) {
    token = null;
    return call(path, params, true);
  }
  if (res.status === 401 || res.status === 403 || res.status === 429) throw new EbayRefused(`eBay said no (${res.status}): ${messageOf(body)}`);
  if (!res.ok) throw new Error(`eBay answered ${res.status}: ${messageOf(body)}`);
  return JSON.parse(body);
}

// One search result as the page needs it. A result without an id, a title or a price in pounds is dropped.
function itemOf(s: any): EbayItem | null {
  const id = text(s?.itemId);
  const title = text(s?.title);
  const url = text(s?.itemWebUrl);
  const options: string[] = Array.isArray(s?.buyingOptions) ? s.buyingOptions : [];
  // An auction that also has Buy It Now is bought at its Buy It Now price.
  const auction = options.includes("AUCTION") && !options.includes("FIXED_PRICE");
  const amount = auction ? (s.currentBidPrice ?? s.price) : s.price;
  const price = pounds(amount);
  if (!id || !title || !url || price === null || (amount?.currency && amount.currency !== "GBP")) return null;
  const ship = Array.isArray(s.shippingOptions) ? s.shippingOptions : [];
  const costs = ship.map((o: any) => pounds(o?.shippingCost)).filter((n: number | null): n is number => n !== null);
  const was = pounds(s.marketingPrice?.originalPrice);
  const loc = s.itemLocation ?? {};
  return {
    id,
    title,
    url,
    image: text(s.image?.imageUrl) ?? text(s.thumbnailImages?.[0]?.imageUrl),
    price,
    postage: costs.length ? Math.min(...costs) : null,
    was: was !== null && was > price ? was : null,
    condition: text(s.condition) ?? "Not stated",
    conditionId: text(s.conditionId),
    auction: auction ? { bids: num(s.bidCount) ?? 0, endsAt: text(s.itemEndDate) ?? "" } : null,
    bestOffer: options.includes("BEST_OFFER"),
    seller: {
      name: text(s.seller?.username) ?? "unknown",
      percent: num(s.seller?.feedbackPercentage),
      score: num(s.seller?.feedbackScore),
      business: s.seller?.sellerAccountType === "BUSINESS",
    },
    topRated: s.topRatedBuyingExperience === true,
    where: text(loc.city) ?? text(String(loc.postalCode ?? "").replace(/\*+$/, "")),
    short: text(s.shortDescription),
    deep: false,
    returns: null,
    rating: null,
    sold: null,
    score: 0,
    reasons: [],
    flags: [],
  };
}

const cache = new Map<string, { at: number; result: EbaySearch }>();

/**
 * One search of eBay UK: Buy It Now, or with `auctions` the auctions ending within a day. UK sellers who
 * post to the UK only; `max` is a price ceiling in pounds, `cond` new or used. Kept 15 minutes, a search
 * that failed not at all; `force` asks eBay again.
 */
export async function searchEbay(p: { q: string; max: number | null; cond: "new" | "used" | null; auctions: boolean; force?: boolean }): Promise<EbaySearch> {
  const key = JSON.stringify([p.q.toLowerCase(), p.max, p.cond, p.auctions]);
  const kept = cache.get(key);
  if (kept && !p.force && Date.now() - kept.at < CACHE_MS) return kept.result;
  const filter = [
    p.auctions ? "buyingOptions:{AUCTION}" : "buyingOptions:{FIXED_PRICE}",
    "itemLocationCountry:GB",
    "deliveryCountry:GB",
  ];
  if (p.auctions) filter.push(`itemEndDate:[..${new Date(Date.now() + AUCTION_HOURS * 3_600_000).toISOString()}]`);
  if (p.max) filter.push(`price:[..${p.max}]`, "priceCurrency:GBP");
  if (p.cond) filter.push(p.cond === "new" ? "conditions:{NEW}" : `conditionIds:{${USED_IDS}}`);
  try {
    const data = await call("/buy/browse/v1/item_summary/search", {
      q: p.q,
      filter: filter.join(","),
      limit: String(p.auctions ? AUCTION_LIMIT : FIXED_LIMIT),
      fieldgroups: "MATCHING_ITEMS,EXTENDED",
    });
    const items = (Array.isArray(data.itemSummaries) ? data.itemSummaries : []).map(itemOf).filter((i: EbayItem | null): i is EbayItem => i !== null);
    const warned = Array.isArray(data.warnings) && data.warnings.length ? String(data.warnings[0]?.message ?? "eBay warned about the search") : null;
    const result: EbaySearch = { items, total: num(data.total) ?? items.length, error: null, refused: false, at: Date.now(), warning: warned };
    for (const [k, v] of cache) if (Date.now() - v.at >= CACHE_MS) cache.delete(k);
    cache.set(key, { at: Date.now(), result });
    return result;
  } catch (e) {
    const why = e instanceof Error ? (e.name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000}s` : e.message) : String(e);
    return { items: [], total: 0, error: why, refused: e instanceof EbayRefused, at: Date.now(), warning: null };
  }
}

const strip = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

/**
 * Open one listing with getItem: its returns, the product's rating and how many have sold go on the item;
 * what the model reads in its check (the specifics, the seller's note on the condition, the description cut
 * at `chars`) comes back as text. Throws EbayRefused when eBay says no, any other error when the listing
 * will not open (an item group's parent, one just ended), which leaves the item as its search result had it.
 */
export async function detail(item: EbayItem, chars = 1500): Promise<string> {
  const d = await call(`/buy/browse/v1/item/${encodeURIComponent(item.id)}`, {});
  const terms = d.returnTerms;
  if (terms && typeof terms.returnsAccepted === "boolean") {
    // eBay's own samples give CALENDAR_DAY; DAY and BUSINESS_DAY are in its unit list too.
    const unit = String(terms.returnPeriod?.unit ?? "");
    const value = num(terms.returnPeriod?.value);
    const days = value === null ? null : unit.endsWith("DAY") ? value : unit === "MONTH" ? value * 30 : null;
    item.returns = { accepted: terms.returnsAccepted, days, free: terms.returnShippingCostPayer === "SELLER" };
  }
  const stars = num(d.primaryProductReviewRating?.averageRating);
  const count = num(d.primaryProductReviewRating?.reviewCount);
  item.rating = stars !== null && count ? { stars, count } : null;
  const sold = (Array.isArray(d.estimatedAvailabilities) ? d.estimatedAvailabilities : []).map((a: any) => num(a?.estimatedSoldQuantity)).find((n: number | null) => n !== null);
  item.sold = sold ?? null;
  item.deep = true;
  const aspects = (Array.isArray(d.localizedAspects) ? d.localizedAspects : [])
    .map((a: any) => [text(a?.name), text(a?.value)])
    .filter(([name, value]: (string | null)[]) => name && value)
    .slice(0, 25)
    .map(([name, value]: string[]) => `${name}: ${value}`)
    .join("; ");
  const description = strip(String(d.description ?? "")).slice(0, chars);
  return [
    aspects && `Specifics: ${aspects}`,
    text(d.conditionDescription) && `Seller's note on the condition: ${text(d.conditionDescription)}`,
    description && `Description: ${description}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// What the condition is worth against the price: new over used, refurbished between, and an item sold for
// parts barely counts. By eBay's condition ids; one not listed is treated as used.
const CONDITION: Record<string, number> = {
  "1000": 1.15, // New
  "1500": 1.1, // New other (open box)
  "1750": 0.9, // New with defects
  "2000": 1.08, // Certified refurbished
  "2010": 1.05, // Excellent, refurbished
  "2020": 1.0, // Very good, refurbished
  "2030": 0.95, // Good, refurbished
  "2500": 0.95, // Seller refurbished
  "2750": 1.02, // Like new
  "3000": 0.9, // Used
  "4000": 0.95, // Very good
  "5000": 0.9, // Good
  "6000": 0.8, // Acceptable
  "7000": 0.3, // For parts or not working
};

const money = (n: number) => (Number.isInteger(n) ? `£${n}` : `£${n.toFixed(2)}`);

function hoursLeft(endsAt: string): number | null {
  const t = Date.parse(endsAt);
  return Number.isFinite(t) ? Math.max(0, (t - Date.now()) / 3_600_000) : null;
}

/**
 * Score an item for value: `fit` (how well it matches what was asked, from the model) and what it is
 * (condition, seller, returns, rating) over what it costs with postage, damped so a much cheaper item does
 * not always win. Sets the raw score, reasons and flags. An auction gets its reasons and flags too, but its
 * score means nothing: its price is a current bid, which will rise, so src/ebay-ask.ts ranks auctions apart.
 */
export function judge(item: EbayItem, fit: number): void {
  const reasons: string[] = [];
  const flags: string[] = [];
  let f = fit * (CONDITION[item.conditionId ?? ""] ?? 0.9);
  if (item.conditionId === "7000") flags.push("Sold for parts or not working");
  if (item.conditionId === "1750") flags.push("New with defects");

  const { percent, score } = item.seller;
  if (percent !== null) {
    if (percent >= 99.5) {
      f *= 1.05;
      reasons.push(`${percent}% positive`);
    } else if (percent < 97) {
      f *= 0.7;
      flags.push(`Seller only ${percent}% positive`);
    } else if (percent < 98) {
      f *= 0.85;
      flags.push(`Seller ${percent}% positive`);
    } else if (percent < 99) f *= 0.93;
  }
  if (score !== null && score < 10) {
    f *= 0.85;
    flags.push(`New seller, ${score} feedback`);
  } else if (score !== null && score < 50) f *= 0.95;
  if (item.topRated) {
    f *= 1.05;
    reasons.push("Top Rated Plus");
  }

  if (item.returns) {
    if (!item.returns.accepted) {
      f *= 0.9;
      flags.push("No returns");
    } else if (item.returns.free) {
      f *= 1.03;
      reasons.push(`Free returns${item.returns.days ? ` in ${item.returns.days} days` : ""}`);
    }
  }
  if (item.rating && item.rating.count >= 5) {
    if (item.rating.stars < 3.5) {
      f *= 0.85;
      flags.push(`Product rated ${item.rating.stars.toFixed(1)}★ (${item.rating.count})`);
    } else if (item.rating.stars >= 4.5) reasons.push(`Product rated ${item.rating.stars.toFixed(1)}★ (${item.rating.count})`);
  }

  if (item.auction) {
    const left = hoursLeft(item.auction.endsAt);
    flags.push(
      `${item.auction.bids} ${item.auction.bids === 1 ? "bid" : "bids"}${left !== null ? `, ends in ${left < 1 ? `${Math.max(1, Math.round(left * 60))} min` : `${Math.round(left)}h`}` : ""}; the price will rise`,
    );
  }
  if (item.postage === null) {
    f *= 0.8;
    flags.push("No postage price: may be collection only");
  } else if (item.postage === 0) reasons.push("Free postage");
  if (item.was) reasons.push(`${money(item.was - item.price)} off`);
  const total = Math.max(1, item.price + (item.postage ?? 0));
  item.score = f / total ** 0.55;
  item.reasons = reasons;
  item.flags = flags;
}

/** The middle total (price and postage) of the Buy It Now items, or null without any. */
export function medianTotal(items: EbayItem[]): number | null {
  const totals = items
    .filter((i) => !i.auction)
    .map((i) => i.price + (i.postage ?? 0))
    .sort((a, b) => a - b);
  if (!totals.length) return null;
  const m = Math.floor(totals.length / 2);
  return totals.length % 2 ? totals[m] : (totals[m - 1] + totals[m]) / 2;
}
