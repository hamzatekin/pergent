// The eBay ask (the /ebay page): the reader says what they want in their own words, and this turns it into
// the five best buys. The model does what code cannot: it turns the words into a search plan (a few eBay
// queries, a budget, new or used), reads every listing the searches found and rates how well each fits,
// and at the end reads the details and photos of the best ten (specifics, the seller's note, the
// description) to catch the wrong model, a missing part or a fault the title hid. Code does the rest: the
// searches (Buy It Now and auctions ending within a day from UK sellers, and Buy It Now to collect near
// Nottingham), how far each seller is, opening the best ten Buy It Now and the best three auctions with
// getItem (and any that move up into the first five after that), and the value score, which weighs the
// fit, the condition, the seller's feedback, the returns, the product's rating, a slow delivery and stock
// photos on a used item against the price with postage. Auctions are a list of their own (the reader's
// call): a current bid is not what the item will sell for, so it is never set against a Buy It Now price.
// A plan, a read and one or two checks a round (up to six), two at a time; an ask runs in the background and
// the page polls it.
// An ask starts only from the page's form, a POST (app/routes/admin/ebay.ts): opening /ebay?ask= reads it,
// so a link or an image pointing there cannot spend the reader's model usage. Built after the Vinted ask
// (src/vinted-ask.ts), whose queue this copies rather than shares, so neither waits on the other.

import { askClaude, type Block } from "./claude.ts";
import { detail, type EbayItem, EbayRefused, judge, medianTotal, photoOf, placeAll, searchEbay, totalOf } from "./ebay.ts";

const MODEL = "claude-haiku-5-5";
// The listings the model reads (a line each, about 40 tokens), the picks it may give, how many of the best
// Buy It Now are opened (a getItem request each) and checked by the model, how many the page leads with,
// and how many auctions it shows under them, each of those opened and checked too.
const MAX_LISTINGS = 300;
const MAX_PICKS = 40;
const DEEP = 10;
export const TOP = 5;
export const AUCTIONS = 3;
// How much a fit counts against the price: an exact match at £30 about equals a "would do" at £10.
const FIT: Record<number, number> = { 5: 1.4, 4: 1.15, 3: 0.85 };
const KEEP_MS = 15 * 60_000;

export type EbayPlan = {
  /** What makes a listing a good buy, as the model read the request. */
  want: string;
  queries: string[];
  max: number | null;
  cond: "new" | "used" | null;
};

export type EbayPick = EbayItem & {
  fit: number;
  why: string;
  /** The model's one thing to know from the listing's details, for the opened ones. */
  note: string | null;
};

export type EbayAsk = {
  ask: string;
  step: "waiting" | "planning" | "searching" | "judging" | "opening" | "checking" | "done" | "failed";
  /** What it is doing now, for the page while it waits. */
  progress: string;
  plan: EbayPlan | null;
  /** Buy It Now, best value first. The page leads with the first TOP. */
  items: EbayPick[];
  /** Auctions ending within a day, best fit first, then the lowest bid with postage. Not scored for value:
   * a bid is not a price. The page shows the first AUCTIONS. */
  auctions: EbayPick[];
  /** Listings the searches found, after merging. */
  seen: number;
  /** Listings the model read. */
  read: number;
  /** Listings the model picked as fitting. */
  picked: number;
  /** Listings opened for their details. */
  opened: number;
  /** Opened listings the model's check dropped as not what was asked for. */
  dropped: number;
  /** Photos the model looked at in its check. */
  looked: number;
  costUsd: number;
  took: number;
  /** When eBay gave the oldest of the searches (a search is reused for 15 minutes), as HH:MM in London:
   * eBay's licence asks an app to say how much older than the site its listings are. */
  asOf: string | null;
  at: string;
  /** When it finished, done or failed (ms), for how long it is kept. */
  ended: number;
  error: string | null;
  /** A search that failed or that eBay refused part way (the rest still ranked). */
  note: string | null;
};

type Job = EbayAsk & { force: boolean; cancelled: boolean };

const SYSTEM =
  "You help one shopper in the UK find the best buy on eBay UK. You answer by calling the StructuredOutput tool once, with the answer as its arguments. Never write the answer, or any JSON, as a text reply.";

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    want: {
      type: "string",
      description:
        "One or two sentences on what a good buy is, written about the item rather than the person (no 'the shopper', no 'you'): what it is, what the request says must be true of it, what it is for, and what to avoid. The page shows it, and the judge of the listings reads it.",
    },
    queries: {
      type: "array",
      minItems: 2,
      maxItems: 4,
      items: { type: "string" },
      description:
        "2 to 4 searches as a person types them into eBay's search box, 1 to 6 words each, every one different. No price or condition words.",
    },
    maxPrice: { type: "number", description: "Their budget in pounds when they named one, else 0." },
    condition: {
      type: "string",
      enum: ["any", "new", "used"],
      description: '"new" only when they asked for new, "used" only when they asked for used, second-hand or refurbished, else "any".',
    },
  },
  required: ["want", "queries", "maxPrice", "condition"],
  additionalProperties: false,
};

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    // No maxItems: on the Vinted ask a list one over was refused and the whole answer written again; the
    // prompt asks for at most MAX_PICKS and code keeps the first MAX_PICKS.
    picks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string", description: "The listing's ref, as r12." },
          fit: { type: "integer", enum: [3, 4, 5], description: "5 exactly what they asked for, 4 a good fit, 3 would do." },
          why: { type: "string", description: "At most 12 words: what fits, or what makes it only a 3." },
        },
        required: ["ref", "fit", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["picks"],
  additionalProperties: false,
};

const CHECK_SCHEMA = {
  type: "object",
  properties: {
    checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string", description: "The listing's ref, as r3." },
          fit: {
            type: "integer",
            enum: [1, 2, 3, 4, 5],
            description: "With the details read: 5 exactly what they asked for, 4 a good fit, 3 would do, 2 or 1 not what they asked for after all.",
          },
          note: {
            type: "string",
            description: "At most 15 words: the one thing to know before buying (a fault, what is missing, the exact model or size, how it was used), or what makes it a 1 or 2.",
          },
          photos: {
            type: "string",
            description: "At most 15 words on what its photos show of its state (scratches, a crack, worn pads, what is in the box), or that it has none.",
          },
          stock: { type: "boolean", description: "Its photos are only stock or catalogue pictures, none of the item itself." },
        },
        required: ["ref", "fit", "note", "photos", "stock"],
        additionalProperties: false,
      },
    },
  },
  required: ["checks"],
  additionalProperties: false,
};

const request = (ask: string) => `What the shopper wants, in their own words:
<request>
${ask}
</request>`;

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
const money = (n: number) => (Number.isInteger(n) ? `£${n}` : `£${n.toFixed(2)}`);

async function planOf(ask: string): Promise<{ plan: EbayPlan; costUsd: number }> {
  const prompt = `${request(ask)}

Plan a search of eBay UK for it.
- queries: the item itself by the words sellers put in their titles (the exact model when they named one), and the close alternatives they would be just as happy with; a brand or two known for exactly this only when it helps. The first is the item's plain name. A feature, a use or what it must come with never goes in a query (no "warm light", "for reading", "with charger"): want carries those and every listing is checked against it. Never a search for an accessory or part unless that is what they want. eBay matches every word against the title, so short and plain beats clever, and a word too many finds nothing.
- maxPrice and condition are eBay's own filters: only what the request says.
- want: what a good buy is, from everything the request says, the use as well as the item. Only what the request says or plainly means, and nothing it does not: no model, edition or generation they did not name, and no accessory, cable, box or condition they did not ask for. What it must come with stays in the request's own words ("its charger", not what you think that is).`;
  const { output, costUsd } = await askClaude<{ want: string; queries: string[]; maxPrice: number; condition: string }>({
    model: MODEL,
    effort: "low",
    system: SYSTEM,
    prompt,
    schema: PLAN_SCHEMA,
    timeoutMs: 60_000,
  });
  const queries = [...new Set((output.queries ?? []).map((q) => String(q).trim().toLowerCase().slice(0, 80)).filter(Boolean))].slice(0, 4);
  if (!queries.length) throw new Error("The model planned no search");
  const max = Number(output.maxPrice);
  return {
    plan: {
      want: String(output.want ?? "").trim(),
      queries,
      max: max > 0 ? Math.min(Math.round(max), 100_000) : null,
      cond: output.condition === "new" || output.condition === "used" ? output.condition : null,
    },
    costUsd,
  };
}

function hours(endsAt: string): string {
  const left = (Date.parse(endsAt) - Date.now()) / 3_600_000;
  return Number.isFinite(left) ? (left < 1 ? "ends within the hour" : `ends in ${Math.round(left)}h`) : "ends soon";
}

function line(ref: string, i: EbayItem): string {
  return [
    ref,
    i.title,
    i.condition,
    `${money(i.price)}${i.postage === null ? " (no postage given)" : i.postage ? ` + ${money(i.postage)} postage` : " free postage"}`,
    i.auction ? `auction, ${i.auction.bids} bids, ${hours(i.auction.endsAt)}` : "Buy It Now",
    i.short ?? "",
  ]
    .filter(Boolean)
    .join(" | ");
}

const refOf = (ref: unknown) => Number(/^r(\d+)$/.exec(String(ref).trim())?.[1]) - 1;

async function judgeAll(ask: string, plan: EbayPlan, items: EbayItem[]): Promise<{ picks: Map<number, { fit: number; why: string }>; costUsd: number }> {
  const prompt = `${request(ask)}

What makes a good buy, as the search plan read it: ${plan.want}

Searches run on eBay UK, UK sellers only: ${plan.queries.map((q) => `"${q}"`).join(", ")}${plan.max ? `, up to £${plan.max}` : ""}${plan.cond ? `, ${plan.cond} only` : ""}.

The listings they found, one a line: ref | title | condition | price | Buy It Now or auction | eBay's line on its specifics, when it has one.
<listings>
${items.map((item, n) => line(`r${n + 1}`, item)).join("\n")}
</listings>

Pick the listings that could be what they want and rate each one's fit: 5 exactly what they asked for, 4 a good fit, 3 would do (what they asked for with a shortfall they might accept: older, worn, an extra missing). Never pick one that is another model or product than the one they named, or one whose title or model shows it lacks a feature or size the request asks for. What it comes with is checked on its page afterwards: do not leave one out because its title does not say. Leave out everything else: another product or model, a part or accessory for it when they want the thing itself (or the thing when they want the part), a bundle or job lot unless they asked for one, an item sold for parts or not working unless they asked for that, an empty box, a manual or a photo of it, and anything the request rules out. Something it must come with is what the item is normally sold with: a device whose charger is a cable has its charger when the cable is there.
Judge from the title, the condition and eBay's line. Do not weigh the price, the postage or the seller: those are weighed against your fit afterwards.
At most ${MAX_PICKS} picks, best first, each with why: at most 12 words.`;
  const { output, costUsd } = await askClaude<{ picks: { ref: string; fit: number; why: string }[] }>({
    model: MODEL,
    effort: "low",
    system: SYSTEM,
    prompt,
    schema: JUDGE_SCHEMA,
    timeoutMs: 120_000,
  });
  const picks = new Map<number, { fit: number; why: string }>();
  for (const p of output.picks ?? []) {
    if (picks.size >= MAX_PICKS) break;
    const n = refOf(p.ref);
    if (!(n >= 0 && n < items.length) || picks.has(n) || !FIT[p.fit]) continue;
    picks.set(n, { fit: p.fit, why: String(p.why ?? "").trim().slice(0, 120) });
  }
  return { picks, costUsd };
}

// What the check is given of a listing it opens: the page as text and the photos' addresses.
type Opened = { item: EbayPick; facts: string; photos: string[] };
// Photos the check looks at: up to PHOTOS a listing, and at most MAX_IMAGES in one call (the API takes 100).
const PHOTOS = 8;
const MAX_IMAGES = 90;
const CHECK_SIZE = 7;

async function checkAll(
  ask: string,
  plan: EbayPlan,
  opened: Opened[],
): Promise<{ checks: Map<number, { fit: number; note: string; photos: string; stock: boolean }>; costUsd: number; looked: number }> {
  // The photos, twelve downloads at a time; one that fails is left out.
  const each = Math.max(1, Math.min(PHOTOS, Math.floor(MAX_IMAGES / opened.length)));
  const wanted = opened.flatMap((o, n) => o.photos.slice(0, each).map((url) => ({ n, url })));
  const got: { n: number; img: { media_type: string; data: string } | null }[] = [];
  for (let k = 0; k < wanted.length; k += 12) {
    got.push(...(await Promise.all(wanted.slice(k, k + 12).map(async (w) => ({ n: w.n, img: await photoOf(w.url) })))));
  }
  const parts: Block[] = [
    {
      type: "text",
      text: `${request(ask)}

What makes a good buy, as the search plan read it: ${plan.want}

These listings looked like the best buys from their titles. Here is what each one's page says (the item's specifics, the seller's note on the condition and the start of the description), followed by its photos.`,
    },
  ];
  let looked = 0;
  for (const [n, { item, facts }] of opened.entries()) {
    const imgs = got.filter((g) => g.n === n && g.img).map((g) => g.img!);
    looked += imgs.length;
    parts.push({
      type: "text",
      text: `<listing ref="r${n + 1}">
${line(`r${n + 1}`, item)}
${facts || "No details given."}
</listing>
${imgs.length ? `Its ${imgs.length} photo${imgs.length === 1 ? "" : "s"}:` : opened[n].photos.length ? "Its photos would not load, so judge it from the page." : "It has no photos."}`,
    });
    for (const img of imgs) parts.push({ type: "image", source: { type: "base64", ...img } });
  }
  const prompt = `For every listing, rate its fit again with its page and its photos: 5 exactly what they asked for, 4 a good fit, 3 would do, 2 or 1 not what they asked for after all (the wrong model or size, a part missing that they need, a fault, not working, or something the request rules out). The photos count as much as the page: damage, a fault, or another item than the title says makes it a 1 or 2 as the page would. Wear a used item is expected to have (scuffs, light scratches, worn pads) keeps its fit and goes in the photos line. A feature they asked for is missing only when the page or the photos say so or the model is one you know for certain lacks it; the first read picked these for having it. Something it must come with is what the item is normally sold with: a device whose charger is a cable has its charger when the cable is there.
Then a note of at most 15 words: the one thing to know before buying it, or what makes it a 1 or 2. Then a line on what its photos show of its state, and whether they are only stock or catalogue pictures. The page shows each note on its own, so never name another listing or its ref.
Do not weigh the price, the postage or the seller: those are weighed afterwards.`;
  const { output, costUsd } = await askClaude<{ checks: { ref: string; fit: number; note: string; photos: string; stock: boolean }[] }>({
    model: MODEL,
    effort: "medium",
    system: SYSTEM,
    parts,
    prompt,
    schema: CHECK_SCHEMA,
    timeoutMs: 180_000,
  });
  const checks = new Map<number, { fit: number; note: string; photos: string; stock: boolean }>();
  for (const c of output.checks ?? []) {
    const n = refOf(c.ref);
    if (!(n >= 0 && n < opened.length) || checks.has(n) || !(c.fit >= 1 && c.fit <= 5)) continue;
    checks.set(n, {
      fit: c.fit,
      note: String(c.note ?? "").trim().slice(0, 140),
      photos: String(c.photos ?? "").trim().slice(0, 140),
      stock: c.stock === true,
    });
  }
  return { checks, costUsd, looked };
}

// Auctions in their own order: the best fit, then the lowest current bid with postage.
const byBid = (a: EbayPick, b: EbayPick) => b.fit - a.fit || totalOf(a) - totalOf(b);

async function run(state: Job): Promise<void> {
  if (state.cancelled) return;
  const started = Date.now();
  state.step = "planning";
  state.progress = "Working out what to search for";
  const { plan, costUsd } = await planOf(state.ask);
  state.plan = plan;
  state.costUsd += costUsd;

  // Every query three times: Buy It Now and auctions ending within a day from UK sellers, and Buy It Now to
  // collect near Nottingham. A listing found by two searches is kept once. A search that fails (a timeout,
  // a 500) leaves the others to run; one eBay refuses (the keys, the day's calls) ends the searching and the
  // opening, and what came before is ranked.
  state.step = "searching";
  const lists: EbayItem[][] = [];
  const notes: string[] = [];
  let refused = false;
  let oldest = Number.POSITIVE_INFINITY;
  search: for (const [n, q] of plan.queries.entries()) {
    for (const kind of ["buy", "auctions", "collect"] as const) {
      const what = { buy: "", auctions: ", auctions ending today", collect: ", to collect near Nottingham" }[kind];
      state.progress = `Searching eBay for "${q}"${what} (${n + 1} of ${plan.queries.length})`;
      const r = await searchEbay({ q, max: plan.max, cond: plan.cond, auctions: kind === "auctions", pickup: kind === "collect", force: state.force });
      lists.push(r.items);
      if (!r.error) oldest = Math.min(oldest, r.at);
      if (r.warning) notes.push(`eBay left part of the search for "${q}"${what} out: ${r.warning}`);
      if (r.error) notes.push(`The search for "${q}"${what} ${r.refused ? "was refused" : "failed"}: ${r.error}`);
      if (r.refused) {
        refused = true;
        break search;
      }
    }
  }
  state.note = notes.join(" ") || null;
  state.asOf = Number.isFinite(oldest) ? clock.format(oldest) : null;
  // In turns, each search's listings in its own order, so a cut at MAX_LISTINGS takes from every search.
  const merged: EbayItem[] = [];
  const byId = new Map<string, EbayItem>();
  const twins = new Set<string>();
  for (let n = 0; lists.some((l) => n < l.length); n++) {
    for (const l of lists) {
      const item = l[n];
      if (!item) continue;
      const kept = byId.get(item.id);
      if (kept) {
        // Found again by the collection search: it can be collected, and eBay said how far.
        if (item.collect && !kept.collect) Object.assign(kept, { collect: true, miles: item.miles });
        continue;
      }
      // A seller listing the same thing several times shows once: the same title, seller and price.
      const twin = `${item.title.toLowerCase()}|${item.seller.name}|${item.price}`;
      if (twins.has(twin)) continue;
      twins.add(twin);
      // A copy: the searches' listings sit in their 15-minute cache, and these are opened and scored.
      const copy = { ...item, seller: { ...item.seller }, reasons: [], flags: [] };
      byId.set(item.id, copy);
      merged.push(copy);
    }
  }
  state.seen = merged.length;
  if (!merged.length) {
    const why = state.note ?? "The searches found nothing. Try saying it another way, or a bigger budget.";
    state.note = null;
    throw new Error(why);
  }
  const candidates = merged.slice(0, MAX_LISTINGS);
  state.read = candidates.length;

  state.step = "judging";
  state.progress = `Reading ${candidates.length} listings against what you asked for`;
  const judged = await judgeAll(state.ask, plan, candidates);
  state.costUsd += judged.costUsd;
  let items: EbayPick[] = [...judged.picks].map(([n, p]) => ({ ...candidates[n], fit: p.fit, why: p.why, note: null }));
  if (!items.length) throw new Error("None of the listings fit what you asked for. Try saying it another way.");
  state.picked = items.length;
  state.progress = "Working out how far the sellers are";
  await placeAll(items);

  // The best few of each list opened, four at a time, for their returns, rating and details; then the model
  // reads the details and rates each again, and one it rates under 3 is dropped. One that will not open keeps
  // its search result and is not checked. What a page says can move a listing down (no returns, a fault) and
  // let one not opened into the first five, so up to two more rounds open those: the five and the three
  // auctions the page leads with are ones whose page was read, unless eBay stops the opening.
  const rank = () => {
    for (const item of items) judge(item, FIT[item.fit]);
    const fixed = items.filter((i) => !i.auction);
    const median = medianTotal(fixed);
    const top = Math.max(...fixed.map((i) => i.score), 0);
    for (const item of fixed) {
      item.score = top ? Math.round((item.score / top) * 100) : 0;
      const total = totalOf(item);
      if (median && total < median * 0.8) item.reasons.push(`${money(Math.round(median - total))} under the middle price`);
    }
    // Buy It Now by value alone; auctions by fit, then the lowest bid with postage.
    return { fixed: fixed.sort((a, b) => b.score - a.score || b.fit - a.fit), auctions: items.filter((i) => i.auction).sort(byBid) };
  };
  let ranked = rank();
  const tried = new Set<EbayPick>();
  let next = [...ranked.fixed.slice(0, DEEP), ...ranked.auctions.slice(0, AUCTIONS)];
  for (let round = 0; round < 3 && next.length && !refused; round++) {
    state.step = "opening";
    state.progress = round
      ? `Opening ${next.length} more that moved up into the best`
      : `Opening the best ${next.length} listings for returns, ratings and details`;
    const opened: Opened[] = [];
    for (let n = 0; n < next.length && !refused; n += 4) {
      await Promise.all(
        next.slice(n, n + 4).map(async (item) => {
          tried.add(item);
          try {
            opened.push({ item, ...(await detail(item)) });
          } catch (e) {
            if (e instanceof EbayRefused && !refused) {
              refused = true;
              state.note = [state.note, `eBay stopped the opening: ${e.message}. The rest are ranked on their search results.`].filter(Boolean).join(" ");
            }
          }
        }),
      );
    }
    state.opened += opened.length;
    if (opened.length) {
      state.step = "checking";
      state.progress = `Reading the pages and photos of ${round ? `${opened.length} more` : `the ${opened.length} best`} against what you asked for`;
      // In calls of up to CHECK_SIZE listings side by side: one call with every photo made a round slow.
      const groups: Opened[][] = [];
      for (let n = 0; n < opened.length; n += CHECK_SIZE) groups.push(opened.slice(n, n + CHECK_SIZE));
      // A call that fails (a timeout, an overloaded API) leaves its listings unchecked, as one that will not
      // open is, rather than losing the ask; all are waited for, so no claude outlives the ask.
      const settled = await Promise.allSettled(groups.map((g) => checkAll(state.ask, plan, g)));
      const drop = new Set<EbayPick>();
      for (const [k, s] of settled.entries()) {
        if (s.status === "rejected") {
          const why = s.reason instanceof Error ? s.reason.message : String(s.reason);
          state.note = [state.note, `The check of ${groups[k].length} listings failed (${why}); they are ranked on their pages unread.`].filter(Boolean).join(" ");
          continue;
        }
        const { checks, costUsd, looked } = s.value;
        state.costUsd += costUsd;
        state.looked += looked;
        for (const [n, c] of checks) {
          const { item } = groups[k][n];
          if (c.fit < 3) drop.add(item);
          else item.fit = c.fit;
          item.note = c.note || null;
          item.photos = c.photos || null;
          item.stock = c.stock;
        }
      }
      state.dropped += drop.size;
      items = items.filter((i) => !drop.has(i));
      if (!items.length) throw new Error("On a closer look none of the listings fit what you asked for. Try saying it another way.");
    }
    ranked = rank();
    // The first eight rather than five, so one more round usually settles it.
    next = [...ranked.fixed.slice(0, TOP + 3), ...ranked.auctions.slice(0, AUCTIONS)].filter((i) => !tried.has(i));
  }

  state.items = ranked.fixed;
  // Not scored for value: a bid is not a price.
  state.auctions = ranked.auctions.map((i) => ({ ...i, score: 0 }));
  state.took = Math.round((Date.now() - started) / 1000);
  state.ended = Date.now();
  state.step = "done";
  state.progress = "";
}

// Asks by their text, kept KEEP_MS after they finish, and run one at a time in the process: each is three
// to eight claude processes (two at a time) and up to 47 eBay calls (12 searches, 13 + 11 + 11 opened), beside whatever task runs the scheduler has going.
const asks = new Map<string, Job>();
let queue: Promise<unknown> = Promise.resolve();

const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 500);
const keyOf = (ask: string) => clean(ask).toLowerCase();

/** The ask as it stands, or null when it has not been asked here in the last KEEP_MS. */
export function readAsk(text: string): EbayAsk | null {
  sweep();
  const kept = asks.get(keyOf(text));
  return kept ? snapshot(kept) : null;
}

/**
 * Start an ask, for the page's form. An ask already running or waiting is left to finish; a finished one
 * is kept and shown unless `again` (the page's Ask again), which runs it once more, asking eBay afresh.
 * One ask waits at most: a new one takes the place of one that has not started.
 */
export function startAsk(text: string, again: boolean): void {
  const ask = clean(text);
  if (!ask) return;
  sweep();
  const key = keyOf(ask);
  const kept = asks.get(key);
  if (kept && (!kept.ended || !again)) return;
  for (const [k, a] of asks) {
    if (a.step === "waiting" && k !== key) {
      a.cancelled = true;
      asks.delete(k);
    }
  }
  // A reader's handful at most; the oldest finished one goes first.
  for (const [k, a] of asks) if (asks.size >= 20 && a.ended) asks.delete(k);

  const ahead = [...asks.values()].some((a) => !a.ended);
  const job: Job = {
    ask,
    step: "waiting",
    progress: ahead ? "Waiting for the ask before it to finish" : "Starting",
    plan: null,
    items: [],
    auctions: [],
    seen: 0,
    read: 0,
    picked: 0,
    opened: 0,
    dropped: 0,
    looked: 0,
    costUsd: 0,
    took: 0,
    asOf: null,
    at: new Date().toISOString(),
    ended: 0,
    error: null,
    note: null,
    force: again,
    cancelled: false,
  };
  asks.set(key, job);
  queue = queue.then(() =>
    run(job).catch((e) => {
      job.step = "failed";
      job.error = e instanceof Error ? e.message : String(e);
      job.ended = Date.now();
    }),
  );
}

function sweep() {
  const now = Date.now();
  for (const [k, a] of asks) if (a.ended && now - a.ended > KEEP_MS) asks.delete(k);
}

// A copy for the page: the running ask keeps changing while the answer is sent. Only the page's fields.
function snapshot({ force, cancelled, ...a }: Job): EbayAsk {
  void force;
  void cancelled;
  return { ...a, plan: a.plan && { ...a.plan, queries: [...a.plan.queries] }, items: a.items.map((i) => ({ ...i })), auctions: a.auctions.map((i) => ({ ...i })) };
}
