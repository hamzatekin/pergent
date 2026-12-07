import { createFileRoute } from "@tanstack/react-router";
import { AmazonBoard } from "../components/Amazon.tsx";
import { getAmazonPage } from "../server/amazon.functions.ts";

export type AmazonSearchParams = {
  q?: string;
  force?: true;
};

// /amazon is a search of amazon.co.uk, page one in Amazon's own order: ?q= is what to look for, and
// ?force= asks ScraperAPI again rather than reading the 15-minute cache.
export const Route = createFileRoute("/amazon")({
  validateSearch: (search: Record<string, unknown>): AmazonSearchParams => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q.trim().slice(0, 120) : undefined,
    force: search.force === true || search.force === "true" ? true : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getAmazonPage({ data: deps }),
  head: () => ({ meta: [{ title: "Amazon · pergent" }, { name: "robots", content: "noindex" }] }),
  component: () => <AmazonBoard data={Route.useLoaderData()} />,
});
