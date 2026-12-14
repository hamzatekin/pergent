import { createFileRoute, defaultStringifySearch } from "@tanstack/react-router";
import { ebayOn } from "#src/ebay.ts";
import { startAsk } from "#src/ebay-ask.ts";
import { guardPost, seeOther } from "../../server/admin.ts";

// The eBay page's "Describe what you want" form and its Ask again button: start the ask (src/ebay-ask.ts)
// and send the reader to /ebay?ask=, which shows it as it runs. A POST behind the admin cookie and the
// Origin check, like every other dashboard change, so a link or an image cannot start one.
export const Route = createFileRoute("/admin/ebay")({
  server: {
    handlers: {
      // Only the form posts here; a GET is not a page.
      GET: () => new Response("not found", { status: 404 }),
      POST: async ({ request }) => {
        const refused = guardPost(request);
        if (refused) return refused;
        const form = await request.formData();
        const ask = String(form.get("ask") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
        // Without a keyset every search would fail after the model had planned it: the page says what to add.
        if (!ask || !ebayOn()) return seeOther("/ebay");
        startAsk(ask, form.get("again") === "1");
        // The router's own encoding: it reads a value that looks like JSON (a quoted request, "true", 1.50)
        // as JSON, so a hand-built ?ask= could come back as other words than the ask was kept under.
        return seeOther(`/ebay${defaultStringifySearch({ ask })}`);
      },
    },
  },
});
