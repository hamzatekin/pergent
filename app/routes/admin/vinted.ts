import { createFileRoute, defaultStringifySearch } from "@tanstack/react-router";
import { startAsk } from "#src/vinted-ask.ts";
import { guardPost, seeOther } from "../../server/admin.ts";

// The Vinted page's "Describe what you want" form and its Ask again button: start the ask (src/vinted-ask.ts)
// and send the reader to /vinted?ask=, which shows it as it runs. A POST behind the admin cookie and the
// Origin check, like every other dashboard change, so a link or an image cannot start one.
export const Route = createFileRoute("/admin/vinted")({
  server: {
    handlers: {
      // Only the form posts here; a GET is not a page.
      GET: () => new Response("not found", { status: 404 }),
      POST: async ({ request }) => {
        const refused = guardPost(request);
        if (refused) return refused;
        const form = await request.formData();
        const ask = String(form.get("ask") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
        if (!ask) return seeOther("/vinted");
        startAsk(ask, form.get("again") === "1");
        // The router's own encoding: it reads a value that looks like JSON (a quoted request, "true", 1.50)
        // as JSON, so a hand-built ?ask= could come back as other words than the ask was kept under.
        return seeOther(`/vinted${defaultStringifySearch({ ask })}`);
      },
    },
  },
});
