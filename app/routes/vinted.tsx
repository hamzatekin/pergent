import { createFileRoute } from "@tanstack/react-router";
import { VintedBoard } from "../components/Vinted.tsx";
import { getVintedPage } from "../server/vinted.functions.ts";
import { isCondition, isDepth, isKind, isSize } from "../vinted-options.ts";

export type VintedSearchParams = {
  q?: string;
  size?: string;
  max?: number;
  cond?: string;
  kind?: string;
  depth?: "quick" | "normal" | "thorough";
  force?: true;
  id?: number;
};

// /vinted is a search of vinted.co.uk's men's catalogue, ranked for value: ?q= is what to look for,
// ?size=, ?max= (a price ceiling), ?cond=, ?kind= (knitwear by default) and ?depth=quick|normal|thorough
// narrow it, and ?force= asks Vinted again rather than reading the 15-minute cache. ?id= shows a request
// in the reader's own words, which the model turns into searches and judges (src/vinted-ask.ts), kept by
// its number for 30 days; the form's POST to /admin/vinted starts it, and opening the URL only reads it.
export const Route = createFileRoute("/vinted")({
  validateSearch: (search: Record<string, unknown>): VintedSearchParams => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q.trim().slice(0, 120) : undefined,
    size: isSize(search.size) ? String(search.size) : undefined,
    max: Number(search.max) > 0 ? Math.min(Math.round(Number(search.max)), 1000) : undefined,
    cond: isCondition(search.cond) ? String(search.cond) : undefined,
    kind: isKind(search.kind) ? String(search.kind) : undefined,
    depth: isDepth(search.depth) ? search.depth : undefined,
    force: search.force === true || search.force === "true" ? true : undefined,
    id: Number.isInteger(Number(search.id)) && Number(search.id) > 0 ? Number(search.id) : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getVintedPage({ data: deps }),
  head: () => ({ meta: [{ title: "Vinted · pergent" }, { name: "robots", content: "noindex" }] }),
  component: () => <VintedBoard data={Route.useLoaderData()} />,
});
