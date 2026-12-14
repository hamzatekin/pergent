import { createFileRoute } from "@tanstack/react-router";
import { EbayBoard } from "../components/Ebay.tsx";
import { getEbayPage } from "../server/ebay.functions.ts";

export type EbaySearchParams = { ask?: string };

// /ebay finds the best buys on eBay UK for a request in the reader's own words (src/ebay-ask.ts): ?ask=
// shows it as it runs and once it is done. The form's POST to /admin/ebay starts it; opening the URL only
// reads it.
export const Route = createFileRoute("/ebay")({
  validateSearch: (search: Record<string, unknown>): EbaySearchParams => ({
    ask: typeof search.ask === "string" && search.ask.trim() ? search.ask.trim().slice(0, 500) : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getEbayPage({ data: deps }),
  head: () => ({ meta: [{ title: "eBay · pergent" }, { name: "robots", content: "noindex" }] }),
  component: () => <EbayBoard data={Route.useLoaderData()} />,
});
