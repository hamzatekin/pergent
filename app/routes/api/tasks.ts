import { createFileRoute } from "@tanstack/react-router";
import { readableTasks } from "../../server/admin.ts";

// The JSON API, read-only, kept for curl and debugging: prompts and configs live in git and deploy by
// push; runs are started by the scheduler, the dashboard or the CLI.
export const Route = createFileRoute("/api/tasks")({
  server: {
    handlers: {
      GET: async () => {
        const { tasks, private: isPrivate } = await readableTasks();
        return Response.json(tasks, isPrivate ? { headers: { "cache-control": "private, no-store" } } : undefined);
      },
    },
  },
});
