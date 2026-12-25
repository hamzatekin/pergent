import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { VintedPage } from "../server/vinted.functions.ts";
import type { VintedItem } from "#src/vinted.ts";
import type { AskItem, AskSlot, VintedAsk } from "#src/vinted-ask.ts";
import { CONDITIONS, DEPTHS, KINDS, SHOES, SIZES, WAISTS, type Depth } from "../vinted-options.ts";
import { Icon } from "./Icon.tsx";
import { Shell } from "./Shell.tsx";

const money = (n: number) => (Number.isInteger(n) ? `£${n}` : `£${n.toFixed(2)}`);
// A thorough search can pull in a few hundred listings; the page keeps the 100 best in its order.
const LIMIT = 100;
const paramsOf = (p: VintedPage["params"]) => ({
  q: p.q || undefined,
  size: p.size || undefined,
  max: p.max ?? undefined,
  cond: p.cond || undefined,
  kind: p.kind || undefined,
  depth: p.depth,
});

const FIT_LABEL: Record<number, string> = { 5: "Exactly it", 4: "Good fit", 3: "Would do" };
const STEPS: VintedAsk["step"][] = ["planning", "searching", "judging", "checking"];
type Sort = "value" | "price" | "fit";
// A size as the reader says it: W32 is a 32 waist, 9 a UK 9.
const sizeWords = (s: AskSlot) => (s.size ? `${s.size.startsWith("W") ? `waist ${s.size.slice(1)}` : /^\d/.test(s.size) ? `UK ${s.size}` : `size ${s.size}`}${s.sizeFrom === "usual" ? " (your usual)" : ""}` : "any size");
const filtersOf = (plan: NonNullable<VintedAsk["plan"]>) =>
  [plan.max ? `up to £${plan.max}${plan.outfit ? " a piece" : ""}` : "any price", plan.cond === "new" ? "new" : plan.cond === "near_new" ? "very good or new" : "any condition"].join(" · ");

// The top bar's few words on the ask.
function headline(a: VintedAsk): string {
  if (a.step === "asking") return "A few questions";
  if (a.step === "failed") return "Did not finish";
  if (a.step !== "done") return "Working…";
  const left = a.items.filter((i) => !i.gone).length;
  return a.plan?.outfit ? `Outfit of ${a.plan.slots.length} pieces` : `${left} ${left === 1 ? "pick" : "picks"}`;
}

// The Vinted search: what the reader wants in their own words (the model plans the searches, asks back
// when it helps, and judges the listings), or a query and a few of Vinted's own filters; then the listings
// ranked for value, or for a look the pieces stacked head to feet to swipe through. The described search
// is a form posting to /admin/vinted, which starts it and comes back here with its number; it is kept for
// 30 days and listed under Earlier asks. The keyword search is a normal GET, which with the script
// navigates in place and keeps the results on screen while the next search runs. All of it works before
// the page hydrates, the swiping too (the strips are plain scrolling lists of links).
export function VintedBoard({ data }: { data: VintedPage }) {
  const router = useRouter();
  const p = data.params;
  const r = data.result;
  const asked = data.asked;
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<Sort>("value");
  const working = Boolean(asked && !asked.ended && asked.step !== "asking");
  const checking = Boolean(asked?.fresh.running);

  // A described search and its availability check run in the background: ask how it is getting on every 2
  // seconds until it ends.
  useEffect(() => {
    if (!working && !checking) return;
    const timer = setInterval(() => router.invalidate(), 2_000);
    return () => clearInterval(timer);
  }, [working, checking, router]);

  // An ask opened a while after its picks were last looked at: have their pages opened again, once, so
  // what has sold since drops out. A POST like the button's, since opening the page must start nothing.
  const refreshed = useRef(0);
  const askId = asked?.id ?? 0;
  useEffect(() => {
    if (!data.stale || !askId || refreshed.current === askId) return;
    refreshed.current = askId;
    const body = new FormData();
    body.set("id", String(askId));
    body.set("refresh", "1");
    fetch("/admin/vinted", { method: "POST", body, headers: { accept: "application/json" } })
      .then(() => router.invalidate())
      .catch(() => {});
  }, [data.stale, askId, router]);

  // The button stays "Starting…" until the POST's page arrives; one brought back from the back-forward
  // cache would keep it, so a shown page clears it.
  useEffect(() => {
    const shown = () => setBusy(false);
    addEventListener("pageshow", shown);
    return () => removeEventListener("pageshow", shown);
  }, []);

  function submitAsk(e: FormEvent<HTMLFormElement>) {
    const ask = String(new FormData(e.currentTarget).get("ask") ?? "").replace(/\s+/g, " ").trim();
    if (!ask || working) {
      e.preventDefault();
      return;
    }
    setBusy(true);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const next = {
      q: String(fd.get("q") ?? "").trim() || undefined,
      size: String(fd.get("size") ?? "") || undefined,
      max: Number(fd.get("max")) > 0 ? Number(fd.get("max")) : undefined,
      cond: String(fd.get("cond") ?? "") || undefined,
      kind: String(fd.get("kind") ?? "") || undefined,
      depth: (String(fd.get("depth") ?? "") || "normal") as Depth,
    };
    // The same search again means the cache: ask Vinted once more rather than showing the same list.
    const same = JSON.stringify(next) === JSON.stringify(paramsOf(p));
    setBusy(true);
    try {
      await router.navigate({ to: "/vinted", search: same ? { ...next, force: true } : next });
    } finally {
      setBusy(false);
    }
  }

  const kwSort = sort === "price" ? "price" : "value";
  const items = [...(r?.items ?? [])].sort(kwSort === "price" ? (a, b) => a.price - b.price : (a, b) => b.score - a.score);
  const checked = r?.items.filter((i) => i.deep).length ?? 0;
  const sizes = data.sizes;
  const header = (
    <>
      <h1 className="crumb">
        <span className="crumb-task">Vinted</span>
      </h1>
      <span className="note">{asked ? headline(asked) : r ? `${r.items.length} listings` : "Search the men's catalogue"}</span>
    </>
  );

  return (
    <Shell nav={data.nav} active="vinted" header={header}>
      <form key={askId} className="vinted-ask" method="post" action="/admin/vinted" onSubmit={submitAsk}>
        <label className="vinted-field">
          <span>Describe what you want</span>
          <textarea
            className="vinted-input vinted-textarea"
            name="ask"
            rows={3}
            maxLength={500}
            defaultValue={asked?.ask ?? ""}
            placeholder="A fleece to keep me warm at work, used is fine. Or a whole look: Dean Winchester style."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !working) e.currentTarget.form?.requestSubmit();
            }}
          />
        </label>
        <div className="vinted-ask-foot">
          <span className="note">One thing or a whole outfit. It asks back when that helps, and you can skip the questions.</span>
          <button className="btn primary" type="submit" disabled={busy || working}>
            {working ? "Working…" : busy ? "Starting…" : "Find it"}
          </button>
        </div>
      </form>

      <details className="vinted-keywords vinted-sizes">
        <summary>
          My sizes: {[sizes.top ? `tops ${sizes.top}` : "", sizes.waist ? `waist ${sizes.waist.slice(1)}` : "", sizes.shoe ? `shoes UK ${sizes.shoe}` : ""].filter(Boolean).join(" · ") || "none set"}
        </summary>
        <form method="post" action="/admin/vinted">
          <input type="hidden" name="sizes" value="1" />
          {askId > 0 && <input type="hidden" name="id" value={askId} />}
          <SizeSelect label="Tops" name="top" value={sizes.top} options={SIZES} />
          <SizeSelect label="Waist" name="waist" value={sizes.waist} options={WAISTS} text={(w) => w.slice(1)} />
          <SizeSelect label="Shoes (UK)" name="shoe" value={sizes.shoe} options={SHOES} />
          <label className="vinted-field vinted-sizes-note">
            <span>Always</span>
            <input className="vinted-input" name="note" maxLength={200} defaultValue={sizes.note} placeholder="No skinny fits, nothing with a big logo" />
          </label>
          <button className="btn" type="submit">
            Save
          </button>
        </form>
        <p className="note vinted-busy">Every ask searches in these unless its words name another size ("in large", "any size").</p>
      </details>

      {asked && <AskView asked={asked} askedAt={data.askedAt} checkedAt={data.checkedAt} sort={sort} setSort={setSort} />}
      {p.id && !asked && <p className="note vinted-progress">That ask is not kept any more: asks stay for 30 days.</p>}

      {data.recent.length > 0 && (
        <details className="vinted-keywords vinted-recent" open={!asked && !p.q}>
          <summary>Earlier asks ({data.recent.length})</summary>
          <ul className="vinted-recent-list">
            {data.recent.map((e) => (
              <li key={e.id}>
                <Link to="/vinted" search={{ id: e.id }} data-active={e.id === askId}>
                  <span className="vinted-recent-ask">{e.ask}</span>
                  <span className="note">
                    {e.what} · {e.when}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="note vinted-busy">Kept for 30 days. Opening one checks which of its best picks are still for sale.</p>
        </details>
      )}

      <details className="vinted-form vinted-keywords" open={Boolean(p.q) && !p.id}>
        <summary>Search by keywords instead</summary>
        <form key={`${p.q}|${p.size}|${p.max}|${p.cond}|${p.kind}|${p.depth}`} method="get" action="/vinted" onSubmit={submit}>
          <label className="vinted-field vinted-query">
            <span>What are you looking for?</span>
            <input className="vinted-input" name="q" defaultValue={p.q} placeholder="charles tyrwhitt quarter zip jumper" />
          </label>
          <label className="vinted-field">
            <span>Size</span>
            <select className="vinted-input" name="size" defaultValue={p.size}>
              <option value="">Any</option>
              {/* A waist or a shoe size comes from one of an ask's searches; the form itself offers the letters. */}
              {[...SIZES, ...(p.size && !SIZES.some((s) => s === p.size) ? [p.size] : [])].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="vinted-field">
            <span>Max price</span>
            <input className="vinted-input vinted-price-input" name="max" type="number" min="1" max="1000" defaultValue={p.max ?? ""} placeholder="Any" />
          </label>
          <label className="vinted-field">
            <span>Type</span>
            <select className="vinted-input" name="kind" defaultValue={p.kind}>
              {KINDS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="vinted-field">
            <span>Condition</span>
            <select className="vinted-input" name="cond" defaultValue={p.cond}>
              {CONDITIONS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="vinted-field">
            <span>Check</span>
            <select className="vinted-input" name="depth" defaultValue={p.depth}>
              {DEPTHS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? "Searching…" : "Search"}
          </button>
        </form>
        {busy && !asked && <p className="note vinted-busy">Searching Vinted, one request at a time. This takes a few seconds.</p>}
      </details>

      {r?.error && <p className="note failed">{r.error}</p>}

      {r && (r.items.length > 0 || !r.error) && (
        <>
          <p className="note feed-note">
            {r.scanned} listings seen across {r.pages} {r.pages === 1 ? "page" : "pages"}, {checked} opened in depth
            {r.cached ? " · from the 15-minute cache" : ` · ${r.took}s`}. Prices are the item; the second figure adds
            Vinted's buyer protection, and shipping comes at checkout.
          </p>
          <nav className="feed-chips">
            <button type="button" className="chip" data-active={kwSort === "value"} onClick={() => setSort("value")}>
              Best value
            </button>
            <button type="button" className="chip" data-active={kwSort === "price"} onClick={() => setSort("price")}>
              Cheapest
            </button>
            <span className="chips-gap" />
            <button
              type="button"
              className="chip"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await router.navigate({ to: "/vinted", search: { ...paramsOf(p), force: true } });
                } finally {
                  setBusy(false);
                }
              }}
            >
              Search again
            </button>
            <a className="chip" href={r.url} target="_blank" rel="noopener noreferrer">
              Open on Vinted
            </a>
          </nav>
          {items.length > 0 ? (
            <>
              <ol className="vinted">
                {items.slice(0, LIMIT).map((i) => (
                  <VintedLine key={i.id} item={i} />
                ))}
              </ol>
              {items.length > LIMIT && (
                <p className="note vinted-more">
                  Showing the first {LIMIT} of {items.length}; narrow the search, or open it on Vinted for the rest.
                </p>
              )}
            </>
          ) : (
            <p className="note">Nothing matched. Try a broader query, another size or a higher price.</p>
          )}
        </>
      )}

      <p className="note vinted-foot">
        Vinted's men's catalogue, ranked for value: condition and material against price, with the best few opened for
        holes, repairs, measurements and the seller's feedback. Requests go one at a time and stop when Vinted says no.
        Nothing is fetched until you search.
      </p>
    </Shell>
  );
}

function SizeSelect({ label, name, value, options, text }: { label: string; name: string; value: string; options: readonly string[]; text?: (o: string) => string }) {
  return (
    <label className="vinted-field">
      <span>{label}</span>
      <select className="vinted-input" name={name} defaultValue={value}>
        <option value="">Not set</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {text ? text(o) : o}
          </option>
        ))}
      </select>
    </label>
  );
}

// A described search: the questions the model asked back, what it made of the words (the pieces, the
// searches, each a link to run it by hand, and the filters), how far it has got while it runs, then the
// picks: one garment as a list ranked for value with the model's reason, a look as an outfit to swipe.
function AskView({ asked: a, askedAt, checkedAt, sort, setSort }: { asked: VintedAsk; askedAt: string | null; checkedAt: string | null; sort: Sort; setSort: (s: Sort) => void }) {
  const plan = a.plan;
  const left = a.items.filter((i) => !i.gone);
  const gone = a.items.length - left.length;
  const items = [...left].sort(sort === "price" ? (x, y) => x.price - y.price : sort === "fit" ? (x, y) => y.fit - x.fit || y.score - x.score : (x, y) => y.score - x.score);
  const step = STEPS.indexOf(a.step);
  const working = !a.ended && a.step !== "asking";
  const counts = plan && (
    <p className="note feed-note">
      Asked {askedAt}. {a.seen} listings from {plan.slots.reduce((n, s) => n + s.queries.length, 0)} searches; the model read{" "}
      {a.read === a.seen ? "them all" : `${a.read} of them`}, kept {a.items.length} that fit and {a.checked} were opened in depth · {a.took}s · $
      {a.costUsd.toFixed(3)}. Prices are the item; Vinted adds buyer protection, and shipping comes at checkout.
    </p>
  );
  return (
    <section className="vinted-plan-wrap">
      {a.step === "asking" && <Questions asked={a} />}

      {plan && a.step !== "asking" && (
        <div className="vinted-plan">
          {!plan.outfit && <p className="vinted-want">{plan.want}</p>}
          {a.answers && a.answers.length > 0 && <p className="note vinted-said">You said: {a.answers.map((x) => x.answer).join(" · ")}</p>}
          {plan.outfit ? (
            // Folded once the outfit is in, so the pieces to swipe come first on a phone.
            <details className="vinted-pieces" open={a.step !== "done"}>
              <summary>
                The look: {plan.slots.map((s) => s.name.toLowerCase()).join(", ")} · {filtersOf(plan)}
              </summary>
              <p className="vinted-want">{plan.want}</p>
              {plan.slots.map((s, n) => (
                <SearchLine key={n} slot={s} plan={plan} label />
              ))}
            </details>
          ) : (
            <SearchLine slot={plan.slots[0]} plan={plan} />
          )}
        </div>
      )}

      {working && (
        <p className="note vinted-progress" aria-live="polite">
          <span className="vinted-steps" aria-hidden="true">
            {STEPS.map((s, n) => (
              <span key={s} data-state={n < step ? "done" : n === step ? "now" : "next"} />
            ))}
          </span>
          {a.progress}… This page updates itself; {plan?.outfit ? "a couple of minutes" : "about a minute"} in all.
        </p>
      )}

      {a.error && <p className="note failed">{a.error}</p>}
      {a.note && <p className="note failed">{a.note}</p>}

      {a.step === "done" && plan && (
        <>
          {!plan.outfit && counts}
          {a.fresh.running ? (
            <p className="note vinted-progress" aria-live="polite">
              Checking which are still for sale ({a.fresh.done} of {a.fresh.total})…
            </p>
          ) : (
            (checkedAt || gone > 0 || a.fresh.note) && (
              <p className="note feed-note">
                {checkedAt && `Checked for sold listings ${checkedAt}. `}
                {gone > 0 && `${gone} ${gone === 1 ? "has" : "have"} sold or been taken down and ${gone === 1 ? "is" : "are"} left out. `}
                {a.fresh.note}
              </p>
            )
          )}
          <nav className="feed-chips">
            {!plan.outfit && (
              <>
                <button type="button" className="chip" data-active={sort === "value"} onClick={() => setSort("value")}>
                  Best value
                </button>
                <button type="button" className="chip" data-active={sort === "fit"} onClick={() => setSort("fit")}>
                  Best fit
                </button>
                <button type="button" className="chip" data-active={sort === "price"} onClick={() => setSort("price")}>
                  Cheapest
                </button>
                <span className="chips-gap" />
              </>
            )}
            <AskButton id={a.id} name="refresh" label="Check what is still for sale" disabled={a.fresh.running || left.length === 0} />
            <AskButton id={a.id} name="again" label="Ask again" disabled={a.fresh.running} />
          </nav>
          {left.length === 0 ? (
            <p className="note">Every pick has sold or been taken down. Ask again searches afresh.</p>
          ) : plan.outfit ? (
            <>
              <Outfit key={a.id} asked={a} items={left} />
              {counts}
            </>
          ) : (
            <ol className="vinted">
              {items.map((i) => (
                <VintedLine key={i.id} item={i} />
              ))}
            </ol>
          )}
        </>
      )}
      {a.step === "failed" && (
        <nav className="feed-chips">
          <AskButton id={a.id} name="again" label="Try again" />
        </nav>
      )}
    </section>
  );
}

// One piece's searches as chips, each a link that runs it as a keyword search with the plan's filters.
function SearchLine({ slot: s, plan, label }: { slot: AskSlot; plan: NonNullable<VintedAsk["plan"]>; label?: boolean }) {
  return (
    <div className="vinted-plan-line">
      {label && <span className="vinted-piece-name">{s.name}</span>}
      {s.queries.map((q) => (
        <Link
          key={q}
          className="chip"
          to="/vinted"
          search={{ q, kind: "any", size: s.size ?? undefined, max: plan.max ?? undefined, cond: plan.cond ?? undefined }}
          title="Run this search by keywords"
        >
          {q}
        </Link>
      ))}
      <span className="note">{label ? sizeWords(s) : `${sizeWords(s)} · ${filtersOf(plan)}`}</span>
    </div>
  );
}

// What the model asked back before searching: each question's options as a row to pick one from, "Not
// sure" picked until the reader says otherwise, and a line for their own words, which wins. Search sends
// what they answered; Skip sends nothing and the search goes ahead on the plan as it stands.
function Questions({ asked: a }: { asked: VintedAsk }) {
  return (
    <form className="vinted-questions" method="post" action="/admin/vinted">
      <input type="hidden" name="id" value={a.id} />
      <input type="hidden" name="answer" value="1" />
      <p className="vinted-want">Before I search: answer what you can. Leave the rest on Not sure and I will pick.</p>
      {a.questions.map((q, n) => (
        <fieldset key={n} className="vinted-question">
          <legend>{q.question}</legend>
          <div className="vinted-options">
            {q.options.map((o) => (
              <label key={o} className="vinted-option">
                <input type="radio" name={`a${n}`} value={o} />
                <span>{o}</span>
              </label>
            ))}
            <label className="vinted-option">
              <input type="radio" name={`a${n}`} value="" defaultChecked />
              <span>Not sure</span>
            </label>
          </div>
          <input className="vinted-input" name={`t${n}`} maxLength={160} placeholder="Or in your own words" aria-label={`${q.question} In your own words`} />
        </fieldset>
      ))}
      {/* Search comes first in the markup so Enter in a field sends the answers; the row is shown reversed. */}
      <div className="vinted-questions-foot">
        <button className="btn primary" type="submit">
          Search
        </button>
        <button className="btn" type="submit" name="skip" value="1">
          Skip the questions
        </button>
      </div>
    </form>
  );
}

// A look, as it is worn: a strip for each piece, head to feet, the piece's picks side by side with the best
// first. The pick in the middle of each strip is the one worn, so swiping a strip changes one piece of the
// combination, and the card beside it adds the combination up. Each strip is a scrolling list that snaps a
// card to its middle, so it swipes on a phone and scrolls anywhere else with no script; the script only
// follows which card is in the middle, dims the others and works the arrows and Shuffle.
function Outfit({ asked: a, items }: { asked: VintedAsk; items: AskItem[] }) {
  const rows = (a.plan?.slots ?? []).map((slot, n) => ({ slot, n, picks: items.filter((i) => i.slot === n) })).filter((r) => r.picks.length > 0);
  const [worn, setWorn] = useState<Record<number, number>>({});
  const [live, setLive] = useState(false);
  const strips = useRef<Record<number, HTMLOListElement | null>>({});
  const frames = useRef<Record<number, number>>({});
  useEffect(() => setLive(true), []);

  const at = (r: (typeof rows)[number]) => Math.min(worn[r.n] ?? 0, r.picks.length - 1);
  const chosen = rows.map((r) => ({ slot: r.slot, item: r.picks[at(r)] }));
  const total = chosen.reduce((sum, c) => sum + c.item.price, 0);
  const incl = chosen.reduce((sum, c) => sum + c.item.incl, 0);

  // The card nearest the strip's middle is the one worn; read once a frame while the strip moves.
  function follow(n: number, el: HTMLOListElement) {
    cancelAnimationFrame(frames.current[n] ?? 0);
    frames.current[n] = requestAnimationFrame(() => {
      const middle = el.scrollLeft + el.clientWidth / 2;
      let best = 0;
      let near = Number.POSITIVE_INFINITY;
      for (const [k, card] of [...el.children].entries()) {
        const d = Math.abs((card as HTMLElement).offsetLeft + (card as HTMLElement).offsetWidth / 2 - middle);
        if (d < near) [best, near] = [k, d];
      }
      setWorn((w) => (w[n] === best ? w : { ...w, [n]: best }));
    });
  }

  function go(n: number, k: number) {
    const el = strips.current[n];
    const card = el?.children[k] as HTMLElement | undefined;
    if (!el || !card) return;
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: card.offsetLeft - (el.clientWidth - card.offsetWidth) / 2, behavior: smooth ? "smooth" : "auto" });
  }

  // Another pick for every piece that has one, never the one it shows now.
  function shuffle() {
    for (const r of rows) {
      if (r.picks.length < 2) continue;
      const k = Math.floor(Math.random() * (r.picks.length - 1));
      go(r.n, k >= at(r) ? k + 1 : k);
    }
  }

  return (
    <div className="outfit" data-live={live}>
      <div className="outfit-figure">
        {rows.map((r) => (
          <section key={r.n} className="outfit-row" data-place={r.slot.place} aria-label={r.slot.name}>
            <span className="outfit-label">{r.slot.name}</span>
            <span className="outfit-label outfit-count">
              {at(r) + 1} of {r.picks.length}
            </span>
            <button type="button" className="outfit-arrow" data-side="prev" aria-label={`Previous ${r.slot.name.toLowerCase()}`} disabled={at(r) === 0} onClick={() => go(r.n, at(r) - 1)}>
              <Icon name="left" />
            </button>
            <ol
              className="outfit-strip"
              ref={(el) => {
                strips.current[r.n] = el;
              }}
              onScroll={(e) => follow(r.n, e.currentTarget)}
            >
              {r.picks.map((i, k) => (
                <li key={i.id} className="outfit-card" data-on={k === at(r)}>
                  <a
                    href={i.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={i.title}
                    // A card at the side comes to the middle first; the one worn opens on Vinted.
                    onClick={(e) => {
                      if (k === at(r)) return;
                      e.preventDefault();
                      go(r.n, k);
                    }}
                  >
                    <span className="outfit-photo">{i.image ? <img src={i.image} alt={i.title} loading="lazy" /> : null}</span>
                    <span className="outfit-price">{money(i.price)}</span>
                  </a>
                </li>
              ))}
            </ol>
            <button type="button" className="outfit-arrow" data-side="next" aria-label={`Next ${r.slot.name.toLowerCase()}`} disabled={at(r) >= r.picks.length - 1} onClick={() => go(r.n, at(r) + 1)}>
              <Icon name="right" />
            </button>
          </section>
        ))}
      </div>

      <div className="outfit-side">
        <div className="outfit-sum">
          <div className="outfit-sum-head">
            <h2>This combination</h2>
            <span className="outfit-total">{money(total)}</span>
          </div>
          <ul>
            {chosen.map(({ slot, item: i }) => (
              <li key={slot.name}>
                <a className="outfit-piece" href={i.url} target="_blank" rel="noopener noreferrer">
                  <span className="outfit-piece-name">{slot.name}</span>
                  <span className="vinted-price">{money(i.price)}</span>
                  <span className="vinted-title">{i.title}</span>
                  <span className="vinted-meta">
                    <span>{i.condition}</span>
                    {i.size && <span>{i.size}</span>}
                    {i.brand && <span>{i.brand}</span>}
                  </span>
                  <span className="vinted-fit">
                    <span data-fit={i.fit}>{FIT_LABEL[i.fit]}</span>
                    {i.why && ` ${i.why}`}
                  </span>
                  {i.flags.length > 0 && <span className="vinted-flags">{i.flags.join(" · ")}</span>}
                </a>
              </li>
            ))}
          </ul>
          <div className="outfit-sum-foot">
            <span className="note">{money(incl)} with buyer protection, and shipping from each seller.</span>
            {live && rows.some((r) => r.picks.length > 1) && (
              <button type="button" className="btn" onClick={shuffle}>
                Shuffle
              </button>
            )}
          </div>
        </div>

        <details className="vinted-keywords outfit-all">
          <summary>Every pick as a list</summary>
          {rows.map((r) => (
            <div key={r.n}>
              <h3>
                {r.slot.name} <span className="note">{sizeWords(r.slot)}</span>
              </h3>
              <ol className="vinted">
                {r.picks.map((i) => (
                  <VintedLine key={i.id} item={i} />
                ))}
              </ol>
            </div>
          ))}
        </details>
      </div>
    </div>
  );
}

// One of an ask's buttons (check what is still for sale, ask again): a form posting to /admin/vinted like
// the box, so it works before the page hydrates.
function AskButton({ id, name, label, disabled }: { id: number; name: "again" | "refresh"; label: string; disabled?: boolean }) {
  return (
    <form method="post" action="/admin/vinted">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name={name} value="1" />
      <button type="submit" className="chip" disabled={disabled}>
        {label}
      </button>
    </form>
  );
}

// One listing: its photo, what it is, the reasons it scored as it did, and any flags, with the price and
// the value score on the right; from a described search also how well the model thinks it fits, and why.
// The whole row links to the listing on Vinted.
function VintedLine({ item: i }: { item: VintedItem | AskItem }) {
  return (
    <li>
      <a href={i.url} target="_blank" rel="noopener noreferrer" className="vinted-row">
        <span className="vinted-photo">{i.image ? <img className="vinted-img" src={i.image} alt="" loading="lazy" /> : null}</span>
        <span className="vinted-main">
          <span className="vinted-title">{i.title}</span>
          <span className="vinted-meta">
            <span>{i.condition}</span>
            {i.size && <span>{i.size}</span>}
            {i.brand && <span>{i.brand}</span>}
            {i.colour && <span>{i.colour}</span>}
          </span>
          {"fit" in i && (
            <span className="vinted-fit">
              <span data-fit={i.fit}>{FIT_LABEL[i.fit]}</span>
              {i.why && ` ${i.why}`}
            </span>
          )}
          {i.reasons.length > 0 && <span className="vinted-why">{i.reasons.join(" · ")}</span>}
          {i.flags.length > 0 && <span className="vinted-flags">{i.flags.join(" · ")}</span>}
        </span>
        <span className="vinted-side">
          <span className="vinted-price">{money(i.price)}</span>
          <span className="vinted-incl">{money(i.incl)} with buyer protection</span>
          <span className="vinted-score" title="Value against the best in this search">
            {i.score}/100
          </span>
          <span className="vinted-score-bar" data-score={Math.round(i.score / 10) * 10} aria-hidden="true">
            <span />
          </span>
        </span>
      </a>
    </li>
  );
}
