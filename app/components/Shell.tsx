import { Link } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import type { Nav } from "../server/nav.ts";
import { Icon } from "./Icon.tsx";
import { Topbar } from "./Topbar.tsx";

const SCHEDULER: Record<Nav["scheduler"], string> = { on: "Scheduler on", paused: "Scheduler paused", off: "Scheduler off" };

// Every page's frame: a sidebar from md up (the briefings, the dashboard, the scheduler's state), and
// on a phone the same links as a row in the top bar instead. `header` is the bar's own row: the page's
// title on the left, its actions on the right. `active` is a task name, "ideas", "jobs", "homes", "vinted", "amazon", "ebay", "newsletters" or "admin".
export function Shell({ nav, active, header, children }: { nav: Nav; active: string; header: ReactNode; children: ReactNode }) {
  // A logged-in visit to any page counts as a read for the scheduler's dead man's switch
  // (src/scheduler.ts), so a reader who follows homes through Telegram and /homes keeps it going: once
  // per page opened, from the script, never on the reloads a page makes while a run is going.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is in the list on purpose: each page opened counts as a read, even a reload of the same task.
  useEffect(() => {
    if (nav.reader) fetch("/api/read", { method: "POST" }).catch(() => {});
  }, [nav.reader, active]);
  return (
    <div className="shell">
      <aside className="sidebar">
        <a href="/read" className="brand">
          <img src="/icon.svg" alt="" />
          pergent
        </a>
        <p className="nav-label">Briefings</p>
        <nav className="nav">
          {nav.tabs.map((t) => (
            <Link key={t.name} to="/read/{-$task}/{-$runId}" params={{ task: t.name, runId: undefined }} className="nav-item" data-active={t.name === active}>
              <Icon name={t.icon} />
              {t.label}
            </Link>
          ))}
          {nav.ideas && (
            <Link to="/ideas" className="nav-item" data-active={active === "ideas"}>
              <Icon name="bulb" />
              Ideas
            </Link>
          )}
          {nav.jobs && (
            <Link to="/jobs" className="nav-item" data-active={active === "jobs"}>
              <Icon name="briefcase" />
              Jobs
            </Link>
          )}
          {nav.homes && (
            <Link to="/homes" className="nav-item" data-active={active === "homes"}>
              <Icon name="home" />
              Homes
            </Link>
          )}
          {nav.vinted && (
            <Link to="/vinted" className="nav-item" data-active={active === "vinted"}>
              <Icon name="tag" />
              Vinted
            </Link>
          )}
          {nav.amazon && (
            <Link to="/amazon" className="nav-item" data-active={active === "amazon"}>
              <Icon name="search" />
              Amazon
            </Link>
          )}
          {nav.ebay && (
            <Link to="/ebay" className="nav-item ebay-name" data-active={active === "ebay"}>
              <Icon name="cart" />
              eBay
            </Link>
          )}
          {nav.newsletters && (
            <Link to="/newsletters/{-$feed}" params={{ feed: undefined }} className="nav-item" data-active={active === "newsletters"}>
              <Icon name="mail" />
              Newsletters
            </Link>
          )}
        </nav>
        {nav.admin && (
          <>
            <p className="nav-label">Admin</p>
            <nav className="nav">
              <Link to="/admin" className="nav-item" data-active={active === "admin"}>
                <Icon name="activity" />
                Runs
              </Link>
            </nav>
          </>
        )}
        <p className="sidebar-foot" data-state={nav.scheduler}>
          <span className="dot" />
          {SCHEDULER[nav.scheduler]}
        </p>
      </aside>
      <div className="main">
        <Topbar hides>
          <nav className="mtabs">
            {nav.tabs.map((t) => (
              <Link key={t.name} to="/read/{-$task}/{-$runId}" params={{ task: t.name, runId: undefined }} className="mtab" data-active={t.name === active}>
                {t.label}
              </Link>
            ))}
            {nav.ideas && (
              <Link to="/ideas" className="mtab" data-active={active === "ideas"}>
                Ideas
              </Link>
            )}
            {nav.jobs && (
              <Link to="/jobs" className="mtab" data-active={active === "jobs"}>
                Jobs
              </Link>
            )}
            {nav.homes && (
              <Link to="/homes" className="mtab" data-active={active === "homes"}>
                Homes
              </Link>
            )}
            {nav.vinted && (
              <Link to="/vinted" className="mtab" data-active={active === "vinted"}>
                Vinted
              </Link>
            )}
            {nav.amazon && (
              <Link to="/amazon" className="mtab" data-active={active === "amazon"}>
                Amazon
              </Link>
            )}
            {nav.ebay && (
              <Link to="/ebay" className="mtab ebay-name" data-active={active === "ebay"}>
                eBay
              </Link>
            )}
            {nav.newsletters && (
              <Link to="/newsletters/{-$feed}" params={{ feed: undefined }} className="mtab" data-active={active === "newsletters"}>
                Newsletters
              </Link>
            )}
            {nav.admin && (
              <Link to="/admin" className="mtab" data-active={active === "admin"}>
                Runs
              </Link>
            )}
          </nav>
          <div className="mainbar-row">{header}</div>
        </Topbar>
        <div className="content">{children}</div>
      </div>
    </div>
  );
}
