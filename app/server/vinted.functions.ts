import { notFound, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { searchVinted, type VintedSearch } from "#src/vinted.ts";
import { readAsk, type VintedAsk } from "#src/vinted-ask.ts";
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

export type VintedPage = {
  nav: Nav;
  params: { q: string; size: string; max: number | null; cond: string; kind: string; depth: Depth; ask: string };
  result: VintedSearch | null;
  /** The described search (?ask=), as far as it has got: the page polls it until it ends. Null when it has
   * not been asked here in the last 15 minutes (the form's POST starts it, app/routes/admin/vinted.ts). */
  asked: VintedAsk | null;
};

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
      ask?: string;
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
    const ask = (data.ask ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    const asked = ask ? readAsk(ask) : null;
    // Nothing is fetched until there is a query: opening the tab costs Vinted nothing.
    const result = q && !ask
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
        ask,
      },
      result,
      asked,
    };
  });
