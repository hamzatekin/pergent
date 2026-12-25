import { notFound, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { searchVinted, type VintedSearch } from "#src/vinted.ts";
import { readAsk, readSizes, recentAsks, type Sizes, type VintedAsk } from "#src/vinted-ask.ts";
import type { Depth } from "../vinted-options.ts";
import { PASSWORD, loggedIn } from "./admin.ts";
import { nav, type Nav } from "./nav.ts";

// How deep a search goes: pages per sort order, and how many of the best candidates are opened in depth.
// Each is one request to Vinted, two sort orders always: Quick is two requests, Normal eight, Thorough
// fourteen.
const DEPTH: Record<Depth, { pages: number; deep: number }> = {
  quick: { pages: 1, deep: 0 },
  normal: { pages: 1, deep: 6 },
  thorough: { pages: 2, deep: 10 },
};

// How old an ask's last look at its picks' pages may be before the page has them opened again by itself.
const STALE_MS = 30 * 60_000;
// London time, written here so the browser hydrates with the same words.
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export type VintedPage = {
  nav: Nav;
  params: { q: string; size: string; max: number | null; cond: string; kind: string; depth: Depth; id: number | null };
  result: VintedSearch | null;
  /** The described search (?id=), as far as it has got: the page polls it until it ends. Null when there is
   * none by that number (the form's POST starts one, app/routes/admin/vinted.ts; they are kept 30 days). */
  asked: VintedAsk | null;
  /** When the ask was made and when its picks were last checked for being sold, as the page writes them. */
  askedAt: string | null;
  checkedAt: string | null;
  /** A finished ask whose picks have not been checked for a while: the page's script asks for the check. */
  stale: boolean;
  /** The reader's usual sizes, for the form that sets them. */
  sizes: Sizes;
  /** The asks kept, newest first, each with what became of it. */
  recent: { id: number; ask: string; when: string; what: string }[];
};

const WHAT: Partial<Record<VintedAsk["step"], string>> = { asking: "Waiting for your answers", failed: "Did not finish" };

// The search is the reader's own shopping, so it sits behind the admin cookie like Homes and Jobs.
function gate(next: string) {
  if (!PASSWORD) throw notFound();
  if (!loggedIn()) throw redirect({ to: "/admin/login", search: { next, failed: undefined } });
  setResponseHeader("cache-control", "private, no-store");
}

export const getVintedPage = createServerFn({ method: "GET" })
  .validator(
    (data: {
      q?: string;
      size?: string;
      max?: number;
      cond?: string;
      kind?: string;
      depth?: Depth;
      force?: boolean;
      id?: number;
    }) => data,
  )
  .handler(async ({ data }): Promise<VintedPage> => {
    gate("/vinted");
    // nav() carries the task configs for the paper pages; this page needs only the sidebar, and dropping
    // them keeps them out of its payload.
    const { configs, ...sidebar } = await nav();
    void configs;
    const depth: Depth = data.depth ?? "normal";
    const q = (data.q ?? "").trim().slice(0, 120);
    // Knitwear is what the tab was built for, and the form's default; a URL's ?kind=any is explicit.
    const kind = data.kind ?? "knitwear";
    // A described search runs in the background, started by the form's POST; this only reads it.
    const id = data.id ?? null;
    const asked = id ? readAsk(id) : null;
    const checked = asked?.fresh.at ?? null;
    // Nothing is fetched until there is a query: opening the tab costs Vinted nothing.
    const result = q && !id
      ? await searchVinted({
          q,
          size: data.size,
          max: data.max,
          cond: data.cond,
          kind,
          pages: DEPTH[depth].pages,
          deep: DEPTH[depth].deep,
          force: data.force,
        })
      : null;
    return {
      nav: sidebar,
      params: {
        q,
        size: data.size ?? "",
        max: data.max ?? null,
        cond: data.cond ?? "",
        kind,
        depth,
        id,
      },
      result,
      asked,
      askedAt: asked ? when.format(new Date(asked.at)) : null,
      checkedAt: checked ? when.format(new Date(checked)) : null,
      stale: Boolean(asked && asked.step === "done" && !asked.fresh.running && Date.now() - Date.parse(checked ?? asked.at) > STALE_MS),
      sizes: readSizes(),
      recent: recentAsks().map((r) => ({
        id: r.id,
        ask: r.ask,
        when: when.format(new Date(r.at)),
        what: WHAT[r.step] ?? (r.step !== "done" ? "Working" : r.pieces > 1 ? `Outfit of ${r.pieces} pieces` : `${r.picks} ${r.picks === 1 ? "pick" : "picks"}`),
      })),
    };
  });
