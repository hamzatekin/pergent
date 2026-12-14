import { useRouter } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import type { EbayAsk, EbayPick } from "#src/ebay-ask.ts";
import type { EbayPage } from "../server/ebay.functions.ts";
import { Shell } from "./Shell.tsx";

// The five Buy It Now the page leads with and the auctions under them; the rest are folded. src/ebay-ask.ts's
// TOP and AUCTIONS, not imported because that module spawns claude and has no place in the browser bundle.
const TOP = 5;
const AUCTIONS = 3;
const money = (n: number) => (Number.isInteger(n) ? `£${n}` : `£${n.toFixed(2)}`);
// eBay's delivery estimate to NG1 in London days, the same on the server and in the browser: "Arrives 16–18 Dec".
const dayOf = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" });
// With the price of that postage when it is not the cheapest, which is the one the total counts.
function arrival(a: { from: string; to: string; cost: number | null }, postage: number | null): string {
  const [from, to] = [dayOf.format(new Date(a.from)), dayOf.format(new Date(a.to))];
  const [fd, fm] = from.split(" ");
  const when = from === to ? to : fm === to.split(" ")[1] ? `${fd}–${to}` : `${from} – ${to}`;
  return `Arrives ${when}${a.cost !== null && postage !== null && a.cost > postage ? ` with ${money(a.cost)} postage` : ""}`;
}
const FIT_LABEL: Record<number, string> = { 5: "Exactly it", 4: "Good fit", 3: "Would do" };
const STEPS: EbayAsk["step"][] = ["planning", "searching", "judging", "opening", "checking"];

// eBay's own search for one of the plan's queries, UK sellers only, so the reader can see what the finder
// left out.
function ebaySearchUrl(q: string, max: number | null, cond: string | null): string {
  const params = new URLSearchParams({ _nkw: q, LH_PrefLoc: "1" });
  if (max) params.set("_udhi", String(max));
  // Used is the refurbished grades and used, as the finder's own search (USED_IDS in src/ebay.ts).
  if (cond) params.set("LH_ItemCondition", cond === "new" ? "1000|1500" : "2000|2010|2020|2030|2500|3000|4000|5000|6000");
  return `https://www.ebay.co.uk/sch/i.html?${params}`;
}

// The top bar's count: "5 best of 32, 3 auctions", or only the auctions when no Buy It Now fits.
function headline(a: EbayAsk): string {
  const auctions = a.auctions.length ? `${a.auctions.length} auction${a.auctions.length === 1 ? "" : "s"}` : "";
  if (!a.items.length) return auctions || "Nothing fits";
  return `${Math.min(TOP, a.items.length)} best of ${a.items.length}${auctions ? `, ${auctions}` : ""}`;
}

// The eBay finder: what the reader wants in their own words, a form posting to /admin/ebay, which starts
// the ask and comes back to /ebay?ask=; the page then polls it until the five best buys are in. Works
// before the page hydrates.
export function EbayBoard({ data }: { data: EbayPage }) {
  const router = useRouter();
  const asked = data.asked;
  const [busy, setBusy] = useState(false);
  const running = Boolean(asked && !asked.ended);

  // An ask runs in the background: ask how it is getting on every 2 seconds until it ends.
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

  const header = (
    <>
      <h1 className="crumb">
        <span className="crumb-task ebay-name">eBay</span>
      </h1>
      <span className="note">
        {asked ? (asked.ended ? headline(asked) : "Working…") : "Describe what you want"}
      </span>
    </>
  );

  return (
    <Shell nav={data.nav} active="ebay" header={header}>
      <p className="note feed-note">
        eBay UK from UK sellers, Buy It Now and auctions ending within a day, through eBay's own API. The model turns your
        words into a few searches, keeps what fits, and reads the pages and photos of the best ten; code ranks them on
        price with postage, condition, the seller's feedback, returns, the product's rating and how soon it arrives.
        Listings you can collect within 25 miles of Nottingham are searched too. An answer is kept for 15 minutes.
      </p>

      {data.configured ? (
        <form key={data.ask} className="vinted-ask" method="post" action="/admin/ebay" onSubmit={submitAsk}>
          <input type="hidden" name="again" defaultValue="" />
          <label className="vinted-field">
            <span>Describe what you want</span>
            <textarea
              className="vinted-input vinted-textarea"
              name="ask"
              rows={3}
              maxLength={500}
              defaultValue={data.ask}
              placeholder="A second-hand Kindle Paperwhite with the warm light, for reading in bed. Must come with the charger. Under £70."
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !running) e.currentTarget.form?.requestSubmit();
              }}
            />
          </label>
          <div className="vinted-ask-foot">
            <span className="note">One to two minutes: a few dozen requests to eBay and a look at the photos of the best.</span>
            <button className="btn primary" type="submit" disabled={busy || running}>
              {running ? "Working…" : busy ? "Starting…" : "Find it"}
            </button>
          </div>
        </form>
      ) : (
        <p className="note failed">
          Add EBAY_CLIENT_ID and EBAY_CLIENT_SECRET, a production keyset from developer.ebay.com, to the server's .env and
          restart it. The keyset is switched on once it opts out of marketplace account deletion notifications (this page
          stores no eBay data).
        </p>
      )}

      {asked && <AskView asked={asked} />}
      {data.ask && !asked && <p className="note vinted-progress">Not asked here in the last 15 minutes, which is how long an answer is kept. Find it asks again.</p>}
    </Shell>
  );
}

// An ask: what the model made of it (the searches, each a link to the same search on eBay, and the
// filters), how far it has got while it runs, then the five best and the rest folded under them.
function AskView({ asked: a }: { asked: EbayAsk }) {
  const plan = a.plan;
  const step = STEPS.indexOf(a.step);
  const top = a.items.slice(0, TOP);
  const auctions = a.auctions.slice(0, AUCTIONS);
  const rest = [...a.items.slice(TOP), ...a.auctions.slice(AUCTIONS)];
  return (
    <section className="vinted-plan-wrap">
      {plan && (
        <div className="vinted-plan">
          <p className="vinted-want">{plan.want}</p>
          <div className="vinted-plan-line">
            {plan.queries.map((q) => (
              <a key={q} className="chip" href={ebaySearchUrl(q, plan.max, plan.cond)} target="_blank" rel="noopener noreferrer" title="The same search on eBay">
                {q}
              </a>
            ))}
            <span className="note">{[plan.max ? `up to £${plan.max}` : "any price", plan.cond ?? "new or used", "UK sellers"].join(" · ")}</span>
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
            {a.seen} listings from {plan?.queries.length ?? 0} searches; the model read {a.read === a.seen ? "them all" : `the first ${a.read}`} and
            kept {a.picked}, then read the pages and {a.looked} photos of {a.opened} and dropped {a.dropped} · {a.took}s · ${a.costUsd.toFixed(3)}.
            Prices include postage to Nottingham where the seller gives it{a.asOf ? `, as eBay showed them at ${a.asOf}` : ""}.
          </p>
          {top.length > 0 ? (
            <ol className="vinted ebay-top">
              {top.map((i, n) => (
                <EbayLine key={i.id} item={i} rank={n + 1} />
              ))}
            </ol>
          ) : (
            <p className="note">No Buy It Now listing fits; the auctions below do.</p>
          )}
          {auctions.length > 0 && (
            <>
              <h2 className="ebay-heading">Auctions ending within a day</h2>
              <p className="note ebay-heading-note">
                The best fit first, then the lowest bid with postage. A bid is not the price it will sell for, so these are not
                ranked against the ones above.
              </p>
              <ol className="vinted">
                {auctions.map((i) => (
                  <EbayLine key={i.id} item={i} />
                ))}
              </ol>
            </>
          )}
          {rest.length > 0 && (
            <details className="vinted-keywords ebay-rest">
              <summary>
                {rest.length} more that fit
              </summary>
              <ol className="vinted">
                {rest.map((i) => (
                  <EbayLine key={i.id} item={i} />
                ))}
              </ol>
            </details>
          )}
          <nav className="feed-chips ebay-again">
            <AgainButton ask={a.ask} label="Ask again" />
          </nav>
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

// Run a finished ask once more, asking eBay afresh: a form posting to /admin/ebay like the box.
function AgainButton({ ask, label }: { ask: string; label: string }) {
  return (
    <form method="post" action="/admin/ebay">
      <input type="hidden" name="ask" value={ask} />
      <input type="hidden" name="again" value="1" />
      <button type="submit" className="chip">
        {label}
      </button>
    </form>
  );
}

function sellerLine(s: EbayPick["seller"]): string {
  const parts = [s.percent !== null ? `${s.percent}%` : null, s.score !== null ? `${s.score.toLocaleString("en-GB")} feedback` : null].filter(Boolean);
  return `${s.name}${parts.length ? ` (${parts.join(", ")})` : ""}${s.business ? ", business" : ""}`;
}

// One pick: its photo, what it is, the seller, how well the model thinks it fits and why, what its page
// said, the reasons it scored as it did and any flags, with the price, the postage and the value score on
// the right. The whole row links to the listing on eBay.
function EbayLine({ item: i, rank }: { item: EbayPick; rank?: number }) {
  return (
    <li>
      <a href={i.url} target="_blank" rel="noopener noreferrer" className="vinted-row">
        <span className="vinted-photo ebay-photo">
          {rank && <span className="ebay-rank">{rank}</span>}
          {i.image ? <img className="vinted-img ebay-img" src={i.image} alt="" loading="lazy" /> : null}
        </span>
        <span className="vinted-main">
          <span className="vinted-title">{i.title}</span>
          <span className="vinted-meta">
            <span>{i.condition}</span>
            <span>{i.auction ? "Auction" : i.bestOffer ? "Buy It Now or offer" : "Buy It Now"}</span>
            <span>{sellerLine(i.seller)}</span>
            {i.where && <span>{i.miles !== null ? `${i.where}, ${i.miles} mi` : i.where}</span>}
            {i.arrives && <span>{arrival(i.arrives, i.postage)}</span>}
            {i.sold ? <span>{i.sold.toLocaleString("en-GB")} sold</span> : null}
          </span>
          <span className="vinted-fit">
            <span data-fit={i.fit}>{FIT_LABEL[i.fit]}</span>
            {i.why && ` ${i.why}`}
          </span>
          {i.note && <span className="ebay-note">From the listing: {i.note}</span>}
          {i.photos && <span className="ebay-note">Photos: {i.photos}</span>}
          {i.reasons.length > 0 && <span className="vinted-why">{i.reasons.join(" · ")}</span>}
          {i.flags.length > 0 && <span className="vinted-flags">{i.flags.join(" · ")}</span>}
        </span>
        <span className="vinted-side">
          <span className="vinted-price">{money(i.price + (i.postage ?? 0))}</span>
          <span className="vinted-incl">
            {i.postage === null ? (i.collect ? "collection only" : "no postage given") : i.postage === 0 ? "free postage" : `${money(i.price)} + ${money(i.postage)} postage`}
          </span>
          {i.was && <span className="vinted-incl ebay-was">was {money(i.was)}</span>}
          {i.auction ? (
            <span className="vinted-incl">current bid, will rise</span>
          ) : (
            <>
              <span className="vinted-score" title="Value against the best Buy It Now of these picks">
                {i.score}/100
              </span>
              <span className="vinted-score-bar" data-score={Math.round(i.score / 10) * 10} aria-hidden="true">
                <span />
              </span>
            </>
          )}
        </span>
      </a>
    </li>
  );
}
