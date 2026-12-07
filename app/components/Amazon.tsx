import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import type { AmazonItem } from "#src/amazon.ts";
import type { AmazonPage } from "../server/amazon.functions.ts";
import { Shell } from "./Shell.tsx";

const money = (n: number) => `£${n.toFixed(2)}`;
const count = (n: number) => n.toLocaleString("en-GB");
const amazonUrl = (q: string) => `https://www.amazon.co.uk/s?k=${encodeURIComponent(q)}`;
type Sort = "order" | "price" | "stars";

// The Amazon search: one query, then Amazon's own first page in its order, cheapest-first or best-rated
// with a click. The form is a normal GET, so it works before the page hydrates; with the script it
// navigates in place and keeps the results on screen while the next search runs.
export function AmazonBoard({ data }: { data: AmazonPage }) {
  const router = useRouter();
  const q = data.q;
  const r = data.result;
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<Sort>("order");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const term = String(fd.get("q") ?? "").trim();
    // The same search again means the cache: ask ScraperAPI once more rather than showing the same list.
    const same = term === q;
    setBusy(true);
    try {
      await router.navigate({ to: "/amazon", search: term ? { q: term, force: same ? true : undefined } : {} });
    } finally {
      setBusy(false);
    }
  }

  async function again() {
    setBusy(true);
    try {
      await router.navigate({ to: "/amazon", search: { q, force: true } });
    } finally {
      setBusy(false);
    }
  }

  const items = [...(r?.items ?? [])].sort(
    sort === "price"
      ? (a, b) => (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
      : sort === "stars"
        ? (a, b) => (b.stars ?? -1) - (a.stars ?? -1)
        : (a, b) => a.position - b.position,
  );
  const header = (
    <>
      <h1 className="crumb">
        <span className="crumb-task">Amazon</span>
      </h1>
      <span className="note">{r ? `${r.items.length} results` : "Search amazon.co.uk"}</span>
    </>
  );

  return (
    <Shell nav={data.nav} active="amazon" header={header}>
      <p className="note feed-note">
        Amazon's first page for a query, in its own order. Amazon's terms forbid robots and data mining, so the search
        is read through ScraperAPI (5 credits a call) rather than fetched from amazon.co.uk; a search is kept 15
        minutes, and nothing here logs in.
      </p>

      {!data.configured && !r && (
        <p className="note failed">
          No ScraperAPI key yet: set <code>SCRAPERAPI_KEY</code> (see .env.example; the free plan is 1,000 credits, about
          200 searches) and restart.
        </p>
      )}

      <div className="amazon-form">
        <form key={q} method="get" action="/amazon" onSubmit={submit}>
          <label className="vinted-field vinted-query">
            <span>What are you looking for?</span>
            <input className="vinted-input" name="q" defaultValue={q} placeholder="usb c hub with ethernet" />
          </label>
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? "Searching…" : "Search"}
          </button>
        </form>
        {busy && <p className="note amazon-busy">Fetching Amazon's first page through ScraperAPI. This takes a few seconds.</p>}
      </div>

      {r?.error && <p className="note failed">{r.error}</p>}

      {r && r.items.length > 0 && (
        <>
          <p className="note feed-note">
            {r.items.length} results in Amazon's order{r.cached ? " · from the 15-minute cache" : ` · ${r.took}s`}. Prices
            are what amazon.co.uk lists; delivery is worked out at checkout.
          </p>
          <nav className="feed-chips">
            <button type="button" className="chip" data-active={sort === "order"} onClick={() => setSort("order")}>
              Amazon's order
            </button>
            <button type="button" className="chip" data-active={sort === "price"} onClick={() => setSort("price")}>
              Cheapest
            </button>
            <button type="button" className="chip" data-active={sort === "stars"} onClick={() => setSort("stars")}>
              Best rated
            </button>
            <span className="chips-gap" />
            <button type="button" className="chip" disabled={busy} onClick={again}>
              Search again
            </button>
            <a className="chip" href={amazonUrl(q)} target="_blank" rel="noopener noreferrer">
              Open on Amazon
            </a>
          </nav>
          <ol className="amazon">
            {items.map((i) => (
              <AmazonLine key={i.asin} item={i} />
            ))}
          </ol>
        </>
      )}

      {r && r.items.length === 0 && !r.error && <p className="note">Nothing matched. Try a broader query.</p>}

      {!r && <p className="note">Nothing is fetched until you search.</p>}
    </Shell>
  );
}

// One result: its photo, the title, where Amazon put it and what buyers said, and the price with the
// was-price and the percentage off. The whole row opens the product on Amazon.
function AmazonLine({ item: i }: { item: AmazonItem }) {
  return (
    <li>
      <a href={i.url} target="_blank" rel="noopener noreferrer" className="amazon-row">
        <span className="amazon-photo">{i.image ? <img className="amazon-img" src={i.image} alt="" loading="lazy" /> : null}</span>
        <span className="amazon-main">
          <span className="amazon-title">{i.title}</span>
          <span className="amazon-meta">
            <span className="amazon-position" title="Where Amazon put it on its first page">
              #{i.position}
            </span>
            {i.stars !== null && <span className="amazon-stars">★ {i.stars.toFixed(1)}</span>}
            {i.reviews !== null && <span>{count(i.reviews)} ratings</span>}
            {i.bought && <span>{i.bought}</span>}
            {i.prime && <span>Prime</span>}
          </span>
          {(i.bestSeller || i.amazonChoice || i.limitedDeal) && (
            <span className="amazon-badges">
              {i.bestSeller && <span className="amazon-badge" data-kind="best">Best Seller</span>}
              {i.amazonChoice && <span className="amazon-badge" data-kind="choice">Amazon's Choice</span>}
              {i.limitedDeal && <span className="amazon-badge" data-kind="deal">Limited time deal</span>}
            </span>
          )}
        </span>
        <span className="amazon-side">
          {i.price !== null ? <span className="amazon-price">{money(i.price)}</span> : <span className="amazon-price amazon-no-price">See price</span>}
          {i.was !== null && <span className="amazon-was">{money(i.was)}</span>}
          {i.off !== null && <span className="amazon-off">-{i.off}%</span>}
        </span>
      </a>
    </li>
  );
}
