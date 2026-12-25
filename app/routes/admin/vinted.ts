import { createFileRoute } from "@tanstack/react-router";
import { answerAsk, readAsk, refreshAsk, rerunAsk, saveSizes, startAsk } from "#src/vinted-ask.ts";
import { guardPost, seeOther } from "../../server/admin.ts";

// The Vinted page's forms (src/vinted-ask.ts does the work): the "Describe what you want" box starts an ask
// (`ask`), the questions the model asked back are answered or skipped (`answer`, with the ask's `id`), Ask
// again runs a finished one once more (`again`), the availability check opens its picks' pages again
// (`refresh`; the page's script also posts it for an ask it opens after a while, asking for JSON), and My
// sizes saves the reader's usual sizes (`sizes`). Each comes back to /vinted?id=, which shows the ask as it
// runs. A POST behind the admin cookie and the Origin check, like every other dashboard change, so a link
// or an image cannot start one.
export const Route = createFileRoute("/admin/vinted")({
  server: {
    handlers: {
      // Only the forms post here; a GET is not a page.
      GET: () => new Response("not found", { status: 404 }),
      POST: async ({ request }) => {
        const refused = guardPost(request);
        if (refused) return refused;
        const form = await request.formData();
        const text = (name: string) => String(form.get(name) ?? "").replace(/\s+/g, " ").trim();
        const id = Number(form.get("id"));
        const back = Number.isInteger(id) && id > 0 ? `/vinted?id=${id}` : "/vinted";

        if (form.get("sizes") === "1") {
          saveSizes({ top: text("top"), waist: text("waist"), shoe: text("shoe"), note: text("note") });
          return seeOther(back);
        }
        if (form.get("refresh") === "1") {
          const started = refreshAsk(id);
          if ((request.headers.get("accept") ?? "").includes("application/json")) return Response.json({ ok: started });
          return seeOther(back);
        }
        if (form.get("again") === "1") {
          rerunAsk(id);
          return seeOther(back);
        }
        if (form.get("answer") === "1") {
          // A question's answer is what the reader typed, else the option they picked; "Not sure" is none.
          const questions = readAsk(id)?.questions ?? [];
          const answers = form.get("skip") === "1" ? [] : questions.map((q, n) => ({ question: q.question, answer: (text(`t${n}`) || text(`a${n}`)).slice(0, 160) })).filter((a) => a.answer);
          answerAsk(id, answers);
          return seeOther(back);
        }
        const started = startAsk(text("ask").slice(0, 500));
        return seeOther(started ? `/vinted?id=${started}` : "/vinted");
      },
    },
  },
});
