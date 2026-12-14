import { useRouter } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import type { VintedPage } from "../server/vinted.functions.ts";
import type { VintedItem } from "#src/vinted.ts";
import type { AskItem, VintedAsk } from "#src/vinted-ask.ts";
import { CONDITIONS, DEPTHS, KINDS, SIZES, type Depth } from "../vinted-options.ts";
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

// The Vinted search: what the reader wants in their own words (the model plans the searches and judges
// the listings), or a query and a few of Vinted's own filters; then the listings ranked for value. The
// described search is a form posting to /admin/vinted, which starts it and comes back here; the keyword
// search is a normal GET, which with the script navigates in place and keeps the results on screen while
// the next search runs. Both work before the page hydrates.
export function VintedBoard({ data }: { data: VintedPage }) {
  const router = useRouter();
  const p = data.params;
  const r = data.result;
  const asked = data.asked;
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<"value" | "price" | "fit">("value");
  const running = Boolean(asked && !asked.ended);

  // A described search runs in the background: ask how it is getting on every 2 seconds until it ends.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.invalidate(), 2_000);
    return () => clearInterval(timer);
  }, [running, router]);

  // The button stays "Starting…" until the POST's page arrives; one brought back from the back-forward
  // cache would keep it, so a shown page clears it.
  useEffect(() => {
    const shown = () => setBusy(false);
    addEventListener("pageshow", shown);
    return () => removeEventListener("pageshow", shown);
  }, []);

  function submitAsk(e: FormEvent<HTMLFormElement>) {
    const form = e.currentTarget;
    const ask = String(new FormData(form).get("ask") ?? "").replace(/\s+/g, " ").trim();
    if (!ask || running) {
      e.preventDefault();
      return;
    }
    // The same words again, once the last answer is in, mean ask again rather than show it again.
    const again = form.elements.namedItem("again");
    if (again instanceof HTMLInputElement) again.value = asked?.ended && ask.toLowerCase() === asked.ask.toLowerCase() ? "1" : "";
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
  const header = (
    <>
      <h1 className="crumb">
        <span className="crumb-task">Vinted</span>
      </h1>
      <span className="note">
        {asked ? (asked.ended ? `${asked.items.length} picks` : "Working…") : r ? `${r.items.length} listings` : "Search the men's catalogue"}
      </span>
    </>
  );

  return (
    <Shell nav={data.nav} active="vinted" header={header}>
      <p className="note feed-note">
        Vinted's men's catalogue, ranked for value: condition and material against price, with the top few opened
        in depth for holes, repairs, measurements and the seller's feedback. Requests go one at a time and stop
        when Vinted says no; a search is kept for 15 minutes.
      </p>

      <form key={p.ask} className="vinted-ask" method="post" action="/admin/vinted" onSubmit={submitAsk}>
        <input type="hidden" name="again" defaultValue="" />
        <label className="vinted-field">
          <span>Describe what you want</span>
          <textarea
            className="vinted-input vinted-textarea"
            name="ask"
            rows={3}
            maxLength={500}
            defaultValue={p.ask}
            placeholder="Something like a fleece, a second layer to keep me warm at work. Used is fine but it has to be nice to wear. Medium."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !running) e.currentTarget.form?.requestSubmit();
            }}
          />
        </label>
        <div className="vinted-ask-foot">
          <span className="note">The model turns it into a few searches, reads what they find and keeps what fits.</span>
          <button className="btn primary" type="submit" disabled={busy || running}>
            {running ? "Working…" : busy ? "Starting…" : "Find it"}
          </button>
        </div>
      </form>

      {asked && <AskView asked={asked} sort={sort} setSort={setSort} />}
      {p.ask && !asked && (
        <p className="note vinted-progress">Not asked here in the last 15 minutes, which is how long an answer is kept. Find it asks again.</p>
      )}

      <details className="vinted-form vinted-keywords" open={Boolean(p.q) && !p.ask}>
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
              {SIZES.map((s) => (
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

      {!r && !p.ask && <p className="note">Nothing is fetched until you search.</p>}
    </Shell>
  );
}

// A described search: what the model made of it (the searches, each a link to run it by hand, and the
// filters), how far it has got while it runs, then the picks ranked for value with the model's reason.
function AskView({ asked: a, sort, setSort }: { asked: VintedAsk; sort: string; setSort: (s: "value" | "price" | "fit") => void }) {
  const plan = a.plan;
  const items = [...a.items].sort(
    sort === "price" ? (x, y) => x.price - y.price : sort === "fit" ? (x, y) => y.fit - x.fit || y.score - x.score : (x, y) => y.score - x.score,
  );
  const step = STEPS.indexOf(a.step);
  return (
    <section className="vinted-plan-wrap">
      {plan && (
        <div className="vinted-plan">
          <p className="vinted-want">{plan.want}</p>
          <div className="vinted-plan-line">
            {plan.queries.map((q) => (
              <a
                key={q}
                className="chip"
                href={`/vinted?q=${encodeURIComponent(q)}&kind=any${plan.size ? `&size=${plan.size}` : ""}${plan.max ? `&max=${plan.max}` : ""}${plan.cond ? `&cond=${plan.cond}` : ""}`}
                title="Run this search by keywords"
              >
                {q}
              </a>
            ))}
            <span className="note">
              {[plan.size ? `size ${plan.size}` : "any size", plan.max ? `up to £${plan.max}` : "any price", plan.cond === "new" ? "new" : plan.cond === "near_new" ? "very good or new" : "any condition"].join(" · ")}
            </span>
          </div>
        </div>
      )}

      {!a.ended && (
        <p className="note vinted-progress" aria-live="polite">
          <span className="vinted-steps" aria-hidden="true">
            {STEPS.map((s, n) => (
              <span key={s} data-state={n < step ? "done" : n === step ? "now" : "next"} />
            ))}
          </span>
          {a.progress}… This page updates itself; about a minute in all.
        </p>
      )}

      {a.error && <p className="note failed">{a.error}</p>}
      {a.note && <p className="note failed">{a.note}</p>}

      {a.step === "done" && (
        <>
          <p className="note feed-note">
            {a.seen} listings from {plan?.queries.length ?? 0} searches; the model read {a.read === a.seen ? "them all" : `the first ${a.read}`},
            kept {a.items.length} that fit and {a.checked} were opened in depth · {a.took}s · ${a.costUsd.toFixed(3)}. Prices are the item;
            the second figure adds Vinted's buyer protection, and shipping comes at checkout.
          </p>
          <nav className="feed-chips">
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
            <AgainButton ask={a.ask} label="Ask again" />
          </nav>
          <ol className="vinted">
            {items.map((i) => (
              <VintedLine key={i.id} item={i} />
            ))}
          </ol>
        </>
      )}
      {a.step === "failed" && (
        <nav className="feed-chips">
          <AgainButton ask={a.ask} label="Try again" />
        </nav>
      )}
    </section>
  );
}

// Run a finished ask once more, asking Vinted afresh: a form posting to /admin/vinted like the box.
function AgainButton({ ask, label }: { ask: string; label: string }) {
  return (
    <form method="post" action="/admin/vinted">
      <input type="hidden" name="ask" value={ask} />
      <input type="hidden" name="again" value="1" />
      <button type="submit" className="chip">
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
