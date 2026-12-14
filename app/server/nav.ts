import { listTasks, loadTask, type TaskConfig } from "#src/runner.ts";
import { schedulerStatus } from "#src/scheduler.ts";
import { PASSWORD, loggedIn } from "./admin.ts";

export type Nav = {
  tabs: { name: string; label: string; icon?: string }[];
  scheduler: "off" | "on" | "paused";
  admin: boolean;
  /** The visitor has the admin cookie: the reader, whose visit to any page counts as a read. */
  reader: boolean;
  /** The Newsletters page, the issues as published: there for a visitor with the admin cookie. */
  newsletters: boolean;
  /** The Ideas page, the radar's problems (tasks/ideas): likewise. */
  ideas: boolean;
  /** The Jobs page, the job market tracker's adverts (tasks/jobs-collect): likewise. */
  jobs: boolean;
  /** The Homes page, the rental search's listings (tasks/homes): likewise. */
  homes: boolean;
  /** The Vinted page, the reader's own shopping search: likewise. */
  vinted: boolean;
  /** The Amazon page, the reader's own search of amazon.co.uk through ScraperAPI: likewise. */
  amazon: boolean;
  /** The eBay page, the reader's own finder over eBay UK's Browse API: likewise. */
  ebay: boolean;
};

// What the sidebar shows on every page: a link per task in tab order (not a task with `tab: false`), the scheduler's state at the
// foot, and the dashboard's link when ADMIN_PASSWORD makes it exist. The configs come along for the
// paper page, which needs its own task's.
export async function nav(): Promise<Nav & { configs: Map<string, TaskConfig> }> {
  const all = await listTasks();
  const configs = new Map(await Promise.all(all.map(async (t) => [t, await loadTask(t).then((x) => x.config, () => ({}) as TaskConfig)] as const)));
  return {
    tabs: all
      .filter((t) => configs.get(t)!.tab !== false)
      .map((t) => {
        const c = configs.get(t)!;
        return { name: t, label: c.label ?? t, icon: c.icon };
      }),
    scheduler: schedulerStatus().scheduler,
    admin: !!PASSWORD,
    reader: loggedIn(),
    newsletters: loggedIn(),
    ideas: loggedIn() && all.includes("ideas"),
    jobs: loggedIn() && all.includes("jobs-collect"),
    homes: loggedIn() && all.includes("homes"),
    vinted: loggedIn(),
    amazon: loggedIn(),
    ebay: loggedIn(),
    configs,
  };
}
