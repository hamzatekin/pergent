import { notFound, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { ebayOn } from "#src/ebay.ts";
import { type EbayAsk, readAsk } from "#src/ebay-ask.ts";
import { PASSWORD, loggedIn } from "./admin.ts";
import { nav, type Nav } from "./nav.ts";

export type EbayPage = {
  nav: Nav;
  ask: string;
  /** The described search (?ask=), as far as it has got: the page polls it until it ends. Null when it has
   * not been asked here in the last 15 minutes (the form's POST starts it, app/routes/admin/ebay.ts). */
  asked: EbayAsk | null;
  /** Whether EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are set: the page says what to add rather than a form that cannot work. */
  configured: boolean;
};

// The search is the reader's own shopping, so it sits behind the admin cookie like Vinted and Amazon.
function gate(next: string) {
  if (!PASSWORD) throw notFound();
  if (!loggedIn()) throw redirect({ to: "/admin/login", search: { next, failed: undefined } });
  setResponseHeader("cache-control", "private, no-store");
}

export const getEbayPage = createServerFn({ method: "GET" })
  .validator((data: { ask?: string }) => data)
  .handler(async ({ data }): Promise<EbayPage> => {
    gate("/ebay");
    // nav() carries the task configs for the paper pages; this page needs only the sidebar, and dropping
    // them keeps them out of its payload.
    const { configs, ...sidebar } = await nav();
    void configs;
    // An ask runs in the background, started by the form's POST; this only reads it.
    const ask = (data.ask ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    return { nav: sidebar, ask, asked: ask ? readAsk(ask) : null, configured: ebayOn() };
  });
