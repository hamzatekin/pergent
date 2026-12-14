import { createFileRoute } from "@tanstack/react-router";
import { listRuns } from "#src/runner.ts";
import { canRead } from "../../server/admin.ts";

export const Route = createFileRoute("/api/tasks/$name/runs")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const access = await canRead(params.name);
        if (!access) return Response.json({ error: "not found" }, { status: 404 });
        return Response.json(listRuns(params.name), access === "private" ? { headers: { "cache-control": "private, no-store" } } : undefined);
      },
    },
  },
});
