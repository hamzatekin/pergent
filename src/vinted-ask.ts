// The Vinted ask (the /vinted page's "Describe it" box): the reader says what they want in their own
// words, and this turns it into picks. The model does what code cannot: it turns the words into a search
// plan (the pieces to look for, a few Vinted queries each, a budget), asks back when an answer would change
// the search, and reads every listing the searches found, rating how well each fits. Code does the rest,
// as the keyword search does: the searches themselves (searchVinted, one request at a time), opening the
// best few for their description and seller, and the value score, the model's fit standing in for the
// query match.
//
// One garment is one piece: a ranked list. A look ("Dean Winchester style") is an outfit, a piece for each
// thing worn at once (a jacket, a flannel shirt, jeans, boots), each with its own picks, which the page
// stacks head to feet for the reader to swipe through. The reader's usual sizes (tops, waist, shoes; kept
// in the database's state) fill in whatever the words do not name.
//
// An ask runs in the background and the page polls it, since it takes a minute or two. It is kept in the
// database (vinted_asks) for KEEP_DAYS, so the reader can come back to it, and its picks' pages can be
// opened again to drop what has sold since (refreshAsk). An ask, its answers, a rerun and the availability
// check all start only from the page's forms, a POST (app/routes/admin/vinted.ts): opening /vinted?id=
// reads it, so a link or an image pointing there cannot spend the reader's model usage.

import { askClaude } from "./claude.ts";
import { deleteVintedAsk, getState, getVintedAsk, listVintedAsks, pruneVintedAsks, saveVintedAsk, setState } from "./db.ts";
import { detail, judge, medianPrice, SIZE_IDS, searchVinted, sizeId, VintedBlocked, type VintedItem } from "./vinted.ts";

const MODEL = "claude-haiku-5-5";
// One garment: the listings the model reads (a line each, about 35 tokens), the picks it may give, and how
// many of the best are opened for their description and seller (a request each).
const MAX_LISTINGS = 300;
const MAX_PICKS = 40;
const DEEP = 10;
// An outfit: the pieces at most, and for each piece its listings, its picks and how many are opened. Six
// pieces of two searches are 12 requests to Vinted and 12 more for the pages, about what one garment takes.
const MAX_PIECES = 6;
const PIECE_LISTINGS = 90;
const PIECE_PICKS = 12;
const PIECE_DEEP = 2;
// How much a fit counts against the price: an exact match at £30 about equals a "would do" at £10.
const FIT: Record<number, number> = { 5: 1.4, 4: 1.15, 3: 0.85 };
// How long an ask is kept and how many the page lists.
const KEEP_DAYS = 30;
const RECENT = 30;
// An availability check: how many picks' pages it opens, the wait between two on top of the collector's
// own gap, and how long a pick just opened is left alone, so the next check takes the ones after it. The
// first check opened all 60 picks of an outfit a second apart, and Vinted answered 429 at the 24th, after
// about 55 requests in five minutes with the ask's own.
const REFRESH_MAX = 20;
const REFRESH_WAIT_MS = 1_500;
const REFRESH_FRESH_MS = 30 * 60_000;

/** Where a piece is worn, in the order the page stacks an outfit: head to feet, then what is carried. */
export const PLACES = ["head", "neck", "outer", "top", "under", "bottom", "feet", "extra"] as const;
export type Place = (typeof PLACES)[number];
export type SizeKind = "top" | "waist" | "shoe" | "none";

/** The reader's usual sizes, as Vinted's cards write them ("M", "W32", "9"), "" for not set, and a line the model always reads. */
export type Sizes = { top: string; waist: string; shoe: string; note: string };
// What the reader said they wear (2026-12-25), until they save their own.
const USUAL: Sizes = { top: "M", waist: "W32", shoe: "", note: "" };

export type AskSlot = {
  /** The piece, as a label: "Flannel shirt". */
  name: string;
  place: Place;
  /** What makes a listing a good one for this piece. */
  want: string;
  queries: string[];
  /** How the piece is sized: the letters, a waist, a UK shoe size, or not at all (a hat, a belt). */
  kind: SizeKind;
  /** The size Vinted was filtered by, null for any; and whether the ask's words named it or it is the reader's usual. */
  size: string | null;
  sizeFrom: "asked" | "usual" | null;
};

export type AskPlan = {
  /** What makes a good find, as the model read the request. */
  want: string;
  /** Several pieces that go together, shown stacked; else one garment, shown as a list. */
  outfit: boolean;
  slots: AskSlot[];
  /** A piece's price ceiling. */
  max: number | null;
  cond: string | null;
};

export type AskQuestion = { question: string; options: string[] };
export type AskAnswer = { question: string; answer: string };
/** A pick: the listing, the piece of the plan it is for, and how well the model thinks it fits. */
export type AskItem = VintedItem & { slot: number; fit: number; why: string; /** When its page was last opened (ms). */ opened?: number };

export type VintedAsk = {
  id: number;
  ask: string;
  step: "waiting" | "planning" | "asking" | "searching" | "judging" | "checking" | "done" | "failed";
  /** What it is doing now, for the page while it waits. */
  progress: string;
  /** What the model asked back before searching (step asking), and what the reader said: null until they
   * answer or skip, then only the questions they answered. */
  questions: AskQuestion[];
  answers: AskAnswer[] | null;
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
  /** When it finished, done or failed (ms), for the page to know it has stopped. */
  ended: number;
  /** A failure, or a search Vinted stopped part way (the rest still ranked). */
  error: string | null;
  note: string | null;
  /** The availability check: when the picks' pages were last opened again, and how far one has got. */
  fresh: { at: string | null; running: boolean; done: number; total: number; note: string | null };
};

export type AskSummary = { id: number; ask: string; at: string; step: VintedAsk["step"]; picks: number; pieces: number };

type Job = VintedAsk & {
  /** Ask Vinted afresh rather than reading the searches' 15-minute cache (a rerun). */
  force: boolean;
  cancelled: boolean;
  /** The plan in hand stands (the reader skipped the questions it came with). */
  planned: boolean;
  /** A new ask that has not started: the only kind a newer one may take the place of. */
  fresh0: boolean;
};

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    want: {
      type: "string",
      description:
        "One or two sentences on what a good find is, written about the clothes rather than the person (no 'the shopper', no 'you'): what it is, what it is for (worn at work, warmth, comfort, the look) and what to avoid. The page shows it, and the judge of the listings reads it.",
    },
    outfit: { type: "boolean", description: "True for a look or several pieces worn together, false for one kind of garment." },
    // No maxItems anywhere here: a list one over is refused and the whole answer written again; code keeps
    // the first few.
    slots: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: 'The piece as a short label, as "Flannel shirt".' },
          place: { type: "string", enum: [...PLACES], description: "Where it is worn." },
          queries: {
            type: "array",
            minItems: 1,
            items: { type: "string" },
            description: "Searches as a person types them into Vinted's search box, 1 to 4 words each, every one different. No size, price or condition words.",
          },
          sizeKind: { type: "string", enum: ["top", "waist", "shoe", "none"], description: "How the piece is sized." },
          size: { type: "string", description: 'A size only when the request or an answer names one for this piece: "M", "W32", "9" (UK shoe), or "any" when they say size does not matter. Else "".' },
          want: { type: "string", description: "One sentence on what makes a listing a good one for this piece." },
        },
        required: ["name", "place", "queries", "sizeKind", "size", "want"],
        additionalProperties: false,
      },
    },
    maxPrice: { type: "number", description: "Their budget for one piece in pounds when they named one, else 0." },
    condition: {
      type: "string",
      enum: ["any", "new", "near_new"],
      description: '"new" only when they asked for new, "near_new" (very good or new) when they want it near new, else "any".',
    },
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "One short question." },
          options: { type: "array", items: { type: "string" }, description: "2 to 4 answers to pick from, a few words each." },
        },
        required: ["question", "options"],
        additionalProperties: false,
      },
    },
  },
  required: ["want", "outfit", "slots", "maxPrice", "condition", "questions"],
  additionalProperties: false,
};

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    // No maxItems: a list one over is refused and the whole answer written again (it was, on 2 of the
    // first 8 asks); the prompt says how many at most and code keeps that many.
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

// The reader's usual sizes: the state's, or what they said they wear while none is saved.
export function readSizes(): Sizes {
  try {
    const kept = JSON.parse(getState("vinted-sizes") ?? "null") as Partial<Sizes> | null;
    if (kept) return { top: String(kept.top ?? ""), waist: String(kept.waist ?? ""), shoe: String(kept.shoe ?? ""), note: String(kept.note ?? "") };
  } catch {
    // An unreadable value is as good as none.
  }
  return { ...USUAL };
}

/** Save the sizes form: each a size Vinted can filter by, or "" for not set. */
export function saveSizes(input: Record<keyof Sizes, string>) {
  const top = input.top in SIZE_IDS ? input.top : "";
  const waist = /^W\d\d$/.test(input.waist) && sizeId(input.waist) ? input.waist : "";
  const shoe = /^\d/.test(input.shoe) && sizeId(input.shoe) ? input.shoe : "";
  setState("vinted-sizes", JSON.stringify({ top, waist, shoe, note: clean(input.note).slice(0, 200) } satisfies Sizes));
}

const SIZE_WORDS: Record<string, string> = { "EXTRA SMALL": "XS", SMALL: "S", MEDIUM: "M", LARGE: "L", "EXTRA LARGE": "XL" };

// A piece's size: the one the ask's words named when Vinted has it for that kind of piece, else the
// reader's usual one, else any.
function sizeOf(kind: SizeKind, named: string, usual: Sizes): Pick<AskSlot, "size" | "sizeFrom"> {
  const said = named.trim().toUpperCase();
  if (said === "ANY") return { size: null, sizeFrom: "asked" };
  const asked =
    kind === "top" ? (SIZE_WORDS[said] ?? said) : kind === "waist" ? `W${/\d{2}/.exec(said)?.[0] ?? ""}` : kind === "shoe" ? (/\d{1,2}(\.5)?/.exec(said)?.[0] ?? "") : "";
  if (said && kind !== "none" && sizeId(asked) && (kind !== "top" || asked in SIZE_IDS)) return { size: asked, sizeFrom: "asked" };
  const mine = kind === "top" ? usual.top : kind === "waist" ? usual.waist : kind === "shoe" ? usual.shoe : "";
  return sizeId(mine) ? { size: mine, sizeFrom: "usual" } : { size: null, sizeFrom: null };
}

// What to ask when the plan has a piece that comes in sizes and neither the words nor My sizes gives one:
// without it the boots of an outfit come in every size. The answer goes to the plan like any other.
const SIZE_ASK: Record<Exclude<SizeKind, "none">, AskQuestion> = {
  top: { question: "What size do you wear in tops? (My sizes keeps it for next time.)", options: ["S", "M", "L", "XL"] },
  waist: { question: "What waist do you wear? (My sizes keeps it for next time.)", options: ["30", "32", "34", "36"] },
  shoe: { question: "What UK shoe size do you wear? (My sizes keeps it for next time.)", options: ["7", "8", "9", "10", "11"] },
};
function sizeQuestions(plan: AskPlan): AskQuestion[] {
  const kinds = new Set(plan.slots.filter((s) => s.kind !== "none" && !s.size && !s.sizeFrom).map((s) => s.kind as Exclude<SizeKind, "none">));
  return [...kinds].map((k) => SIZE_ASK[k]);
}

const answered = (answers: AskAnswer[] | null) =>
  answers?.length ? `\nWhat they said when asked:\n${answers.map((a) => `- ${a.question} ${a.answer}`).join("\n")}\n` : "";

type PlanOutput = {
  want: string;
  outfit: boolean;
  slots: { name: string; place: string; queries: string[]; sizeKind: string; size: string; want: string }[];
  maxPrice: number;
  condition: string;
  questions: { question: string; options: string[] }[];
};

async function planOf(ask: string, answers: AskAnswer[] | null, usual: Sizes): Promise<{ plan: AskPlan; questions: AskQuestion[]; costUsd: number }> {
  const sizes = [`tops ${usual.top || "not set"}`, `waist ${usual.waist || "not set"}`, `shoes ${usual.shoe ? `UK ${usual.shoe}` : "not set"}`].join(", ");
  const prompt = `What the shopper wants, in their own words:
<request>
${ask}
</request>
${answered(answers)}
Their usual sizes: ${sizes}.${usual.note ? ` What they always want: ${usual.note}` : ""}

Plan a search of Vinted UK's men's catalogue for it.
- outfit: true when they ask for a look, a style or several pieces worn together (a character's or a person's style, an occasion, "an outfit"); false when they want one kind of garment.
- slots: the pieces to search for. One kind of garment is one slot. An outfit is 3 to ${MAX_PIECES} slots, one for each piece worn at once to make the look, the pieces the look is known for first (for a film or TV character, what they wear in most scenes).
  - name: the piece as a short label, "Flannel shirt".
  - place: head (hat, cap), neck (scarf), outer (jacket, coat), top (the shirt or jumper that shows), under (a T-shirt or henley worn under the top), bottom (jeans, trousers), feet (boots, shoes), extra (belt, bag, watch).
  - queries: the piece by the names sellers put in their titles. Vinted matches the words in the title, so short and plain beats clever. For one garment 2 to 4: the garment and the close alternatives they would be just as happy with (for "something like a fleece", say "fleece", "quarter zip fleece", "sherpa fleece"). For a piece of an outfit 1 or 2, with the colour or pattern the look needs ("red plaid flannel shirt"). A brand only when it is known for exactly this.
  - sizeKind: top for what comes in S, M, L (shirts, knitwear, jackets, coats), waist for jeans and trousers, shoe for footwear, none for hats, scarves, belts and bags.
  - size: only a size the request or an answer names for this piece; their usual size is used otherwise, so leave it "".
  - want: what makes a listing a good one for this piece; for an outfit, the colour, cut and material that fit the look.
- maxPrice and condition are Vinted's own filters: only what the request or an answer says.
- want: what a good find is, from everything the request says, the use and the feel as well as the clothes.
- questions: ${
    answers === null
      ? `what to ask them before searching, at most 3, each with 2 to 4 options to pick from. They may not know what they want, so make the options real choices someone unsure can pick between (not "what style do you like?" but "which is closer?" with the styles named). Ask when the answer would change the searches or the picks and the request does not say: which of two quite different readings of it, the look or the era, how warm or how smart, the budget when it could be anything. Never a size they have set above, never what the request already says. They can skip every question, so the plan above must stand without the answers. Most requests leave one or two such things open, so ask them; an empty list only when the request already settles what it is, the look and roughly what to spend.`
      : "an empty list: they have been asked."
  }`;
  const { output, costUsd } = await askClaude<PlanOutput>({ model: MODEL, effort: "low", system: SYSTEM, prompt, schema: PLAN_SCHEMA, timeoutMs: 90_000 });

  const raw = (Array.isArray(output.slots) ? output.slots : []).slice(0, MAX_PIECES);
  const outfit = raw.length > 1;
  const slots: AskSlot[] = [];
  for (const s of raw) {
    const queries = [...new Set((s.queries ?? []).map((q) => String(q).trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, outfit ? 2 : 4);
    if (!queries.length) continue;
    const kind = (["top", "waist", "shoe", "none"] as const).find((k) => k === s.sizeKind) ?? "none";
    slots.push({
      name: clean(String(s.name ?? "")).slice(0, 40) || queries[0],
      place: PLACES.find((p) => p === s.place) ?? "extra",
      want: clean(String(s.want ?? "")).slice(0, 300),
      queries,
      kind,
      ...sizeOf(kind, String(s.size ?? ""), usual),
    });
  }
  if (!slots.length) throw new Error("The model planned no search");
  // Head to feet, as the page stacks them; pieces worn in the same place keep the model's order.
  slots.sort((a, b) => PLACES.indexOf(a.place) - PLACES.indexOf(b.place));
  const max = Number(output.maxPrice);
  const questions = (Array.isArray(output.questions) ? output.questions : [])
    .map((q) => ({
      question: clean(String(q.question ?? "")).slice(0, 160),
      options: [...new Set((q.options ?? []).map((o) => clean(String(o)).slice(0, 60)).filter(Boolean))].slice(0, 4),
    }))
    .filter((q) => q.question && q.options.length >= 2)
    .slice(0, 3);
  return {
    plan: {
      want: clean(String(output.want ?? "")).slice(0, 500),
      outfit: slots.length > 1,
      slots,
      max: max > 0 ? Math.min(Math.round(max), 1000) : null,
      cond: output.condition === "new" || output.condition === "near_new" ? output.condition : null,
    },
    questions,
    costUsd,
  };
}

function line(ref: string, i: VintedItem): string {
  return [ref, i.title, i.brand || "no brand", `size ${i.size}`, i.condition, `£${i.price}`].join(" | ");
}

// One piece's listings read against the ask: the picks by their place in `items`, at most `most`.
async function judgeAll(job: Job, plan: AskPlan, slot: AskSlot, items: VintedItem[], most: number): Promise<{ picks: Map<number, { fit: number; why: string }>; costUsd: number }> {
  const piece = plan.outfit
    ? `They want an outfit, and these listings are for one piece of it: ${slot.name}. What makes a good one: ${slot.want}
The whole look, as the search plan read it: ${plan.want}`
    : `What makes a good find, as the search plan read it: ${plan.want}`;
  const prompt = `What the shopper wants, in their own words:
<request>
${job.ask}
</request>
${answered(job.answers)}
${piece}

Searches run on Vinted UK's men's catalogue: ${slot.queries.map((q) => `"${q}"`).join(", ")}${slot.size ? `, size ${slot.size}` : ""}${plan.max ? `, up to £${plan.max}` : ""}.

The listings they found, one a line: ref | title | brand | size | condition | price.
<listings>
${items.map((item, n) => line(`r${n + 1}`, item)).join("\n")}
</listings>

Pick the listings that could be ${plan.outfit ? `the ${slot.name.toLowerCase()} of that look` : "what they want"} and rate each one's fit: 5 exactly ${plan.outfit ? "right for the look" : "what they asked for"}, 4 a good fit, 3 would do. Leave out everything else: another garment, a women's or kids' item, a costume, a bundle of several things, or anything the request rules out.
Judge from the title and the brand: the garment, the colour and the material when the title names them, and what the brand is known for (warmth, softness, how well it is made, whether it looks right for ${plan.outfit ? "the look" : "the use they named"}). Do not weigh price or condition: those are weighed against your fit afterwards.
At most ${most} picks, best first, each with why: at most 12 words.`;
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
    if (picks.size >= most) break;
    const n = Number(/^r(\d+)$/.exec(String(p.ref).trim())?.[1]) - 1;
    if (!(n >= 0 && n < items.length) || picks.has(n) || !FIT[p.fit]) continue;
    picks.set(n, { fit: p.fit, why: String(p.why ?? "").trim().slice(0, 120) });
  }
  return { picks, costUsd };
}

// Value with the fit as the match, piece by piece: each pick against the best still for sale of its own
// piece (0 to 100), a line for one well under its piece's median, and the picks in the plan's order, the
// best of each piece first.
function rank(items: AskItem[], plan: AskPlan) {
  for (const [s, slot] of plan.slots.entries()) {
    const mine = items.filter((i) => i.slot === s);
    for (const item of mine) judge(item, slot.size, "", FIT[item.fit]);
    const live = mine.filter((i) => !i.gone);
    const top = Math.max(...live.map((i) => i.score), 0);
    const median = medianPrice(live);
    for (const item of mine) {
      item.score = top ? Math.min(100, Math.round((item.score / top) * 100)) : 0;
      if (median && item.price < median * 0.8) item.reasons.push(`£${(median - item.price).toFixed(0)} under the median`);
    }
  }
  items.sort((a, b) => a.slot - b.slot || b.score - a.score || b.fit - a.fit || a.price - b.price);
}

// The best few of each piece by raw value, the pieces in turns, for the pages worth opening first.
function bestOf(items: AskItem[], plan: AskPlan, each: number): AskItem[] {
  const lists = plan.slots.map((slot, s) => {
    const mine = items.filter((i) => i.slot === s && !i.gone);
    for (const item of mine) judge(item, slot.size, "", FIT[item.fit]);
    return mine.sort((a, b) => b.score - a.score).slice(0, each);
  });
  const out: AskItem[] = [];
  for (let n = 0; lists.some((l) => n < l.length); n++) for (const l of lists) if (l[n]) out.push(l[n]);
  return out;
}

const article = (name: string) => `the ${name.toLowerCase()}`;

async function run(job: Job): Promise<void> {
  if (job.cancelled) return;
  const started = Date.now();
  job.fresh0 = false;
  if (!job.planned || !job.plan) {
    job.step = "planning";
    job.progress = "Working out what to search for";
    const { plan, questions, costUsd } = await planOf(job.ask, job.answers, readSizes());
    job.plan = plan;
    job.costUsd += costUsd;
    // Asked back: the ask stops here, kept, until the reader answers or skips (answerAsk). A piece sized
    // in a way the reader has no usual size for (shoes, until they set one) is asked first, by code.
    const asked = job.answers === null ? [...sizeQuestions(plan), ...questions].slice(0, 3) : [];
    if (asked.length) {
      job.questions = asked;
      job.step = "asking";
      job.progress = "";
      return;
    }
    job.answers ??= [];
  }
  const plan = job.plan;
  const single = !plan.outfit;

  // Every search through Vinted's own filters: for one garment a page of each order (two requests a
  // search), for an outfit's piece the relevance page alone. A listing found by two searches is kept once.
  // A search that fails (a timeout, a 500) leaves the others to run; one Vinted refuses (403, 429, a
  // challenge) ends the searching and the deeper check, and what came before is ranked. A rerun asks Vinted
  // again rather than reading the searches' 15-minute cache, which keeps a failed search's error too.
  // Each piece's listings go to the model as soon as its searches are in, two calls at a time, while the
  // next piece is searched.
  job.step = "searching";
  const notes: string[] = [];
  const perSlot: AskItem[][] = plan.slots.map(() => []);
  const reading: Promise<void>[] = [];
  let calls: Promise<unknown>[] = [Promise.resolve(), Promise.resolve()];
  let blocked = false;
  const searches = plan.slots.reduce((n, s) => n + s.queries.length, 0);
  let searched = 0;
  for (const [s, slot] of plan.slots.entries()) {
    if (blocked) break;
    const lists: VintedItem[][] = [];
    for (const q of slot.queries) {
      searched++;
      job.progress = `Searching Vinted for ${single ? "" : `${article(slot.name)}: `}"${q}" (${searched} of ${searches})`;
      const r = await searchVinted({ q, size: slot.size ?? undefined, max: plan.max ?? undefined, cond: plan.cond ?? undefined, kind: "any", pages: 1, deep: 0, orders: single ? 2 : 1, force: job.force });
      lists.push(r.items);
      if (r.error) notes.push(`The search for "${q}" ${r.blocked !== null ? "stopped" : "failed"}: ${r.error}`);
      if (r.blocked !== null) {
        blocked = true;
        break;
      }
    }
    // In turns, each search's listings in its own order, so a cut takes from every search.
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
    job.seen += merged.length;
    if (!merged.length) {
      if (!single && !blocked) notes.push(`Nothing found for ${article(slot.name)}.`);
      continue;
    }
    const candidates = merged.slice(0, single ? MAX_LISTINGS : PIECE_LISTINGS);
    job.read += candidates.length;
    const turn = calls[0].then(async () => {
      try {
        const judged = await judgeAll(job, plan, slot, candidates, single ? MAX_PICKS : PIECE_PICKS);
        job.costUsd += judged.costUsd;
        perSlot[s] = [...judged.picks].map(([n, p]) => ({ ...candidates[n], slot: s, fit: p.fit, why: p.why }));
        if (!single && !perSlot[s].length) notes.push(`None of the listings fit ${article(slot.name)}.`);
      } catch (e) {
        // One garment is the whole ask, so its failure is the ask's; an outfit goes on without the piece.
        if (single) throw e;
        notes.push(`Reading the listings for ${article(slot.name)} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    reading.push(turn);
    calls = [calls[1], turn.catch(() => {})];
  }
  job.note = notes.join(" ") || null;
  if (!job.seen) {
    const why = job.note ?? "The searches found nothing. Try saying it another way, or a bigger budget.";
    job.note = null;
    throw new Error(why);
  }

  job.step = "judging";
  job.progress = `Reading ${job.read} listings against what you asked for`;
  await Promise.all(reading);
  job.note = notes.join(" ") || null;
  const items = perSlot.flat();
  if (!items.length) throw new Error("None of the listings fit what you asked for. Try saying it another way.");

  // The best few opened for holes, measurements and the seller (and whether they have sold since the
  // catalogue listed them), then everything scored again with what their pages said.
  job.step = "checking";
  const best = bestOf(items, plan, single ? DEEP : PIECE_DEEP);
  if (!blocked) {
    for (const [n, item] of best.entries()) {
      job.progress = `Opening the best ${best.length} listings for flaws, measurements and the seller (${n + 1} of ${best.length})`;
      try {
        await detail(item);
        item.opened = Date.now();
        job.checked++;
      } catch (e) {
        if (e instanceof VintedBlocked) {
          job.note = [job.note, `Vinted stopped the deeper check: ${e.message}. The rest are ranked on their cards.`].filter(Boolean).join(" ");
          break;
        }
        // A listing that will not open keeps its card's data.
      }
    }
  }
  rank(items, plan);
  job.items = items;
  job.took = Math.round((Date.now() - started) / 1000);
  job.ended = Date.now();
  job.step = "done";
  job.progress = "";
}

// The availability check: the picks still thought for sale have their pages opened again, the best of each
// piece first and REFRESH_MAX at most, leaving those opened in the last half hour for the next check: one
// that has sold or been taken down since is marked (the page then leaves it out), a changed price is
// taken, and each is scored again with its description. A request a pick, slower than a search; Vinted
// refusing one stops the check, and what was opened before it stands.
const toCheck = (job: VintedAsk) => {
  const stale = Date.now() - REFRESH_FRESH_MS;
  return job.plan ? bestOf(job.items, job.plan, job.items.length).filter((i) => (i.opened ?? 0) < stale).slice(0, REFRESH_MAX) : [];
};

async function refresh(job: Job): Promise<void> {
  if (!job.plan) return;
  const picks = toCheck(job);
  job.fresh = { at: job.fresh.at, running: true, done: 0, total: picks.length, note: null };
  try {
    for (const [n, item] of picks.entries()) {
      if (n) await new Promise((r) => setTimeout(r, REFRESH_WAIT_MS));
      try {
        await detail(item);
        item.opened = Date.now();
      } catch (e) {
        if (e instanceof VintedBlocked) {
          job.fresh.note = `Vinted stopped the check after ${job.fresh.done} of ${picks.length}: ${e.message}.`;
          break;
        }
        // A page that will not open this once says nothing about the listing.
      }
      job.fresh.done++;
    }
  } finally {
    rank(job.items, job.plan);
    const left = job.items.filter((i) => !i.gone).length;
    if (!job.fresh.note && left > job.fresh.done) job.fresh.note = `That was the best ${job.fresh.done} of ${left}; checking again takes the next ones.`;
    // A stopped check counts as one too: the page asks again only when the reader does.
    job.fresh.at = new Date().toISOString();
    job.fresh.running = false;
  }
}

// The asks at work or waiting their turn, by id; every other ask is its row in the database. They run one
// at a time in the process: each is a few claude processes and a few dozen Vinted requests, beside whatever
// task runs the scheduler has going.
const live = new Map<number, Job>();
let queue: Promise<unknown> = Promise.resolve();

const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 500);
const GOING: VintedAsk["step"][] = ["waiting", "planning", "searching", "judging", "checking"];

// The row as the page reads it: the running ask keeps changing while the answer is sent, so a copy.
function snapshot({ force, cancelled, planned, fresh0, ...a }: Job): VintedAsk {
  void force;
  void cancelled;
  void planned;
  void fresh0;
  return { ...a, plan: a.plan && { ...a.plan, slots: a.plan.slots.map((s) => ({ ...s })) }, items: [...a.items], fresh: { ...a.fresh } };
}

const persist = (job: Job) => saveVintedAsk(job.id, job.ask, JSON.stringify(snapshot(job)));

function load(id: number): VintedAsk | null {
  const data = getVintedAsk(id);
  if (!data) return null;
  try {
    const a = JSON.parse(data) as VintedAsk;
    return a.step ? { ...a, id } : null;
  } catch {
    return null;
  }
}

function enqueue(job: Job, work: (job: Job) => Promise<void>) {
  const ahead = live.size > 0;
  live.set(job.id, job);
  if (job.step === "waiting") job.progress = ahead ? "Waiting for the ask before it to finish" : "Starting";
  queue = queue
    .then(() => work(job))
    .catch((e) => {
      const why = e instanceof Error ? e.message : String(e);
      // A check that broke leaves the finished ask as it was, with a line saying so.
      if (job.step === "done") {
        job.fresh = { ...job.fresh, running: false, note: `The check failed: ${why}` };
        return;
      }
      job.step = "failed";
      job.error = why;
      job.ended = Date.now();
    })
    .then(() => {
      live.delete(job.id);
      if (!job.cancelled) persist(job);
    })
    // A database that will not take the row must not stop the asks after this one.
    .catch(() => {});
}

/** The ask as it stands, or null when there is none by that id (never asked, or older than KEEP_DAYS). */
export function readAsk(id: number): VintedAsk | null {
  const job = live.get(id);
  if (job) return snapshot(job);
  const kept = load(id);
  if (!kept) return null;
  // Its row says it is at work and nothing here is: the server was restarted under it.
  if (GOING.includes(kept.step)) return { ...kept, step: "failed", progress: "", error: "The server restarted while this was running. Try again runs it once more.", ended: 1 };
  return kept.fresh.running ? { ...kept, fresh: { ...kept.fresh, running: false } } : kept;
}

/** The newest asks, for the page's list of them. */
export function recentAsks(): AskSummary[] {
  return listVintedAsks(RECENT).map((r) => {
    const job = live.get(r.id);
    const step = (job?.step ?? r.step ?? "failed") as VintedAsk["step"];
    return { id: r.id, ask: r.ask, at: r.createdAt, step: !job && GOING.includes(step) ? "failed" : step, picks: r.picks ?? 0, pieces: r.pieces ?? 0 };
  });
}

/**
 * Start an ask, for the page's form, and give its id. The same words still at work, or waiting for the
 * reader's answers, are that ask rather than a second one. One new ask waits at most: a newer one takes
 * the place of one that has not started.
 */
export function startAsk(text: string): number | null {
  const ask = clean(text);
  if (!ask) return null;
  for (const job of live.values()) if (!job.ended && job.ask.toLowerCase() === ask.toLowerCase()) return job.id;
  for (const [id, job] of live) {
    if (!job.fresh0) continue;
    job.cancelled = true;
    live.delete(id);
    deleteVintedAsk(id);
  }
  pruneVintedAsks(new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  const job: Job = {
    id: 0,
    ask,
    step: "waiting",
    progress: "",
    questions: [],
    answers: null,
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
    fresh: { at: null, running: false, done: 0, total: 0, note: null },
    force: false,
    cancelled: false,
    planned: false,
    fresh0: true,
  };
  job.id = saveVintedAsk(null, ask, "{}");
  persist(job);
  enqueue(job, run);
  return job.id;
}

const again = (kept: VintedAsk, over: Partial<Job>): Job => ({
  ...kept,
  step: "waiting",
  progress: "",
  items: [],
  seen: 0,
  read: 0,
  checked: 0,
  took: 0,
  ended: 0,
  error: null,
  note: null,
  fresh: { at: null, running: false, done: 0, total: 0, note: null },
  force: false,
  cancelled: false,
  planned: false,
  fresh0: false,
  ...over,
});

/**
 * The reader's answers to an ask's questions (only the ones they answered; none is a skip), which sets it
 * going again: planned once more with the answers, or on the plan it already has when they skipped.
 */
export function answerAsk(id: number, answers: AskAnswer[]): boolean {
  if (live.has(id)) return false;
  const kept = load(id);
  if (kept?.step !== "asking") return false;
  const job = again(kept, { answers, planned: answers.length === 0 });
  persist(job);
  enqueue(job, run);
  return true;
}

/** Run a finished ask once more (the page's Ask again): planned again with the same answers and the sizes as they are now, Vinted asked afresh. */
export function rerunAsk(id: number): boolean {
  if (live.has(id)) return false;
  const kept = readAsk(id);
  if (!kept || (kept.step !== "done" && kept.step !== "failed")) return false;
  const job = again(kept, { answers: kept.answers ?? [], costUsd: 0, at: new Date().toISOString(), force: true });
  persist(job);
  enqueue(job, run);
  return true;
}

/** Open a finished ask's picks again to see which are still for sale (the page's check, and its own when it opens an old ask). */
export function refreshAsk(id: number): boolean {
  if (live.has(id)) return false;
  const kept = load(id);
  if (kept?.step !== "done") return false;
  const total = toCheck(kept).length;
  if (!total) return false;
  const job: Job = { ...kept, force: false, cancelled: false, planned: true, fresh0: false };
  job.fresh = { ...job.fresh, running: true, done: 0, total, note: null };
  enqueue(job, refresh);
  return true;
}
