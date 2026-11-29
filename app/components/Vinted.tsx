import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import type { VintedPage } from "../server/vinted.functions.ts";
import type { VintedItem } from "#src/vinted.ts";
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

// The Vinted search: a query and a few of Vinted's own filters, then the listings ranked for value. The
// form is a normal GET, so it works before the page hydrates; with the script it navigates in place and
// keeps the results on screen while the next search runs.
export function VintedBoard({ data }: { data: VintedPage }) {
  const router = useRouter();
  const p = data.params;
  const r = data.result;
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<"value" | "price">("value");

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

  const items = [...(r?.items ?? [])].sort(sort === "price" ? (a, b) => a.price - b.price : (a, b) => b.score - a.score);
  const checked = r?.items.filter((i) => i.deep).length ?? 0;
  const header = (
    <>
      <h1 className="crumb">
        <span className="crumb-task">Vinted</span>
      </h1>
      <span className="note">{r ? `${r.items.length} listings` : "Search the men's catalogue"}</span>
    </>
  );

  return (
    <Shell nav={data.nav} active="vinted" header={header}>
      <p className="note feed-note">
        Vinted's men's catalogue, ranked for value: condition and material against price, with the top few opened
        in depth for holes, repairs, measurements and the seller's feedback. Requests go one at a time and stop
        when Vinted says no; a search is kept for 15 minutes.
      </p>

      <div className="vinted-form">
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
        {busy && <p className="note vinted-busy">Searching Vinted, one request at a time. This takes a few seconds.</p>}
      </div>

      {r?.error && <p className="note failed">{r.error}</p>}

      {r && (r.items.length > 0 || !r.error) && (
        <>
          <p className="note feed-note">
            {r.scanned} listings seen across {r.pages} {r.pages === 1 ? "page" : "pages"}, {checked} opened in depth
            {r.cached ? " · from the 15-minute cache" : ` · ${r.took}s`}. Prices are the item; the second figure adds
            Vinted's buyer protection, and shipping comes at checkout.
          </p>
          <nav className="feed-chips">
            <button type="button" className="chip" data-active={sort === "value"} onClick={() => setSort("value")}>
              Best value
            </button>
            <button type="button" className="chip" data-active={sort === "price"} onClick={() => setSort("price")}>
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

      {!r && <p className="note">Nothing is fetched until you search.</p>}
    </Shell>
  );
}

// One listing: its photo, what it is, the reasons it scored as it did, and any flags, with the price and
// the value score on the right. The whole row links to the listing on Vinted.
function VintedLine({ item: i }: { item: VintedItem }) {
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
