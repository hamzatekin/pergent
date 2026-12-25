// Vinted (the /vinted page): a search of vinted.co.uk's public catalogue for a query, ranked for value.
// A collector, not a crawler: Vinted's own size, price and condition filters do the narrowing, requests go
// one at a time with a gap between them, results are kept for 15 minutes, and a 403 or 429 stops the search
// instead of retrying. Nothing here logs in or works around a block: if Vinted says no, the page says so.
//
// The catalogue page carries every listing as a card in its HTML (no API key, no session): a card's
// summary (the image's alt) is "Title, brand: …, condition: …, size: …, price £, price with buyer protection £",
// the image is the card's img, and the favourites count is the button's aria-label. A listing's own page
// carries its description as JSON-LD and the seller's feedback in the page's payload, which is what the
// deeper check reads for the top few.

const BASE = "https://www.vinted.co.uk";
// Our own name, not a browser's. Vinted sits behind Cloudflare, and from 2026-12-10 it answered a client
// calling itself Chrome 131 with a browser check (403, cf-mitigated: challenge) on every page, from the
// server and a laptop alike, while this name got the full catalogue. Not rotated: one client.
const UA = "pergent/1.0 (personal search)";
// The gap between requests, and how long a search is kept. Vinted's catalogue is one request a page; the
// deep check adds one a listing. At these numbers a fresh search is 2 to 14 requests, a repeat none.
const GAP_MS = 900;
const CACHE_MS = 15 * 60_000;

// The men's catalogue's size ids (catalog[]=5), read off Vinted's own size filter.
export const SIZE_IDS: Record<string, number> = { XS: 206, S: 207, M: 208, L: 209, XL: 210, XXL: 211, XXXL: 212 };
// Trousers and jeans are sized by waist ("W32" on the card) and footwear by UK size ("9", "9.5"). Vinted's
// pages do not carry the filter's ids, so these were found by asking the catalogue for an id and reading
// the sizes that came back (2026-12-25): waists run in ones from W26 to W34 and in twos from W36 (W27, W28,
// W30, W32, W34, W38 and W42 were checked, the rest lie between them), shoes in halves from 5 to 13 (6, 8,
// 9.5, 10 and 12 checked).
const WAIST_IDS: Record<string, number> = { W36: 1643, W38: 1644, W40: 1645, W42: 1646 };
for (let w = 26; w <= 34; w++) WAIST_IDS[`W${w}`] = 1608 + w;

/** Vinted's filter id for a size as the card shows it: "M", "W32" or a UK shoe size, "9.5". Null for any other. */
export function sizeId(size: string | null | undefined): number | null {
  if (!size) return null;
  if (SIZE_IDS[size] || WAIST_IDS[size]) return SIZE_IDS[size] ?? WAIST_IDS[size];
  const shoe = /^\d{1,2}(\.5)?$/.test(size) ? Number(size) : 0;
  return shoe >= 5 && shoe <= 13 ? 768 + shoe * 2 : null;
}
// The condition filter's ids: new covers both kinds of new, and near_new is new or very good.
const CONDITION_IDS: Record<string, number[]> = { new: [6, 1], near_new: [6, 1, 2], very_good: [2], good: [3], satisfactory: [4] };

// What kind of garment the title is, since Vinted has no such filter: the page's Type select. Knitwear is
// what this was built for; the others keep the tab useful for a shirt or a coat. The page's copy of these
// filters is app/vinted-options.ts, kept apart so the browser bundle does not carry this file.
export const KINDS: Record<string, RegExp | null> = {
  any: null,
  knitwear: /jumper|sweater|knit|pullover|cardigan/i,
  shirts: /shirt|polo|tee\b|t-shirt/i,
  trousers: /trouser|chino|jeans|shorts/i,
  outerwear: /jacket|coat|gilet|blazer|parka/i,
};

export type VintedParams = {
  q?: string;
  size?: string;
  max?: number;
  cond?: string;
  kind?: string;
  /** How many of the best candidates to open in depth (0 to 12). */
  deep?: number;
  /** Catalogue pages per sort order, 1 to 4. */
  pages?: number;
  /** 1 reads only the relevance order, for a search that is one of many (an outfit's pieces); else both. */
  orders?: 1 | 2;
  /** Ignore the cache and ask Vinted again. */
  force?: boolean;
};

export type VintedItem = {
  id: string;
  title: string;
  url: string;
  image: string | null;
  price: number;
  /** The price with Vinted's buyer protection; shipping is added at checkout. */
  incl: number;
  condition: string;
  size: string;
  brand: string;
  colour: string | null;
  favs: number;
  material: string | null;
  seller: string | null;
  feedback: number | null;
  reputation: number | null;
  reserved: boolean;
  /** Sold, or taken down, when its page was last opened; null while it is for sale or never opened. */
  gone: "sold" | "removed" | null;
  /** The price before the seller changed it, when its page gave another than the card did. */
  was: number | null;
  description: string;
  pitToPit: string | null;
  reasons: string[];
  flags: string[];
  /** 0 to 100 against the best value in this search. */
  score: number;
  deep: boolean;
};

export type VintedSearch = {
  q: string;
  size: string | null;
  max: number | null;
  cond: string | null;
  kind: string | null;
  deep: number;
  pages: number;
  items: VintedItem[];
  /** Listings seen before the size/price/condition filters the URL applied. */
  scanned: number;
  took: number;
  cached: boolean;
  at: string;
  error: string | null;
  /** The HTTP status Vinted answered with when it stopped us, else null. */
  blocked: number | null;
  /** Vinted's own catalogue page for the same query and filters, for the page's link out. */
  url: string;
};

export class VintedBlocked extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A page Vinted no longer has (404, 410): a listing its seller took down. */
export class VintedGone extends Error {}

// One request at a time, GAP_MS apart, whatever asks: two searches opened together wait their turn.
let nextAt = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function pace() {
  const at = Math.max(Date.now(), nextAt);
  nextAt = at + GAP_MS;
  const wait = at - Date.now();
  if (wait > 0) await sleep(wait);
}

async function get(url: string): Promise<string> {
  await pace();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20_000);
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-GB,en;q=0.9",
        // No cookies, no compression: what curl sends.
        "accept-encoding": "identity",
      },
      redirect: "follow",
      signal: ac.signal,
    });
    if (res.status === 403 || res.status === 429) {
      throw new VintedBlocked(res.status, `Vinted answered ${res.status} (${res.status === 429 ? "too many requests" : "forbidden"})`);
    }
    if (res.status === 404 || res.status === 410) throw new VintedGone(`Vinted answered ${res.status}`);
    if (!res.ok) throw new Error(`Vinted answered ${res.status}`);
    const body = await res.text();
    // A catalogue challenge page comes back as 200 with no cards in it. Only the catalogue is checked:
    // an item page has no grid either, and its payload can carry the word for other reasons.
    if (url.includes("/catalog?") && !body.includes('data-testid="grid-item"') && /captcha|challenge|verify you are human/i.test(body.slice(0, 20_000))) {
      throw new VintedBlocked(0, "Vinted served a bot challenge instead of the catalogue");
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function decode(s: string): string {
  return s
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ");
}

type Card = { id: string; url: string; title: string; image: string | null; favs: number };

// Every card on a catalogue page, in order. The listing's summary string sits in more than one place and
// Vinted moves it: it was the anchor's title, and since December 2026 it is a title on a div inside the
// anchor and the image's alt. So it is the first title or alt in the card that reads like one.
function cards(html: string): Card[] {
  const out: Card[] = [];
  for (const block of html.split('data-testid="grid-item"').slice(1)) {
    const href = /<a href="(\/items\/[^"]+)"/.exec(block)?.[1];
    const id = href && /\/items\/(\d+)/.exec(href)?.[1];
    if (!href || !id) continue;
    const title = [...block.matchAll(/\b(?:title|alt)="([^"]+)"/g)].map((m) => decode(m[1])).find((t) => TITLE.test(t));
    if (!title) continue;
    const img = /<img src="(https:\/\/images\d*\.vinted\.net\/[^"]+)"/.exec(block)?.[1] ?? null;
    const favs = Number(/favourited by (\d+) users/.exec(block)?.[1] ?? 0);
    out.push({ id, url: BASE + href.split("?")[0], title, image: img, favs });
  }
  return out;
}

// The card's summary: "Charles Tyrwhitt Quarter Zip, brand: Charles Tyrwhitt, condition: Very good,
// size: M, 25.00 £, 26.95 £". A listing with no brand leaves that part out. The labels were capitalised
// ("Brand:") until Vinted lowercased them in December 2026, so their case is ignored.
const TITLE = /^(.*?), (?:brand: (.*?), )?condition: (.*?), size: (.*?), ([\d.,]+) £, ([\d.,]+) £$/i;

function listing(card: Card): VintedItem | null {
  const m = TITLE.exec(card.title);
  if (!m) return null;
  const price = Number(m[5].replaceAll(",", ""));
  const incl = Number(m[6].replaceAll(",", ""));
  if (!Number.isFinite(price) || !Number.isFinite(incl)) return null;
  return {
    id: card.id,
    title: m[1].trim(),
    url: card.url,
    image: card.image,
    price,
    incl,
    condition: m[3].trim(),
    size: m[4].trim(),
    brand: m[2]?.trim() ?? "",
    colour: null,
    favs: card.favs,
    material: null,
    seller: null,
    feedback: null,
    reputation: null,
    reserved: false,
    gone: null,
    was: null,
    description: "",
    pitToPit: null,
    reasons: [],
    flags: [],
    score: 0,
    deep: false,
  };
}

// The listing's own page: description (JSON-LD), colour, seller name and feedback, reserved, and any
// measurements the description gives. A failure here leaves the card as it was rather than failing the
// search: the card's price and condition are still true. It is also how a kept listing is checked later
// (the ask's availability check): a sold one still has its page, with is_closed true and no JSON-LD, one
// its seller took down answers 404, and a changed price is in the JSON-LD's offer.
export async function detail(item: VintedItem): Promise<VintedItem> {
  let html: string;
  try {
    html = await get(item.url);
  } catch (e) {
    if (!(e instanceof VintedGone)) throw e;
    item.gone = "removed";
    return item;
  }
  item.gone = /\\"is_closed\\":true/.test(html) ? "sold" : null;
  item.reserved = false;
  const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (ld) {
    try {
      const j = JSON.parse(ld) as { description?: string; color?: string; offers?: { availability?: string; price?: number | string } };
      item.description = decode(j.description ?? "").trim().slice(0, 1200);
      item.colour = j.color?.trim() || null;
      item.reserved = (j.offers?.availability ?? "").includes("OutOfStock");
      // Buyer protection is 5% and 70p (a £25 card says £26.95), so the second figure moves with the first.
      const price = Number(j.offers?.price);
      if (price > 0 && price !== item.price) {
        item.was = item.was ?? item.price;
        item.incl = Math.round((item.incl + (price - item.price) * 1.05) * 100) / 100;
        item.price = price;
      }
    } catch {
      // A malformed block is not worth failing the listing for.
    }
  }
  // The seller's card in the page's payload: feedback count and reputation (0 to 1), and the name a few
  // fields after them (the payload has many `name`s, so it is read from the seller's own block).
  item.feedback = Number(/\\"feedback_count\\":(\d+)/.exec(html)?.[1] ?? "") || null;
  const rep = Number(/\\"feedback_reputation\\":([\d.]+)/.exec(html)?.[1] ?? "");
  item.reputation = Number.isFinite(rep) && rep > 0 ? rep : null;
  item.seller = /\\"feedback_count\\":\d+[\s\S]{0,400}?\\"name\\":\\"([^"\\]+)\\"/.exec(html)?.[1] ?? null;
  if (/\\"is_reserved\\":true/.test(html)) item.reserved = true;
  item.deep = true;
  return item;
}

const CONDITION_SCORE: Record<string, number> = {
  "New with tags": 1,
  "New without tags": 0.95,
  "Very good": 0.85,
  Good: 0.7,
  // Satisfactory on Vinted means visible wear; for something worn to work it is a last resort.
  Satisfactory: 0.3,
};

// What the listing says it is made of, best first; cotton-cashmere before cashmere so a 5% blend is not
// scored as pure cashmere.
const MATERIALS: [RegExp, number, string][] = [
  [/cotton[\s-]*cashmere/i, 1, "cotton-cashmere"],
  [/\bcashmere\b/i, 1.15, "cashmere"],
  [/extra[\s-]*fine\s+merino/i, 1.1, "extra-fine merino"],
  [/\bmerino\b/i, 1.08, "merino"],
  [/\blambswool\b/i, 1.02, "lambswool"],
  [/\bwool\b/i, 1, "wool"],
  [/\bcotton\b/i, 0.95, "cotton"],
  [/\b(acrylic|polyester|polyamide|nylon)\b/i, 0.7, "synthetic"],
];

// Words that mean wear, and the ones before them that cancel it ("no holes", "without marks").
const DEFECT = /\b(holes?|snags?|stains?|marks?|repairs?|repaired|pilling|bobbl\w*|faded?|tears?|rips?|damaged?|discolou?r\w*|shrunk|shrink\w*|missing|broken)\b/gi;
const NEGATED = /\b(no|without|zero|any)\s+(\w+\s+)?$/i;

function defectsOf(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(DEFECT)) {
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    if (NEGATED.test(before)) continue;
    found.push(m[0].toLowerCase());
  }
  return [...new Set(found)];
}

function materialOf(text: string): [number, string | null] {
  for (const [re, factor, name] of MATERIALS) if (re.test(text)) return [factor, name];
  return [0.95, null];
}

function sellerFactor(feedback: number | null, reputation: number | null): number {
  if (!feedback || !reputation) return 0.95; // unknown, not bad
  if (reputation >= 0.98 && feedback >= 50) return 1.05;
  if (reputation >= 0.95) return 1;
  if (reputation >= 0.9) return 0.95;
  return 0.85;
}

function measurement(text: string): string | null {
  const m =
    /(\d{2}(?:\.\d)?)\s*(cm|"|”|inches|inch|in)?\s*pit\s*to\s*pit/i.exec(text) ??
    /pit\s*to\s*pit\s*[:\-–]?\s*(\d{2}(?:\.\d)?)\s*(cm|"|”|inches|inch|in)?/i.exec(text);
  if (!m) return null;
  const unit = m[2]?.toLowerCase();
  const isCm = unit === "cm" || (!unit && Number(m[1]) > 35);
  return isCm ? `${m[1]}cm` : `${m[1]}"`;
}

// The title's "Medium" is the listing's size, but sellers sometimes list a bigger labelled jumper as M.
const SIZE_WORDS: Record<string, string> = {
  "extra small": "XS",
  "extra large": "XL",
  small: "S",
  medium: "M",
  large: "L",
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
  xxl: "XXL",
  xxxl: "XXXL",
};
// Whether a card's size is the one asked for: "M" is "M" and "M / 38", never "XL" for "L" or "9.5" for "9".
const sameSize = (label: string, size: string) => label.toUpperCase().startsWith(size) && !/^[\w.]/.test(label.slice(size.length));

function labelled(text: string, size: string): string | null {
  const m = /label+ed?\s+(?:a\s+)?(?:size\s+)?(extra small|extra large|small|medium|large|XS|S|M|L|XL|XXL|XXXL)\b/i.exec(text);
  if (!m) return null;
  const label = SIZE_WORDS[m[1].toLowerCase()] ?? m[1].toUpperCase();
  return label === size.toUpperCase() ? null : label;
}

// How much of the query the listing actually is: Vinted's text search is loose (a White Stuff jumper
// turns up under "charles tyrwhitt"), and a query that names a garment should put that garment first.
// The brand tokens all hit every listing, so the garment words and the exact phrase do the work.
const STOP = new Set(["the", "and", "for", "with", "size", "mens", "men", "womens", "women", "new"]);
function relevance(item: VintedItem, q: string): number {
  const tokens = q
    .toLowerCase()
    .split(/[^a-z0-9/]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
  if (!tokens.length) return 1;
  const hay = `${item.title} ${item.brand} ${item.description}`.toLowerCase();
  const hits = tokens.filter((t) => hay.includes(t)).length;
  let factor = 1 + 0.06 * Math.min(hits, 5);
  if (/(quarter|1\/4|qtr)[\s-]?zip/i.test(q) && /(quarter|1\/4|qtr)[\s-]?zip/i.test(item.title)) factor += 0.08;
  if (/\b(jumper|sweater|knit|pullover)\b/i.test(q) && /\b(jumper|sweater|knit|pullover)\b/i.test(item.title)) factor += 0.08;
  return factor;
}

// Score one listing for value: condition, material, damage, seller, size and how well it matches the
// query, over price. Cheap beats dear only when it is as good: the price is damped (^0.55) so a £5 jumper
// with a hole cannot outrank a £25 one without. The reasons and flags are what the row shows, so the
// number is never a black box. `fit` stands in for the query match when the model has rated how well the
// listing fits what the reader asked for (src/vinted-ask.ts).
export function judge(item: VintedItem, size: string | null, q: string, fit?: number): void {
  const text = `${item.title} ${item.description}`;
  const [matFactor, material] = materialOf(text);
  const defects = defectsOf(item.description || item.title);
  const lab = labelled(item.description, item.size);
  const cond = CONDITION_SCORE[item.condition] ?? 0.75;
  const seller = sellerFactor(item.feedback, item.reputation);
  const sizeFit = size && !sameSize(item.size, size) ? 0.9 : lab ? 0.92 : 1;
  const quality = cond * matFactor * (defects.length ? 0.5 : 1) * seller * sizeFit * (fit ?? relevance(item, q));
  const value = quality / (item.price + 8) ** 0.55;

  item.material = material;
  item.pitToPit = measurement(item.description);

  const reasons: string[] = [];
  if (material) reasons.push(material);
  if (/barely worn|worn (only )?(a few|once|twice)|worn once|excellent condition|superb condition|immaculate/i.test(item.description)) {
    reasons.push("barely worn");
  } else if (item.condition === "New with tags" || item.condition === "New without tags") {
    reasons.push("new");
  }
  if (item.feedback && item.reputation) {
    reasons.push(`seller ${Math.round(item.reputation * 100)}% (${item.feedback.toLocaleString("en-GB")})`);
  }
  if (item.deep && item.description && defects.length === 0) reasons.push("no flaws in the description");
  if (item.pitToPit) reasons.push(`${item.pitToPit} pit-to-pit`);
  if (item.favs >= 5) reasons.push(`${item.favs} saves`);
  if (item.was && item.was > item.price) reasons.push(`was £${item.was}`);

  const flags: string[] = [];
  if (defects.length) flags.push(`description says ${defects.slice(0, 3).join(", ")}`);
  if (item.condition === "Satisfactory") flags.push("satisfactory condition");
  if (lab) flags.push(`labelled ${lab} but listed ${item.size}`);
  if (item.reputation !== null && item.reputation < 0.9 && item.feedback) flags.push(`seller reputation ${Math.round(item.reputation * 100)}%`);
  if (/runs (small|large|big)/i.test(item.description)) flags.push(item.description.match(/runs (small|large|big)/i)![0]);
  if (item.reserved) flags.push("reserved");
  if (item.gone) flags.push(item.gone === "sold" ? "sold" : "taken down");

  item.reasons = reasons;
  item.flags = flags;
  item.score = value;
}

// The median of the prices seen, for the "£X under the median" line on each row.
export function medianPrice(items: VintedItem[]): number {
  const prices = items.map((i) => i.price).sort((a, b) => a - b);
  return prices.length ? prices[Math.floor(prices.length / 2)] : 0;
}

// Vinted's text search is loose: a "charles tyrwhitt" query still brings a White Stuff jumper. When the
// query names a brand (one of its words is in the brand) and that brand is most of what came back, keep
// only it. A generic query names no brand, so nothing is filtered.
function brandOfQuery(items: VintedItem[], q: string): string | null {
  const counts = new Map<string, number>();
  for (const i of items) if (i.brand) counts.set(i.brand, (counts.get(i.brand) ?? 0) + 1);
  const [brand, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (!brand || n < Math.max(3, items.length * 0.5)) return null;
  const words = brand.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  return words.some((w) => q.toLowerCase().includes(w)) ? brand : null;
}

const cache = new Map<string, { at: number; result: VintedSearch }>();
const inflight = new Map<string, Promise<VintedSearch>>();

// The cache is a process's memory, so it is swept: expired entries first, then the oldest, keeping 40
// searches (each holds its listings' descriptions) for a single reader.
function remember(key: string, result: VintedSearch) {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
  while (cache.size >= 40) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { at: now, result });
}

function keyOf(p: VintedParams): string {
  return JSON.stringify([p.q?.trim(), p.size ?? null, p.max ?? null, p.cond ?? null, p.kind ?? null, p.deep ?? 6, p.pages ?? 2, p.orders ?? 2]);
}

function catalogueUrl(p: VintedParams, page: number, order: string): string {
  const parts = [
    `search_text=${encodeURIComponent(p.q ?? "")}`,
    "catalog[]=5",
    `page=${page}`,
    `order=${order}`,
    "currency=GBP",
  ];
  const size = sizeId(p.size);
  if (size) parts.push(`size_ids[]=${size}`);
  if (p.max) parts.push(`price_to=${p.max}`);
  if (p.cond && CONDITION_IDS[p.cond]) for (const id of CONDITION_IDS[p.cond]) parts.push(`status_ids[]=${id}`);
  return `${BASE}/catalog?${parts.join("&")}`;
}

export async function searchVinted(input: VintedParams): Promise<VintedSearch> {
  const q = (input.q ?? "").trim().slice(0, 120);
  const p: VintedParams = {
    q,
    size: sizeId(input.size) ? input.size : undefined,
    max: input.max && input.max > 0 ? Math.min(input.max, 1000) : undefined,
    cond: input.cond && CONDITION_IDS[input.cond] ? input.cond : undefined,
    kind: input.kind && input.kind !== "any" && input.kind in KINDS ? input.kind : undefined,
    deep: Math.max(0, Math.min(input.deep ?? 6, 12)),
    pages: Math.max(1, Math.min(input.pages ?? 2, 4)),
    orders: input.orders === 1 ? 1 : 2,
    force: input.force,
  };
  const key = keyOf(p);
  const at = new Date().toISOString();
  const empty: VintedSearch = {
    q,
    size: p.size ?? null,
    max: p.max ?? null,
    cond: p.cond ?? null,
    kind: p.kind ?? null,
    deep: p.deep ?? 6,
    pages: p.pages ?? 2,
    items: [],
    scanned: 0,
    took: 0,
    cached: false,
    at,
    error: null,
    blocked: null,
    url: catalogueUrl(p, 1, "relevance"),
  };
  if (!q) return { ...empty, error: "Type what you are looking for." };

  const kept = cache.get(key);
  if (!p.force && kept && Date.now() - kept.at < CACHE_MS) {
    return { ...kept.result, cached: true, took: 0 };
  }
  const running = inflight.get(key);
  if (running && !p.force) return running;

  const job = (async (): Promise<VintedSearch> => {
    const started = Date.now();
    const found = new Map<string, VintedItem>();
    const seen = new Set<string>();
    let scanned = 0;
    let pages = 0;
    let error: string | null = null;
    let blocked: number | null = null;

    // Relevance first, then the newest page: a value search wants the good old listings and a fresh one
    // wants what just went up. Both go through Vinted's own filters, so this is 2 to 8 requests.
    const orders = ["relevance", "newest_first"].slice(0, p.orders);
    try {
      for (const order of orders) {
        for (let page = 1; page <= (p.pages ?? 2); page++) {
          const html = await get(catalogueUrl(p, page, order));
          const batch = cards(html);
          pages++;
          if (batch.length === 0) break;
          for (const card of batch) {
            // The same listing comes up under both orders; count it once.
            if (seen.has(card.id)) continue;
            seen.add(card.id);
            scanned++;
            const item = listing(card);
            if (!item) continue;
            const kind = p.kind ? KINDS[p.kind] : null;
            if (kind && !kind.test(item.title)) continue;
            const already = found.get(item.id);
            if (!already || item.favs > already.favs) found.set(item.id, item);
          }
        }
      }
    } catch (e) {
      if (e instanceof VintedBlocked) {
        blocked = e.status;
        error = `${e.message}. The search stopped rather than retrying; try again in a few minutes.`;
      } else {
        error = e instanceof Error ? e.message : String(e);
      }
    }

    let items = [...found.values()];
    const brand = brandOfQuery(items, q);
    if (brand) items = items.filter((i) => i.brand === brand);
    // A first pass so the deep check opens the listings that already look best on price and condition.
    for (const item of items) judge(item, p.size ?? null, q);
    const shortlist = [...items].sort((a, b) => b.score - a.score).slice(0, p.deep ?? 6);
    if (!blocked) {
      for (const item of shortlist) {
        try {
          await detail(item);
        } catch (e) {
          if (e instanceof VintedBlocked) {
            blocked = e.status;
            error = `${e.message}. The search stopped rather than retrying; try again in a few minutes.`;
            break;
          }
          // A listing that will not open keeps its card's data.
        }
      }
    }

    // Score again with what the pages said, then scale to 100 against the best of this search.
    for (const item of items) judge(item, p.size ?? null, q);
    const best = Math.max(...items.map((i) => i.score), 0);
    const median = medianPrice(items);
    for (const item of items) {
      item.score = best ? Math.round((item.score / best) * 100) : 0;
      if (median && item.price < median * 0.8) item.reasons.push(`£${(median - item.price).toFixed(0)} under the median`);
    }
    items.sort((a, b) => b.score - a.score || a.price - b.price);

    const result: VintedSearch = {
      ...empty,
      items,
      scanned,
      pages,
      took: Math.round((Date.now() - started) / 100) / 10,
      error,
      blocked,
    };
    if (!error) remember(key, result);
    return result;
  })().finally(() => {
    if (inflight.get(key) === job) inflight.delete(key);
  });

  inflight.set(key, job);
  return job;
}
