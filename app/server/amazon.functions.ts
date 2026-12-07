import { notFound, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { amazonOn, searchAmazon, type AmazonSearch } from "#src/amazon.ts";
import { PASSWORD, loggedIn } from "./admin.ts";
import { nav, type Nav } from "./nav.ts";

export type AmazonPage = {
  nav: Nav;
  q: string;
  result: AmazonSearch | null;
  /** Whether SCRAPERAPI_KEY is set: the page says what to add rather than showing an empty search. */
  configured: boolean;
};

// The search is the reader's own shopping, so it sits behind the admin cookie like Vinted and Homes.
function gate(next: string) {
  if (!PASSWORD) throw notFound();
  if (!loggedIn()) throw redirect({ to: "/admin/login", search: { next, failed: undefined } });
  setResponseHeader("cache-control", "private, no-store");
}

export const getAmazonPage = createServerFn({ method: "GET" })
  .validator((data: { q?: string; force?: boolean }) => data)
  .handler(async ({ data }): Promise<AmazonPage> => {
    gate("/amazon");
    // nav() carries the task configs for the paper pages; this page needs only the sidebar, and dropping
    // them keeps them out of its payload.
    const { configs, ...sidebar } = await nav();
    void configs;
    const q = (data.q ?? "").trim().slice(0, 120);
    // Nothing is fetched until there is a query: opening the tab costs ScraperAPI nothing.
    const result = q ? await searchAmazon({ q, force: data.force }) : null;
    return { nav: sidebar, q, result, configured: amazonOn() };
  });
