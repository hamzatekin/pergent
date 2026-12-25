# pergent

Personal agent runner. Each task is a prompt plus a small JSON config; running a task spawns headless `claude -p` on your Claude subscription and stores the result on disk, indexed in a SQLite file under `runs/`. The site, a TanStack Start app (React, server-rendered, Tailwind), is the morning paper that reads the outputs; prompts and configs are edited in git.

## Local

Requires Node 24 and a logged-in `claude`.

```sh
npm install
npm run dev            # http://localhost:4321 with hot reload
npm run build          # the site -> dist/
npm run serve          # the built site, as in production: http://localhost:4321
npm run typecheck      # tsc for src/, then for app/
npm run lint           # biome: the code, formatter off, so it never rewrites a file
npm run task -- list   # the tasks in tasks/
npm run task -- run tech
npm run task -- costs  # cost, turns and duration of recent runs
ADMIN_PASSWORD=pick-one npm run serve   # plus the dashboard at http://localhost:4321/admin
```

## Tasks

Each directory in `tasks/` is one task: `task.json` (model, tools, schedule, the `before` scripts that fetch its input) and usually `prompt.md`.

- Papers, each a tab: `news` (the Turkish daily, laid out as a printed newspaper), `tech` (AI and web dev from X, Hacker News and newsletters, also a newspaper), `webdev` (the weekly pick of the same newsletters); `jobs-weekly` writes the job market note on top of the Jobs page.
- The ideas radar, shown on `/ideas`: `ideas` collects and sorts small business owners' posts into problems, `ideas-judge` gives the biggest a verdict, `ideas-overview` sums up the board each night with what one person could build per category (`gym` and `gym-overview` are the same for gym apps, `uktr-b2b` and `uktr-b2c` with their overviews for trade between the UK and Turkey and for people going there as customers).
- The job market tracker, shown on `/jobs`: `jobs-collect` collects UK developer adverts, `jobs-read` has Haiku read each one for its role, skills, sponsorship and fit.

`/ideas`, `/jobs`, `/newsletters` (the newsletter issues as published) and `/vinted` (the reader's own search of Vinted's men's catalogue, by keywords or described in their own words, one thing ranked for value or a whole outfit to swipe through, kept for 30 days) and `/ebay` (the five best buys on eBay UK for a request in the reader's own words) are behind the dashboard's login. CLAUDE.md has the details of every task and script.

## Deploy (the Hetzner box)

The image bundles node, `claude`, the built site, the runner, the fetch scripts and the tasks. It runs on the Hetzner box under pier (`hamzatekin/pier`), which checks `main` every minute, builds each new commit, health checks it and starts it; Traefik there does HTTPS. The paper is public; the dashboard at `/admin` is behind `ADMIN_PASSWORD`.

Once, on your Mac:

```sh
claude setup-token     # prints a long-lived subscription token for headless claude
```

On the box ("Adding a project" in the box repo's `docs/plan.md` has every step):

1. The repo is cloned at `/srv/apps/pergent` and has a line in the box repo's `deploy/apps.conf`.
2. `/srv/apps/pergent/.env` (root, 0600) holds the variables: `CLAUDE_CODE_OAUTH_TOKEN` (the token) and `ADMIN_PASSWORD` (for the dashboard; leave it unset and `/admin` does not exist). `TZ` is optional (compose defaults it to Europe/London); it sets the clock the prompts see, not the schedule. `TYPESAFE_API_KEY` is optional: set it (from console.typesafe.ai/keys) and Jev scores every story of news, tech and webdev by how much it matters to the `reader` in the task's task.json, and each section puts what is for you first. `ALETHEIA_CAPTURE_KEY` is optional: an Aletheia capture key (Settings → Sync → Claude Code in Aletheia; it can only add items), and logged in, every story gets a "Save to notes" button that puts it in your Aletheia Inbox. `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` and `REED_API_KEY` are optional: free keys from developer.adzuna.com and reed.co.uk/developers, and the job market tracker reads UK adverts from Adzuna and Reed as well as companies' own job boards. `SCRAPERAPI_KEY` is optional: a ScraperAPI key (scraperapi.com; the free plan is 1,000 credits), and the `/amazon` page searches amazon.co.uk through it, 5 credits a search. `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` are optional: a production keyset from developer.ebay.com (the Browse API, free; the keyset is switched on once it opts out of marketplace account deletion notifications, since the page stores no eBay data), and the `/ebay` page finds the best buys on eBay UK.
3. The domains are Traefik labels in `compose.yaml`: `pergent.hamzatekin.dev`, and `www.pergent.hamzatekin.dev` redirects to it.
4. `sudo pier pergent --force` for the first deploy. Then open `https://<domain>/read` and add it to your phone's home screen; it opens straight into the reading view.

First real run, inside the container:

```sh
docker exec -it pergent-app-1 node --disable-warning=ExperimentalWarning src/cli.ts run tech
```

What lives where:

- Tasks ship inside the image. Edit `tasks/<name>/prompt.md` in the repo and push; the box redeploys within a couple of minutes. The paper is read-only; runs can be started from the dashboard.
- `runs` is a named volume, so run history and the newsletter delivery state survive redeploys. `claude-home` keeps claude's own state.
- Claude Code is installed at build time (its auto-updater is off), so `sudo pier pergent --force` on the box, which rebuilds the running version without the build cache, is how it gets updated.
- On the box the variables live in `.env` next to `compose.yaml` (git-ignored). After editing it, `sudo pier pergent restart` applies it in seconds, with no build. Locally none of them are needed: claude uses your own login and the server binds to localhost without auth.

Tasks run on the cron `schedule` in their `task.json`, read in the task's `timezone` (IANA name; without one, the server's `TZ`), but only while the paper is being read: the server notes every run the UI opens, and after 7 days without one it stops scheduling until you open the paper again. A fresh deployment is quiet until the first visit. A slot missed while the server was down, deploying or paused is caught up on the next tick, as long as it was in the last 24 hours. To run a task by hand, press Run now on `https://<domain>/admin`, which also lists every run's cost, turns and time and shows its logs. Or open the container (`docker exec -it pergent-app-1 sh` over SSH) and run `node --disable-warning=ExperimentalWarning src/cli.ts run <task>`. Locally the scheduler is off; run tasks with the command above.
