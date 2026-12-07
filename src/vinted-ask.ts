// The Vinted ask (the /vinted page's "Describe it" box): the reader says what they want in their own
// words, and this turns it into a ranked list. The model does the two things code cannot: it turns the
// words into a search plan (a few Vinted queries, the size, a budget), and it reads every listing the
// searches found and rates how well each fits what was asked. Code does the rest, as the keyword search
// does: the searches themselves (searchVinted, one request at a time), opening the best few for their
// description and seller, and the value score, the model's fit standing in for the query match. Two
// Haiku calls; an ask runs in the background and the page polls it, since it takes about a minute. An
// ask starts only from the page's form, a POST (app/routes/admin/vinted.ts): opening /vinted?ask= reads
// it, so a link or an image pointing there cannot spend the reader's model usage.

import { askClaude } from "./claude.ts";
import { detail, judge, medianPrice, SIZE_IDS, searchVinted, VintedBlocked, type VintedItem } from "./vinted.ts";

const MODEL = "claude-haiku-5-5";
// The listings the model reads (a line each, about 35 tokens), the picks it may give, and how many of
// the best are opened for their description and seller (a request each).
const MAX_LISTINGS = 300;
const MAX_PICKS = 40;
const DEEP = 10;
// How much a fit counts against the price: an exact match at £30 about equals a "would do" at £10.
const FIT: Record<number, number> = { 5: 1.4, 4: 1.15, 3: 0.85 };
const KEEP_MS = 15 * 60_000;

export type AskPlan = {
  /** What makes a listing a good find, as the model read the request. */
  want: string;
  queries: string[];
  size: string | null;
  max: number | null;
  cond: string | null;
};

export type AskItem = VintedItem & { fit: number; why: string };

export type VintedAsk = {
  ask: string;
  step: "waiting" | "planning" | "searching" | "judging" | "checking" | "done" | "failed";
  /** What it is doing now, for the page while it waits. */
  progress: string;
  plan: AskPlan | null;
  items: AskItem[];
  /** Listings the searches found, after merging. */
  seen: number;
  /** Listings the model read. */
  read: number;
  checked: number;
  costUsd: number;
  took: number;
  at: string;
  /** When it finished, done or failed (ms), for how long it is kept. */
  ended: number;
  /** A failure, or a search Vinted stopped part way (the rest still ranked). */
  error: string | null;
  note: string | null;
};

type Job = VintedAsk & { force: boolean; cancelled: boolean };

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    want: {
      type: "string",
      description:
        "One or two sentences on what a good find is, written about the garment rather than the person (no 'the shopper', no 'you'): what it is, what it is for (worn at work, warmth, comfort) and what to avoid. The page shows it, and the judge of the listings reads it.",
    },
    queries: {
      type: "array",
      minItems: 2,
      maxItems: 4,
      items: { type: "string" },
      description:
        "2 to 4 searches as a person types them into Vinted's search box, 1 to 4 words each, every one different. No size, price or condition words.",
    },
    size: { type: "string", enum: ["any", ...Object.keys(SIZE_IDS)], description: 'The size they named ("medium" is M), else "any".' },
    maxPrice: { type: "number", description: "Their budget in pounds when they named one, else 0." },
    condition: {
      type: "string",
      enum: ["any", "new", "near_new"],
      description: '"new" only when they asked for new, "near_new" (very good or new) when they want it near new, else "any".',
    },
  },
  required: ["want", "queries", "size", "maxPrice", "condition"],
  additionalProperties: false,
};

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    // No maxItems: a list one over is refused and the whole answer written again (it was, on 2 of the
    // first 8 asks); the prompt asks for at most MAX_PICKS and code keeps the first MAX_PICKS.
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

const SYSTEM =
  "You help one shopper find clothes on Vinted UK, the second-hand marketplace. You answer by calling the StructuredOutput tool once, with the answer as its arguments. Never write the answer, or any JSON, as a text reply.";

async function planOf(ask: string): Promise<{ plan: AskPlan; costUsd: number }> {
  const prompt = `What the shopper wants, in their own words:
<request>
${ask}
</request>

Plan a search of Vinted UK's men's catalogue for it.
- queries: the garment by the names sellers put in their titles, and the close alternatives they would be just as happy with (for "something like a fleece", say "fleece", "quarter zip fleece", "sherpa fleece"); a brand or two known for exactly this only when it helps. Vinted matches the words in the title, so short and plain beats clever.
- size, maxPrice and condition are Vinted's own filters: only what the request says.
- want: what a good find is, from everything the request says, the use and the feel as well as the garment.`;
  const { output, costUsd } = await askClaude<{ want: string; queries: string[]; size: string; maxPrice: number; condition: string }>({
    model: MODEL,
    effort: "low",
    system: SYSTEM,
    prompt,
    schema: PLAN_SCHEMA,
    timeoutMs: 60_000,
  });
  const queries = [...new Set((output.queries ?? []).map((q) => String(q).trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, 4);
  if (!queries.length) throw new Error("The model planned no search");
  const max = Number(output.maxPrice);
  return {
    plan: {
      want: String(output.want ?? "").trim(),
      queries,
      size: output.size in SIZE_IDS ? output.size : null,
      max: max > 0 ? Math.min(Math.round(max), 1000) : null,
      cond: output.condition === "new" || output.condition === "near_new" ? output.condition : null,
    },
    costUsd,
  };
}

function line(ref: string, i: VintedItem): string {
  return [ref, i.title, i.brand || "no brand", `size ${i.size}`, i.condition, `£${i.price}`].join(" | ");
}

async function judgeAll(ask: string, plan: AskPlan, items: VintedItem[]): Promise<{ picks: Map<number, { fit: number; why: string }>; costUsd: number }> {
  const prompt = `What the shopper wants, in their own words:
<request>
${ask}
</request>

What makes a good find, as the search plan read it: ${plan.want}

Searches run on Vinted UK's men's catalogue: ${plan.queries.map((q) => `"${q}"`).join(", ")}${plan.size ? `, size ${plan.size}` : ""}${plan.max ? `, up to £${plan.max}` : ""}.

The listings they found, one a line: ref | title | brand | size | condition | price.
<listings>
${items.map((item, n) => line(`r${n + 1}`, item)).join("\n")}
</listings>

Pick the listings that could be what they want and rate each one's fit: 5 exactly what they asked for, 4 a good fit, 3 would do. Leave out everything else: another garment, a women's or kids' item, a costume, a bundle of several things, or anything the request rules out.
Judge from the title and the brand: the garment, the material when the title names it, and what the brand is known for (warmth, softness, how well it is made, whether it looks right for the use they named). Do not weigh price or condition: those are weighed against your fit afterwards.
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
    const n = Number(/^r(\d+)$/.exec(String(p.ref).trim())?.[1]) - 1;
    if (!(n >= 0 && n < items.length) || picks.has(n) || !FIT[p.fit]) continue;
    picks.set(n, { fit: p.fit, why: String(p.why ?? "").trim().slice(0, 120) });
  }
  return { picks, costUsd };
}

async function run(state: Job): Promise<void> {
  if (state.cancelled) return;
  const started = Date.now();
  state.step = "planning";
  state.progress = "Working out what to search for";
  const { plan, costUsd } = await planOf(state.ask);
  state.plan = plan;
  state.costUsd += costUsd;

  // Every search through Vinted's own filters, one page of each order (two requests). A listing found by
  // two searches is kept once. A search that fails (a timeout, a 500) leaves the others to run; one Vinted
  // refuses (403, 429, a challenge) ends the searching and the deeper check, and what came before is
  // ranked. A rerun asks Vinted again rather than reading the searches' 15-minute cache, which keeps a
  // failed search's error too.
  state.step = "searching";
  const lists: VintedItem[][] = [];
  const notes: string[] = [];
  let blocked = false;
  for (const [n, q] of plan.queries.entries()) {
    state.progress = `Searching Vinted for "${q}" (${n + 1} of ${plan.queries.length})`;
    const r = await searchVinted({ q, size: plan.size ?? undefined, max: plan.max ?? undefined, cond: plan.cond ?? undefined, kind: "any", pages: 1, deep: 0, force: state.force });
    lists.push(r.items);
    if (r.error) notes.push(`The search for "${q}" ${r.blocked !== null ? "stopped" : "failed"}: ${r.error}`);
    if (r.blocked !== null) {
      blocked = true;
      break;
    }
  }
  state.note = notes.join(" ") || null;
  // In turns, each search's listings in its own order, so a cut at MAX_LISTINGS takes from every search.
  const merged: VintedItem[] = [];
  const seen = new Set<string>();
  for (let n = 0; lists.some((l) => n < l.length); n++) {
    for (const l of lists) {
      const item = l[n];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      // A copy: the searches' listings sit in their 15-minute cache, and these are scored again.
      merged.push({ ...item, reasons: [], flags: [] });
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
  const items: AskItem[] = [...judged.picks].map(([n, p]) => ({ ...candidates[n], fit: p.fit, why: p.why }));
  if (!items.length) throw new Error("None of the listings fit what you asked for. Try saying it another way.");

  // Value with the fit as the match, then the best few opened for holes, measurements and the seller,
  // and scored again with what their pages said.
  for (const item of items) judge(item, plan.size, "", FIT[item.fit]);
  const best = [...items].sort((a, b) => b.score - a.score).slice(0, DEEP);
  state.step = "checking";
  if (!blocked) {
    for (const [n, item] of best.entries()) {
      state.progress = `Opening the best ${best.length} listings for flaws, measurements and the seller (${n + 1} of ${best.length})`;
      try {
        await detail(item);
        state.checked++;
      } catch (e) {
        if (e instanceof VintedBlocked) {
          state.note = [state.note, `Vinted stopped the deeper check: ${e.message}. The rest are ranked on their cards.`].filter(Boolean).join(" ");
          break;
        }
        // A listing that will not open keeps its card's data.
      }
    }
  }
  for (const item of items) judge(item, plan.size, "", FIT[item.fit]);
  const top = Math.max(...items.map((i) => i.score), 0);
  const median = medianPrice(items);
  for (const item of items) {
    item.score = top ? Math.round((item.score / top) * 100) : 0;
    if (median && item.price < median * 0.8) item.reasons.push(`£${(median - item.price).toFixed(0)} under the median`);
  }
  items.sort((a, b) => b.score - a.score || b.fit - a.fit || a.price - b.price);
  state.items = items;
  state.took = Math.round((Date.now() - started) / 1000);
  state.ended = Date.now();
  state.step = "done";
  state.progress = "";
}

// Asks by their text, kept KEEP_MS after they finish, and run one at a time in the process: each is two
// claude processes and a few dozen Vinted requests, beside whatever task runs the scheduler has going.
const asks = new Map<string, Job>();
let queue: Promise<unknown> = Promise.resolve();

const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 500);
const keyOf = (ask: string) => clean(ask).toLowerCase();

/** The ask as it stands, or null when it has not been asked here in the last KEEP_MS. */
export function readAsk(text: string): VintedAsk | null {
  sweep();
  const kept = asks.get(keyOf(text));
  return kept ? snapshot(kept) : null;
}

/**
 * Start an ask, for the page's form. An ask already running or waiting is left to finish; a finished one
 * is kept and shown unless `again` (the page's Ask again), which runs it once more, asking Vinted afresh.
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
    seen: 0,
    read: 0,
    checked: 0,
    costUsd: 0,
    took: 0,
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
function snapshot({ force, cancelled, ...a }: Job): VintedAsk {
  void force;
  void cancelled;
  return { ...a, plan: a.plan && { ...a.plan, queries: [...a.plan.queries] }, items: [...a.items] };
}
