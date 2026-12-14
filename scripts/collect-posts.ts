// Collects posts for a radar: what small business owners post, and what they pay others to do by hand,
// for the ideas radar; what people say about gym and fitness apps for the gym radar; what UK firms and
// people say about buying from, selling to and travelling to Turkey for the two UK-Turkey radars. Every post not seen
// before goes to posts.json in the current directory with the kind Jev gives it, and the runner saves
// the file to the database's posts table, which keeps them all, under the task that collected it.
// Keyless sources, under $TASK_DIR/task.json's "collect":
//   reddit       `subs`, read through Arctic Shift (arctic-shift.photon-reddit.com), a free archive of
//                Reddit that needs no key: every post of each subreddit since `hours` ago, 100 to a
//                page, removed and deleted posts left out. Reddit's own RSS ends on 2026-11-13 and its
//                logged-out JSON answers 403. Arctic Shift lags Reddit by an hour or two, which the
//                window covers, and refuses requests that come too fast (see arctic()). `search`,
//                `[{ sub, query? }]`, keeps only the posts of a big subreddit that name the word, or its
//                plural, as a whole word (r/Fitness about an app); `query` can be a list of words, any
//                of which will do, and an entry without one takes `reddit.words` (Turkey, Turkish,
//                Istanbul… for the UK-Turkey radars): every post is fetched and matched here,
//                since Arctic Shift's full-text search over a big subreddit answers 422 "Timeout" more
//                often than not. `comments`, the same shape, is its comments that do, through Arctic
//                Shift's comment search (a subreddit's every comment would be thousands a day): in the
//                big subreddits the talk about apps is mostly in the comments of the daily threads.
//   stores       App Store and Google Play reviews of `apps` (`{ name, apple?, play? }`, the App Store id
//                and the Play package), the newest first, back to `days` ago, only those rated
//                `maxRating` or less (the praise is in the fives). The App Store's public reviews feed
//                (itunes.apple.com/rss/customerreviews/…?cc=<country>, 50 a page, 10 pages at most) in
//                each of `countries`; the google-play-scraper package, which reads what the Play website
//                shows, once per app, in English: Play's country does not split its reviews (GB and US
//                gave the same 150 for Hevy), so they come from every country. Neither needs a key. A
//                review is known by its store's id.
//   freelancer   Freelancer.com's open projects API: `queries`, kept to `currencies` (USD and GBP, for UK
//                and US clients), `perQuery` newest each; a job paying someone to do a chore by hand is
//                the plainest sign the chore is worth money
//   khoros       Khoros communities with the public LiQL API, `{ host, name, skipBoards }` (Square's
//                seller community): their newest 100 topics, grouped by board, from `forumDays` back
// Keyed, used only when the key is set:
//   youtube      YOUTUBE_API_KEY (YouTube Data API v3, 10,000 units a day free): for each of `queries`,
//                the `videos` most viewed videos published in the last `days` (a search costs 100 units),
//                and the newest `comments` top-level comments of each (1 unit a page), whatever their
//                age: the posts table skips those seen before. A comment is known by its id.
// `hours` (default 24) is the window for Reddit and Freelancer. A post already in the posts table (read
// from ../../pergent.db, opened read-only) is skipped before Jev sees it, so the windows can overlap
// from run to run. No new fetch starts after `budgetSeconds` (default 210), which leaves Jev a minute and a
// half of the before command's 5.
// Kind: one Jev Choice question per post over `filter.kinds` (src/jev.ts); a post whose kind is in
// `filter.drop` with probability at least `filter.threshold` is stored with kept false and no body.
// Without TYPESAFE_API_KEY every post is kept with no kind.
// Back-fill: while the posts table holds none of this radar's posts, the posts of every earlier run of
// the `backfill` task (pains) are read from its pains.md files, which hold what its Jev filter kept;
// they get no kind.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { classify } from "../src/jev.ts";
import gplay from "google-play-scraper";

type Post = {
  id: string;
  source: string;
  community: string;
  author: string;
  postedAt: string;
  title: string;
  body: string;
  url: string;
  budget?: string;
  kind?: string | null;
  kindP?: number | null;
  kept: boolean;
};

const config = JSON.parse(await readFile(join(process.env.TASK_DIR!, "task.json"), "utf8"));
const collect = config.collect ?? {};
const hours: number = collect.hours ?? 24;
const forumDays: number = collect.forumDays ?? 14;
const deadline = Date.now() + (collect.budgetSeconds ?? 210) * 1000;
const since = Date.now() - hours * 3_600_000;
const forumSince = Date.now() - forumDays * 86_400_000;
const BODY = 4000;
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log: string[] = [];
const say = (line: string) => {
  log.push(line);
  console.log(line);
};

// A Reddit post is known by its id, whatever the slug or host in its link; anything else by its URL.
const postId = (url: string) => {
  const m = url.match(/reddit\.com\/r\/[^/]+\/comments\/([a-z0-9]+)/i);
  return m ? `reddit:${m[1].toLowerCase()}` : url;
};

// What the database already holds, every radar's (a post is stored once, under the radar that collected
// it first). A fresh deployment has no file yet. `empty` is this radar's own: the radars share the table,
// so another radar's posts must not stop this one's back-fill.
const seen = new Set<string>();
let empty = true;
try {
  const db = new DatabaseSync(join("..", "..", "pergent.db"), { readOnly: true });
  for (const { id } of db.prepare("SELECT id FROM posts").all() as { id: string }[]) seen.add(id);
  empty = !db.prepare("SELECT 1 FROM posts WHERE task = ? LIMIT 1").get(basename(process.env.TASK_DIR!));
  db.close();
} catch (err) {
  say(`no posts read from the database: ${err instanceof Error ? err.message : err}`);
}

function decode(s: string) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&#x2F;/gi, "/")
    .replace(/&hellip;/g, "…")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (m, n) => {
      const cp = Number(n);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&amp;/g, "&");
}

function text(html: string) {
  return decode(
    html
      .replace(/<(br|\/p|p|\/li|\/h\d)[^>]*>/gi, "\n")
      .replace(/<li[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

// One retry on 429, after the wait the server asks for (or 10s), and only when there is time for it.
async function get(url: string) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 429 && attempt < 1) {
      await res.body?.cancel().catch(() => {});
      const retry = res.headers.get("retry-after");
      const reset = res.headers.get("x-ratelimit-reset");
      let wait = 10_000;
      if (retry) {
        const secs = Number(retry);
        const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(retry) - Date.now();
        if (Number.isFinite(ms) && ms > 0) wait = ms;
      } else if (reset) {
        const n = Number(reset);
        const ms = n > 1e9 ? n * 1000 - Date.now() : n * 1000;
        if (Number.isFinite(ms) && ms > 0) wait = ms;
      }
      if (Date.now() + wait + 20_000 < deadline) {
        await sleep(wait);
        continue;
      }
    }
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.text();
  }
}

type ArcticPost = {
  id: string;
  created_utc: number;
  title: string;
  author: string;
  permalink: string;
  selftext?: string;
  removed_by_category?: string | null;
  subreddit: string;
};

// Arctic Shift answers 422 "Timeout. Maybe slow down a bit" (and now and then 429) when asked too
// quickly, so its requests go one at a time, 2s apart, and a refused one is tried three more times,
// 5, 10 and 20s later. A subreddit that still fails is caught up by the next run, whose window
// overlaps this one.
async function arctic<T = ArcticPost>(params: URLSearchParams, what: "posts" | "comments" = "posts"): Promise<T[]> {
  for (let attempt = 0; ; attempt++) {
    await sleep(2000);
    const res = await fetch(`https://arctic-shift.photon-reddit.com/api/${what}/search?${params}`, {
      headers: { "user-agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    const wait = 5000 * 2 ** attempt;
    if ((res.status === 422 || res.status === 429) && attempt < 3 && Date.now() + wait + 30_000 < deadline) {
      await sleep(wait);
      continue;
    }
    const data = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
    if (!res.ok || data.error) throw new Error(`${res.status} ${data.error ?? res.statusText}`);
    return data.data ?? [];
  }
}

// Oldest first, a page at a time from the newest post of the page before; with `words`, only the posts
// that name one of them (or its plural) as a whole word. A word's edge is any letter, not only ASCII ones
// as \b's is, so "İstanbul" and "Türkiye" match too.
async function reddit(sub: string, words?: string[]): Promise<Post[]> {
  const posts: Post[] = [];
  const escaped = words?.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const names = escaped && new RegExp(`(?<![\\p{L}\\p{N}_])(?:${escaped})s?(?![\\p{L}\\p{N}_])`, "iu");
  let after = Math.floor(since / 1000);
  for (let page = 0; page < 10 && Date.now() < deadline; page++) {
    const items = await arctic(new URLSearchParams({ subreddit: sub, after: String(after), sort: "asc", limit: "100" }));
    for (const p of items) {
      const body = (p.selftext ?? "").trim();
      if (p.removed_by_category || p.author === "[deleted]" || body === "[removed]" || body === "[deleted]") continue;
      if (names && !names.test(`${p.title}\n${body}`)) continue;
      posts.push({
        id: `reddit:${p.id.toLowerCase()}`,
        source: "reddit",
        community: `r/${p.subreddit}`,
        author: p.author,
        postedAt: new Date(p.created_utc * 1000).toISOString(),
        title: decode(p.title),
        body: decode(body),
        url: `https://www.reddit.com${p.permalink}`,
      });
    }
    if (items.length < 100) break;
    after = items.at(-1)!.created_utc;
  }
  return posts;
}

type ArcticComment = { id: string; created_utc: number; author: string; body: string; permalink: string; link_id: string; subreddit: string };

// A subreddit's comments that match `query`, oldest first. A comment has no title; the sort reads it
// under the subreddit's name.
async function redditComments(sub: string, query: string): Promise<Post[]> {
  const posts: Post[] = [];
  let after = Math.floor(since / 1000);
  for (let page = 0; page < 10 && Date.now() < deadline; page++) {
    const items = await arctic<ArcticComment>(new URLSearchParams({ subreddit: sub, body: query, after: String(after), sort: "asc", limit: "100" }), "comments");
    for (const c of items) {
      const body = (c.body ?? "").trim();
      if (c.author === "[deleted]" || body === "[removed]" || body === "[deleted]" || body.length < 40) continue;
      posts.push({
        id: `reddit:${c.id.toLowerCase()}`,
        source: "reddit",
        community: `r/${c.subreddit} comments`,
        author: c.author,
        postedAt: new Date(c.created_utc * 1000).toISOString(),
        title: "",
        body: decode(body),
        url: `https://www.reddit.com${c.permalink}`,
      });
    }
    if (items.length < 100) break;
    after = items.at(-1)!.created_utc;
  }
  return posts;
}

type StoreApp = { name: string; apple?: number; play?: string };
const stores = collect.stores ?? {};
const storeSince = Date.now() - (stores.days ?? 7) * 86_400_000;
const maxRating: number = stores.maxRating ?? 4;
const stars = (n: number) => `${n}★`;

type AppleEntry = { id: { label: string }; author: { name: { label: string } }; updated: { label: string }; "im:rating": { label: string }; "im:version"?: { label: string }; title: { label: string }; content: { label: string } };

// The App Store's reviews feed, newest first, a page of 50 at a time until a page reaches back past
// `days`. The country is a query parameter (`cc`), not the path's /gb/, which robots.txt asks bots to
// leave alone. A feed whose first page has no review at all, whatever its date, is noted in `emptyFeeds`:
// a small app can have none in one country, but every feed empty is Apple refusing this address (it
// does for a laptop at home, 2026-11-12), which would otherwise look like a quiet week.
const emptyFeeds: string[] = [];
async function appStore(app: StoreApp, country: string): Promise<Post[]> {
  const posts: Post[] = [];
  for (let page = 1; page <= 10 && Date.now() < deadline; page++) {
    const data = JSON.parse(await get(`https://itunes.apple.com/rss/customerreviews/page=${page}/id=${app.apple}/sortby=mostrecent/json?cc=${country}`));
    const raw = data.feed?.entry ?? [];
    const entries: AppleEntry[] = (Array.isArray(raw) ? raw : [raw]).filter((e: AppleEntry) => e?.["im:rating"]);
    if (page === 1 && !entries.length) emptyFeeds.push(`${country} ${app.name}`);
    for (const e of entries) {
      const at = Date.parse(e.updated.label);
      const rating = Number(e["im:rating"].label);
      if (!Number.isFinite(at) || at < storeSince || rating > maxRating) continue;
      posts.push({
        id: `appstore:${e.id.label}`,
        source: "appstore",
        community: `App Store ${country.toUpperCase()}: ${app.name}`,
        author: e.author.name.label,
        postedAt: new Date(at).toISOString(),
        title: `${stars(rating)} ${decode(e.title.label)}`,
        body: decode(e.content.label).trim(),
        url: `https://apps.apple.com/${country}/app/id${app.apple}?see-all=reviews`,
      });
    }
    if (entries.length < 50 || Date.parse(entries.at(-1)!.updated.label) < storeSince) break;
    await sleep(500);
  }
  return posts;
}

// Google Play's newest reviews in English, 150 at a time until a page reaches back past `days`. Its
// reviews have no title; the sort reads them under the app's name. The package's requests (got) have no
// timeout of their own, and one that hung kept the collector from ever writing posts.json, so each gets
// 20s like every other fetch here.
async function googlePlay(app: StoreApp): Promise<Post[]> {
  const posts: Post[] = [];
  let token: string | undefined;
  for (let page = 0; page < 6 && Date.now() < deadline; page++) {
    const res = await gplay.reviews({ appId: app.play!, country: "gb", lang: "en", sort: gplay.sort.NEWEST, num: 150, paginate: true, nextPaginationToken: token, requestOptions: { timeout: { request: 20_000 } } });
    for (const r of res.data) {
      const at = Date.parse(r.date);
      if (!Number.isFinite(at) || at < storeSince || r.score > maxRating || !r.text?.trim()) continue;
      posts.push({
        id: `play:${r.id}`,
        source: "play",
        community: `Google Play: ${app.name}`,
        author: r.userName ?? "",
        postedAt: new Date(at).toISOString(),
        title: `${stars(r.score)} ${app.name}`,
        body: r.text.trim(),
        url: r.url ?? `https://play.google.com/store/apps/details?id=${app.play}&hl=en_GB&gl=GB`,
      });
    }
    token = res.nextPaginationToken ?? undefined;
    if (!token || !res.data.length || Date.parse(res.data.at(-1)!.date) < storeSince) break;
  }
  return posts;
}

// YouTube comments under the most viewed recent videos of each query. Only with a key.
const youtubeKey = process.env.YOUTUBE_API_KEY;
const yt = collect.youtube ?? {};
async function youtube(query: string): Promise<Post[]> {
  const api = (path: string, params: Record<string, string>) => get(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: youtubeKey! })}`).then(JSON.parse);
  const after = new Date(Date.now() - (yt.days ?? 60) * 86_400_000).toISOString();
  const search = await api("search", { part: "snippet", q: query, type: "video", order: "viewCount", publishedAfter: after, maxResults: String(yt.videos ?? 5), relevanceLanguage: "en" });
  const posts: Post[] = [];
  for (const v of search.items ?? []) {
    const videoId = v.id?.videoId;
    if (!videoId || Date.now() > deadline) continue;
    const threads = await api("commentThreads", { part: "snippet", videoId, order: "time", maxResults: String(yt.comments ?? 100), textFormat: "plainText" }).catch(() => ({ items: [] }));
    for (const t of threads.items ?? []) {
      const c = t.snippet?.topLevelComment?.snippet;
      if (!c?.textDisplay || c.textDisplay.length < 40) continue;
      posts.push({
        id: `youtube:${t.id}`,
        source: "youtube",
        community: `YouTube: ${decode(v.snippet.title)}`,
        author: c.authorDisplayName ?? "",
        postedAt: new Date(c.publishedAt).toISOString(),
        title: "",
        body: c.textDisplay.trim(),
        url: `https://www.youtube.com/watch?v=${videoId}&lc=${t.id}`,
      });
    }
  }
  return posts;
}

type Project = {
  id: number;
  seo_url: string;
  title: string;
  time_submitted: number;
  type: string;
  description?: string;
  preview_description?: string;
  budget: { minimum?: number; maximum?: number };
  currency: { code: string };
};

async function freelancer(query: string): Promise<Post[]> {
  const currencies: string[] = collect.freelancer?.currencies ?? ["USD", "GBP"];
  const params = new URLSearchParams({
    query,
    limit: "50",
    from_time: String(Math.floor(since / 1000)),
    full_description: "true",
    compact: "true",
  });
  const data = JSON.parse(await get(`https://www.freelancer.com/api/projects/0.1/projects/active/?${params}`));
  const projects: Project[] = data.result?.projects ?? [];
  return projects
    .filter((p) => currencies.includes(p.currency.code))
    .slice(0, collect.freelancer?.perQuery ?? 10)
    .map((p) => ({
      id: `https://www.freelancer.com/projects/${p.seo_url}`,
      source: "freelancer",
      community: `Freelancer "${query}"`,
      author: "",
      postedAt: new Date(p.time_submitted * 1000).toISOString(),
      title: p.title,
      body: (p.description ?? p.preview_description ?? "").trim(),
      url: `https://www.freelancer.com/projects/${p.seo_url}`,
      budget: `${p.budget.minimum ?? "?"} to ${p.budget.maximum ?? "?"} ${p.currency.code}${p.type === "hourly" ? " an hour" : ""}`,
    }));
}

type KhorosMessage = { id: string; subject: string; body: string; post_time: string; view_href: string; board: { id: string }; author?: { login?: string } };

async function khoros(host: string, name: string, skipBoards: string[] = []): Promise<Post[]> {
  const q = "SELECT id, subject, body, post_time, view_href, board.id, author.login FROM messages WHERE depth = 0 ORDER BY post_time DESC LIMIT 100";
  const data = JSON.parse(await get(`https://${host}/api/2.0/search?${new URLSearchParams({ q })}`));
  const messages: KhorosMessage[] = data.data?.items ?? [];
  return messages
    .filter((m) => !skipBoards.includes(m.board.id) && Date.parse(m.post_time) >= forumSince)
    .map((m) => ({
      id: m.view_href,
      source: "khoros",
      community: `${name}: ${m.board.id.replace(/-/g, " ")}`,
      author: m.author?.login ?? "",
      postedAt: new Date(m.post_time).toISOString(),
      title: decode(m.subject),
      body: text(m.body ?? ""),
      url: m.view_href,
    }));
}

// The posts an earlier pains run kept, from its pains.md: `## ` groups, then items of a "- date · author"
// line, the title, the body and the URL, each indented by two spaces.
async function backfill(task: string): Promise<Post[]> {
  const root = join("..", "..", task);
  const posts: Post[] = [];
  for (const run of (await readdir(root).catch(() => [] as string[])).sort()) {
    const md = await readFile(join(root, run, "pains.md"), "utf8").catch(() => "");
    let group = "";
    for (const block of md.split(/\n(?=## |- )/)) {
      if (block.startsWith("## ")) {
        group = block.slice(3).trim();
        continue;
      }
      if (!block.startsWith("- ") || !group) continue;
      const [head, ...rest] = block.trimEnd().split("\n");
      const lines = rest.map((l) => l.replace(/^ {2}/, ""));
      const url = lines.pop()?.trim() ?? "";
      if (!/^https?:\/\//.test(url)) continue;
      const [date, by = ""] = head.slice(2).split(" · ");
      const freelance = group.match(/^Freelancer\.com job posts for (".*")$/);
      const reddit = group.match(/^Reddit (r\/\S+)$/);
      posts.push({
        id: postId(url),
        source: reddit ? "reddit" : freelance ? "freelancer" : /^Square/.test(group) ? "khoros" : group.split(/[\s:]/)[0].toLowerCase(),
        community: reddit ? reddit[1] : freelance ? `Freelancer ${freelance[1]}` : group,
        author: freelance ? "" : by.trim(),
        postedAt: new Date(`${date.trim()}T12:00:00Z`).toISOString(),
        title: lines.shift()?.trim() ?? "",
        body: lines.join("\n").trim(),
        url,
        budget: freelance ? by.replace(/^budget /, "").trim() : undefined,
        kind: null,
        kindP: null,
        kept: true,
      });
    }
  }
  return posts;
}

const found: Post[] = [];
// Each result is printed as it comes, so before.log shows how far a run got even when it is stopped.
async function fetchFrom(label: string, run: () => Promise<Post[]>) {
  if (Date.now() > deadline) return say(`${label}: skipped, out of time`);
  try {
    const posts = await run();
    found.push(...posts);
    say(`${label}: ${posts.length}`);
  } catch (err) {
    say(`${label}: failed, ${err instanceof Error ? err.message : err}`);
  }
}

// Arctic Shift one subreddit at a time; the rest 6 at a time beside it.
const countries: string[] = stores.countries ?? ["gb", "us"];
const apps: StoreApp[] = stores.apps ?? [];
const jobs: [string, () => Promise<Post[]>][] = [
  ...(collect.freelancer?.queries ?? []).map((q: string) => [`freelancer "${q}"`, () => freelancer(q)]),
  ...(collect.khoros ?? []).map((k: { host: string; name: string; skipBoards?: string[] }) => [k.name, () => khoros(k.host, k.name, k.skipBoards)]),
  ...apps.flatMap((a): [string, () => Promise<Post[]>][] => [
    ...(a.apple ? countries.map((cc): [string, () => Promise<Post[]>] => [`App Store ${cc} ${a.name}`, () => appStore(a, cc)]) : []),
    ...(a.play ? [[`Google Play ${a.name}`, () => googlePlay(a)] as [string, () => Promise<Post[]>]] : []),
  ]),
  ...(youtubeKey ? ((yt.queries ?? []) as string[]).map((q): [string, () => Promise<Post[]>] => [`YouTube "${q}"`, () => youtube(q)]) : []),
];
if (!youtubeKey && yt.queries?.length) say("youtube: skipped, no YOUTUBE_API_KEY");
type Search = { sub: string; query?: string | string[] };
const wordsOf = (s: Search): string[] => (s.query === undefined ? (collect.reddit?.words ?? []) : [s.query].flat());
await Promise.all([
  (async () => {
    for (const sub of (collect.reddit?.subs ?? []) as string[]) await fetchFrom(`r/${sub}`, () => reddit(sub));
    for (const s of (collect.reddit?.search ?? []) as Search[]) await fetchFrom(`r/${s.sub} ${s.query === undefined ? "naming the words" : `"${wordsOf(s).join('", "')}"`}`, () => reddit(s.sub, wordsOf(s)));
    for (const s of (collect.reddit?.comments ?? []) as { sub: string; query: string }[]) await fetchFrom(`r/${s.sub} comments "${s.query}"`, () => redditComments(s.sub, s.query));
  })(),
  ...Array.from({ length: 6 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await fetchFrom(...job);
  }),
]);
const appleFeeds = apps.filter((a) => a.apple).length * countries.length;
if (appleFeeds && emptyFeeds.length === appleFeeds) say(`App Store: every one of the ${appleFeeds} feeds came back empty, so Apple is likely refusing this address`);
else if (emptyFeeds.length) say(`App Store feeds with no reviews at all: ${emptyFeeds.join(", ")}`);

// New posts only, each once (a job can come from two queries), with something to read.
const fresh: Post[] = [];
for (const p of found) {
  if (seen.has(p.id) || !(p.title || p.body)) continue;
  seen.add(p.id);
  p.body = p.body.length > BODY ? `${p.body.slice(0, BODY)}…` : p.body;
  fresh.push(p);
}

// What Jev reads: the item as the pains task's model used to see it, the body cut shorter.
const apiKey = process.env.TYPESAFE_API_KEY;
const filter = config.filter ?? {};
const drop = new Set<string>(filter.drop ?? []);
const threshold: number = filter.threshold ?? 0.6;
if (apiKey && fresh.length) {
  const texts = fresh.map((p) => {
    const by = p.budget ? ` · budget ${p.budget}` : p.author ? ` · ${p.author}` : "";
    const body = p.body.length > 1500 ? `${p.body.slice(0, 1500)}…` : p.body;
    return `- ${p.community} · ${p.postedAt.slice(0, 10)}${by}${p.title ? `\n  ${p.title}` : ""}${body ? `\n  ${body.replace(/\n/g, "\n  ")}` : ""}`;
  });
  const { answers, requests, failures } = await classify(texts, filter.kinds ?? {}, filter.about ?? "post", apiKey);
  fresh.forEach((p, i) => {
    const a = answers[i];
    p.kind = a?.choice ?? null;
    p.kindP = a ? Math.round((a.probabilities?.[a.choice] ?? 0) * 100) / 100 : null;
    p.kept = !(a && drop.has(a.choice) && (p.kindP ?? 0) >= threshold);
  });
  const kinds = Object.keys(filter.kinds ?? {}).map((k) => `${fresh.filter((p) => p.kind === k).length} ${k}`).join(", ");
  say(`jev-latest: ${fresh.length} posts in ${requests} requests: ${kinds}; ${fresh.filter((p) => !p.kept).length} dropped at p >= ${threshold}, ${failures.length} requests failed`);
  for (const f of failures) say(`failed: ${f}`);
} else {
  for (const p of fresh) p.kept = true;
  if (!apiKey) say("no TYPESAFE_API_KEY: every post kept, without a kind");
}

let backfilled: Post[] = [];
if (empty && collect.backfill) {
  backfilled = (await backfill(collect.backfill)).filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
  say(`back-fill from ${collect.backfill}: ${backfilled.length} posts`);
}

const all = [...fresh, ...backfilled];
await writeFile("posts.json", JSON.stringify(all));
await writeFile("collect.log", log.join("\n") + "\n");
const bySource = [...new Set(all.map((p) => p.source))].map((s) => `${all.filter((p) => p.source === s && p.kept).length} ${s}`).join(", ");
console.log(`posts.json: ${all.length} new posts (${found.length - fresh.length} seen before or repeated), ${all.filter((p) => p.kept).length} kept: ${bySource}`);
