import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HOME } from "./pay.ts";
import type { TaskConfig } from "./runner.ts";

// What a task reads and how its paper is made, for the Sources panel on its page. Built from the task's
// own config each time, so the panel cannot drift from what the before scripts fetch: the scripts named
// in `before` say which kinds of source there are, and their config keys say which ones. A script this
// file does not know adds nothing.

export type SourceLink = { label: string; href?: string };
export type SourceGroup = {
  title: string;
  /** One line on what is taken from it. */
  note?: string;
  links: SourceLink[];
  /** Named subgroups, such as X handles by group. */
  parts?: { title: string; links: SourceLink[] }[];
};
export type TaskSources = {
  /** The steps of a run, in order, one plain sentence each. */
  how: string[];
  groups: SourceGroup[];
  /** The groups in a few words, for the closed panel. */
  summary: string;
};

const TASKS_DIR = resolve(import.meta.dirname, "../tasks");

const x = (handle: string): SourceLink => ({ label: `@${handle}`, href: `https://x.com/${handle}` });
const origin = (url: string) => new URL(url).origin;
const words = (slug: string) => {
  const s = slug.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `claude-haiku-5-5` as "Haiku 5.5", `sonnet` as "Sonnet". */
export function modelName(model?: string): string {
  if (!model) return "Claude";
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(model);
  if (m) return `${words(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return words(model);
}

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

/** A five-field cron as a sentence when it is a plain daily or weekly time, else the cron itself. */
export function scheduleText(cron?: string, timezone?: string): string | undefined {
  if (!cron) return undefined;
  const zone = timezone ? ` ${timezone.split("/").pop()!.replace(/_/g, " ")} time` : "";
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  if (!/^\d+$/.test(min ?? "") || !/^\d+$/.test(hour ?? "") || dom !== "*" || mon !== "*") return `Runs on the schedule ${cron}${zone}`;
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}${zone}`;
  if (dow === "*") return `Runs every day at ${at}`;
  if (dow === "1-5") return `Runs on weekdays at ${at}`;
  if (/^[0-7](,[0-7])*$/.test(dow)) return `Runs on ${dow.split(",").map((d) => DAYS[Number(d) % 7]).join(" and ")} at ${at}`;
  return `Runs on the schedule ${cron}${zone}`;
}

async function xGroups(task: string, cfg: any): Promise<SourceGroup[]> {
  const groups: SourceGroup[] = [];
  if (cfg?.lists?.length || cfg?.handles) {
    const parts: SourceGroup["parts"] = [];
    const notes: string[] = [];
    for (const list of (cfg.lists ?? []) as { file?: string; url?: string; categories?: string[] }[]) {
      if (list.file) {
        // The committed list: its accounts by category, in the config's category order.
        const body = await readFile(join(TASKS_DIR, task, list.file), "utf8").then((t) => JSON.parse(t)).catch(() => null);
        if (!body) continue;
        const titles = new Map<string, string>((body.categories ?? []).map((c: { id: string; title?: string }) => [c.id, c.title ?? c.id]));
        const ids: string[] = list.categories ?? [...titles.keys()];
        for (const id of ids) {
          const handles = (body.accounts ?? []).filter((a: { category?: string }) => a.category === id).map((a: { handle: string }) => a.handle);
          if (handles.length) parts.push({ title: (titles.get(id) ?? id).replace(/^\P{L}+/u, ""), links: handles.map(x) });
        }
      } else if (list.url) {
        const m = /raw\.githubusercontent\.com\/([^/]+\/[^/]+)\//.exec(list.url);
        notes.push(m ? `plus ${m[1]} when it answers` : "plus a remote list");
      }
    }
    for (const [title, handles] of Object.entries((cfg.handles ?? {}) as Record<string, string[]>)) parts.push({ title, links: handles.map(x) });
    const count = new Set(parts.flatMap((p) => p.links.map((l) => l.label.toLowerCase()))).size;
    const hours = cfg.hours ?? 24;
    groups.push({
      title: `${count} X accounts`,
      note: `Their posts of the last ${hours} hours, through FxTwitter${notes.length ? `; ${notes.join(", ")}` : ""}.`,
      links: [],
      parts,
    });
  }
  if (cfg?.techtwitter !== false)
    groups.push({ title: "techtwitter.com", note: "What tech Twitter is discussing, ranked by discussion.", links: [{ label: "techtwitter.com", href: "https://www.techtwitter.com" }] });
  return groups;
}

function newsletterGroup(cfg: any): SourceGroup | undefined {
  const feeds = (cfg?.feeds ?? []) as { name: string; url?: string; sitemap?: string }[];
  if (!feeds.length) return undefined;
  return {
    title: plural(feeds.length, "newsletter"),
    note: `Every new issue, each delivered once, looking back up to ${cfg.days ?? 7} days.`,
    links: feeds.map((f) => {
      const url = f.sitemap ?? f.url;
      // A beehiiv RSS host is the feed itself, not the newsletter's site.
      return { label: f.name, href: url && !url.includes("rss.beehiiv.com") ? origin(url) : undefined };
    }),
  };
}

// A radar's sources (scripts/collect-posts.ts): the ideas radar's, the gym radar's and the UK-Turkey ones'.
function collectGroups(cfg: any): SourceGroup[] {
  const groups: SourceGroup[] = [];
  const subs = (cfg?.reddit?.subs ?? []) as string[];
  if (subs.length)
    groups.push({
      title: plural(subs.length, "subreddit"),
      note: "Every new post, through Arctic Shift's archive of Reddit.",
      links: subs.map((s) => ({ label: `r/${s}`, href: `https://www.reddit.com/r/${s}/` })),
    });
  const fl = cfg?.freelancer;
  if (fl?.queries?.length)
    groups.push({
      title: "Freelancer.com",
      note: `Open projects paid in ${(fl.currencies ?? ["USD", "GBP"]).join(" or ")}, searched for:`,
      links: fl.queries.map((q: string) => ({ label: q })),
    });
  for (const k of (cfg?.khoros ?? []) as { host: string; name?: string }[])
    groups.push({ title: k.name ?? k.host, note: `Its boards, the last ${cfg.forumDays ?? 14} days.`, links: [{ label: k.host, href: `https://${k.host}` }] });
  // A post search without words of its own takes reddit.words (collect-posts.ts).
  const words = (cfg?.reddit?.words ?? []) as string[];
  const searches = [
    ...((cfg?.reddit?.search ?? []) as { sub: string; query?: string | string[] }[]).map((s) => ({ sub: s.sub, own: s.query === undefined ? null : [s.query].flat(), what: "posts" })),
    ...((cfg?.reddit?.comments ?? []) as { sub: string; query: string }[]).map((s) => ({ sub: s.sub, own: [s.query], what: "comments" })),
  ];
  if (searches.length)
    groups.push({
      title: plural(new Set(searches.map((s) => s.sub)).size, "subreddit searched", "subreddits searched"),
      note: `The new posts and comments that match the words, through Arctic Shift.${searches.some((s) => !s.own) && words.length ? ` Posts with no words named here match any of ${words.join(", ")}.` : ""}`,
      links: searches.map((s) => ({
        label: s.own ? `r/${s.sub} ${s.what} "${s.own.join('", "')}"` : `r/${s.sub} ${s.what}`,
        href: `https://www.reddit.com/r/${s.sub}/search/?q=${encodeURIComponent((s.own ?? words).join(" OR "))}`,
      })),
    });
  const st = cfg?.stores;
  const apps = (st?.apps ?? []) as { name: string; apple?: number; play?: string }[];
  if (apps.length) {
    const cc = ((st.countries ?? ["gb", "us"]) as string[]).map((c) => c.toUpperCase()).join(" and ");
    const rated = `rated ${st.maxRating ?? 4} stars or less, the last ${st.days ?? 7} days.`;
    const apple = apps.filter((a) => a.apple);
    const play = apps.filter((a) => a.play);
    if (apple.length) groups.push({ title: `App Store, ${plural(apple.length, "app")}`, note: `Reviews in the ${cc} stores ${rated}`, links: apple.map((a) => ({ label: a.name, href: `https://apps.apple.com/gb/app/id${a.apple}` })) });
    // Play does not split its reviews by country (scripts/collect-posts.ts).
    if (play.length) groups.push({ title: `Google Play, ${plural(play.length, "app")}`, note: `Reviews in English from every country ${rated}`, links: play.map((a) => ({ label: a.name, href: `https://play.google.com/store/apps/details?id=${a.play}` })) });
  }
  const yt = cfg?.youtube;
  if (yt?.queries?.length)
    groups.push({
      title: "YouTube",
      note: `Comments under the ${yt.videos ?? 5} most viewed videos of the last ${yt.days ?? 60} days for each search${process.env.YOUTUBE_API_KEY ? "" : " (off until YOUTUBE_API_KEY is set)"}:`,
      links: (yt.queries as string[]).map((q) => ({ label: q, href: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` })),
    });
  return groups;
}

// The job tracker's sources (scripts/collect-jobs.ts, under jobs-collect's own "collect"), for the
// weekly paper, whose own before only counts what that task collected.
async function jobGroups(): Promise<SourceGroup[]> {
  const cfg = await readFile(join(TASKS_DIR, "jobs-collect", "task.json"), "utf8").then((t) => JSON.parse(t).collect).catch(() => null);
  if (!cfg) return [];
  const BOARD: Record<string, (slug: string) => string> = {
    greenhouse: (s) => `https://job-boards.greenhouse.io/${s}`,
    lever: (s) => `https://jobs.lever.co/${s}`,
    ashby: (s) => `https://jobs.ashbyhq.com/${s}`,
  };
  const boards = Object.entries((cfg.boards ?? {}) as Record<string, (string | { slug: string; name?: string })[]>).flatMap(([kind, list]) =>
    list.map((b) => (typeof b === "string" ? { slug: b, name: words(b) } : { slug: b.slug, name: b.name ?? words(b.slug) })).map((b) => ({ label: b.name, href: BOARD[kind]?.(b.slug) })),
  );
  const groups: SourceGroup[] = [];
  if (boards.length) groups.push({ title: plural(boards.length, "employer job board"), note: "Every open developer advert, in full, from their Greenhouse, Lever or Ashby board.", links: boards.sort((a, b) => a.label.localeCompare(b.label)) });
  const sites: SourceLink[] = [];
  if (cfg.hn) sites.push({ label: "HN Who is hiring?", href: "https://news.ycombinator.com/submitted?id=whoishiring" });
  if (cfg.himalayas) sites.push({ label: "Himalayas", href: "https://himalayas.app" });
  if (cfg.adzuna) sites.push({ label: "Adzuna", href: "https://www.adzuna.co.uk" });
  if (cfg.reed) sites.push({ label: "Reed", href: "https://www.reed.co.uk" });
  if (sites.length) groups.push({ title: "Job sites", note: "New developer adverts in the UK or remote from it, through their public APIs.", links: sites });
  groups.push({
    title: "Public data",
    note: "Who holds a sponsor licence, and what a one-bed rents for where the job is.",
    links: [
      { label: "Register of licensed sponsors", href: "https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers" },
      { label: "ONS private rents", href: "https://www.ons.gov.uk/economy/inflationandpriceindices/datasets/priceindexofprivaterentsukmonthlypricestatistics" },
    ],
  });
  return groups;
}

/** The Sources panel of `task`. */
export async function taskSources(task: string, config: TaskConfig): Promise<TaskSources> {
  const scripts = [...(config.before ?? "").matchAll(/scripts\/([\w-]+)\.ts/g)].map((m) => m[1]);
  const c = config as Record<string, any>;
  const groups: SourceGroup[] = [];
  const how: string[] = [];
  const jev = !!process.env.TYPESAFE_API_KEY;

  const schedule = scheduleText(config.schedule, config.timezone);
  if (schedule) how.push(`${schedule}.`);
  for (const script of scripts) {
    if (script === "fetch-x") groups.push(...(await xGroups(task, c.x)));
    if (script === "fetch-hn")
      groups.push({
        title: "Hacker News",
        note: `The front page, plus stories over ${c.hn?.minPoints ?? 80} points in the last ${c.hn?.hours ?? 24} hours.`,
        links: [{ label: "news.ycombinator.com", href: "https://news.ycombinator.com" }],
      });
    if (script === "fetch-newsletters") {
      const g = newsletterGroup(c.newsletters);
      if (g) groups.push(g);
    }
    if (script === "fetch-bundle")
      groups.push({
        title: "Bundle",
        note: `The popular list and the last ${c.bundle?.hours ?? 24} hours of the feed.`,
        links: [{ label: "bundle.app", href: "https://www.bundle.app" }],
      });
    if (script === "collect-posts") {
      groups.push(...collectGroups(c.collect));
      if (jev) {
        const drop = ((c.filter?.drop ?? []) as string[]).map((k) => k.replace(/-/g, " "));
        how.push(`Jev (TypeSafe) reads every new post first and sets aside ${drop.join(", ").replace(/, ([^,]*)$/, " and $1")} when it is at least ${Math.round((c.filter?.threshold ?? 0.6) * 100)}% sure.`);
      }
    }
    if (script === "job-market") {
      groups.push(...(await jobGroups()));
      how.push("Every morning the adverts are collected, and Haiku reads each new one for its role, skills, visa wording and how well it fits you.");
      how.push(`Code counts the week: roles, skills, sponsorship, remote work, and pay after tax and rent as it would be in ${HOME}.`);
    }
    // The filter and the for-you score only run with TypeSafe's key, so the panel only claims them then.
    if (script === "filter-jev" && jev) {
      const drop = ((c.filter?.drop ?? ["clickbait", "filler", "praise"]) as string[]).map((k) => k.replace(/-/g, " "));
      how.push(`Jev (TypeSafe) reads every item first and drops ${drop.join(", ").replace(/, ([^,]*)$/, " and $1")} when it is at least ${Math.round((c.filter?.threshold ?? 0.8) * 100)}% sure.`);
    }
  }
  if (scripts.includes("previous")) how.push(`It is shown its own papers of the last ${c.previous?.days ?? 3} days, to know what it has already said.`);
  if (config.mute) how.push("Your never-show list is left out.");
  const tools = config.allowedTools ?? [];
  if (config.output === "sort") {
    how.push(`${modelName(config.model)} puts each post under the problem it raises, opening a new problem when none fits, and notes whether it recurs, what it costs and the workaround.`);
    how.push("The counts are code: people, sources, paid jobs and weeks, and from them New, Rising, Steady or Fading.");
    return { how, groups, summary: groups.map((g) => g.title).join(" · ") };
  }
  how.push(`${modelName(config.model)} writes the paper${tools.includes("WebFetch") ? ", opening a few of the linked articles" : " from what was fetched, with no tools"}.`);
  if (config.reader && config.rate !== false && jev) how.push("Jev scores every story by how much it matters to you; each section puts those first, and what is not for you drops to the briefs.");

  const summary = groups.map((g) => g.title).join(" · ");
  return { how, groups, summary };
}
