// @vitest-environment jsdom

import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Issue, IssueWorkProduct } from "@tickernelz/wardmote-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IssueMonitorBanner,
  IssueMonitorComposerStrip,
  buildMonitorSurfaceCopy,
  hasVisibleMonitorSurface,
} from "./IssueMonitorBanner";
import type { DerivedMonitorState } from "@/lib/issue-monitor";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-07-17T20:00:00.000Z");

function derived(overrides: Partial<DerivedMonitorState> & { state: DerivedMonitorState["state"] }): DerivedMonitorState {
  return {
    source: "monitor",
    nextCheckAt: null,
    attemptCount: 0,
    serviceName: null,
    ...overrides,
  };
}

describe("buildMonitorSurfaceCopy", () => {
  it.each(["retrying", "due-now", "overdue"] as const)("keeps workspace contention neutral when %s", (state) => {
    const copy = buildMonitorSurfaceCopy(derived({
      state, source: "scheduled-retry", nextCheckAt: NOW.toISOString(), attemptCount: 4,
    }), NOW, "workspace_busy");
    expect(copy!.bannerTitle).toBe("Waiting for workspace");
    expect(copy!.stripTitle).toBe("Waiting for workspace");
    expect(copy!.tone).toBe("info");
    expect(copy!.workspaceWait).toBe(true);
    expect(copy!.bannerMeta.join(" ")).not.toMatch(/Attempt|overdue|retry/i);
  });
  it("leads with two-unit relative time while scheduled", () => {
    const copy = buildMonitorSurfaceCopy(
      derived({
        state: "scheduled",
        nextCheckAt: new Date(NOW.getTime() + (2 * 60 + 12) * 60_000).toISOString(),
        attemptCount: 1,
        serviceName: "vercel-deploy",
      }),
      NOW,
    );

    expect(copy).not.toBeNull();
    expect(copy!.bannerTitle).toBe("Waiting on monitor — resumes in 2h 12m");
    expect(copy!.stripTitle).toBe("Resumes in 2h 12m");
    expect(copy!.tone).toBe("info");
    expect(copy!.bannerMeta).toContain("Attempt 1");
    expect(copy!.bannerMeta).toContain("Watching: vercel-deploy");
    // Absolute time carries the "(your time)" hint on the banner only.
    expect(copy!.bannerMeta.some((piece) => piece.includes("(your time)"))).toBe(true);
    expect(copy!.stripMeta.some((piece) => piece.includes("(your time)"))).toBe(false);
  });

  it("keeps the retrying attempt count visible", () => {
    const copy = buildMonitorSurfaceCopy(
      derived({
        state: "retrying",
        nextCheckAt: new Date(NOW.getTime() + 90 * 60_000).toISOString(),
        attemptCount: 3,
      }),
      NOW,
    );
    expect(copy!.stripTitle).toBe("Resumes in 1h 30m");
    expect(copy!.stripMeta).toContain("Attempt 3");
  });

  it("shows the attempt limit the agent set and says when there is none", () => {
    const nextCheckAt = new Date(NOW.getTime() + 15 * 60_000).toISOString();
    const limited = buildMonitorSurfaceCopy(
      derived({ state: "retrying", nextCheckAt, attemptCount: 3, maxAttempts: 10 }),
      NOW,
    );
    expect(limited!.bannerMeta).toContain("Attempt 3 of 10");
    expect(limited!.bannerMeta).not.toContain("No attempt limit");

    const unlimited = buildMonitorSurfaceCopy(
      derived({ state: "retrying", nextCheckAt, attemptCount: 20 }),
      NOW,
    );
    expect(unlimited!.bannerMeta).toContain("Attempt 20");
    expect(unlimited!.stripMeta).toContain("No attempt limit");

    const retry = buildMonitorSurfaceCopy(
      derived({ state: "retrying", source: "scheduled-retry", nextCheckAt, attemptCount: 2 }),
      NOW,
    );
    expect(retry!.bannerMeta).not.toContain("No attempt limit");
  });

  it("uses agent copy for scheduled retries without a monitor", () => {
    const copy = buildMonitorSurfaceCopy(
      derived({
        state: "retrying",
        source: "scheduled-retry",
        nextCheckAt: new Date(NOW.getTime() + 90 * 60_000).toISOString(),
        attemptCount: 2,
      }),
      NOW,
    );

    expect(copy!.bannerTitle).toBe("Agent resumes in 1h 30m");
    expect(copy!.stripTitle).toBe("Resumes in 1h 30m");
  });

  it("switches copy for due-now and overdue states", () => {
    const dueNow = buildMonitorSurfaceCopy(
      derived({ state: "due-now", nextCheckAt: NOW.toISOString(), attemptCount: 1 }),
      NOW,
    );
    expect(dueNow!.bannerTitle).toBe("Waiting on monitor — due now");
    expect(dueNow!.stripTitle).toBe("Due now");
    expect(dueNow!.bannerMeta).toContain("Checking momentarily…");
    expect(dueNow!.tone).toBe("info");

    const overdue = buildMonitorSurfaceCopy(
      derived({
        state: "overdue",
        nextCheckAt: new Date(NOW.getTime() - 18 * 60_000).toISOString(),
        attemptCount: 2,
      }),
      NOW,
    );
    expect(overdue!.bannerTitle).toBe("Waiting on monitor — overdue by 18m");
    expect(overdue!.stripTitle).toBe("Overdue by 18m");
    expect(overdue!.bannerMeta).toContain("Fires on next tick");
    expect(overdue!.tone).toBe("warning");
  });

  it("hides both surfaces when cleared, none, or without a next check", () => {
    expect(buildMonitorSurfaceCopy(derived({ state: "cleared", attemptCount: 2 }), NOW)).toBeNull();
    expect(buildMonitorSurfaceCopy(derived({ state: "none" }), NOW)).toBeNull();
    // A "scheduled" state with no timestamp cannot render an ETA — hide.
    expect(buildMonitorSurfaceCopy(derived({ state: "scheduled", nextCheckAt: null }), NOW)).toBeNull();
  });
});

describe("IssueMonitorBanner / IssueMonitorComposerStrip rendering", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    container.remove();
    window.localStorage.clear();
  });

  function issueWithMonitor(nextCheckAt: string | null): Issue {
    return {
      executionState: nextCheckAt
        ? { monitor: { status: "scheduled", nextCheckAt, attemptCount: 1, serviceName: "vercel-deploy" } }
        : null,
      scheduledRetry: null,
    } as unknown as Issue;
  }

  it("requires confirmation, keeps the monitor on dismissal, and reports cancellation errors", async () => {
    const issue = issueWithMonitor(new Date(NOW.getTime() + 60_000).toISOString());
    const onCancel = vi.fn().mockRejectedValueOnce(new Error("Unable to save monitor")).mockResolvedValueOnce(undefined);
    const root = createRoot(container);
    flushSync(() => root.render(<IssueMonitorBanner issue={issue} onCancelMonitor={onCancel} />));
    const open = () => flushSync(() => (container.querySelector('[aria-label="Cancel monitor"]') as HTMLButtonElement).click());
    open();
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("no longer resume");
    flushSync(() => (Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Keep monitor")!).click());
    expect(onCancel).not.toHaveBeenCalled();
    open();
    await act(async () => { Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Cancel monitor")!.click(); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Unable to save monitor");
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => { Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Cancel monitor")!.click(); });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    flushSync(() => root.unmount());
  });

  it("minimizes both surfaces to one row per task, keeps the next check and actions, and remembers the choice", () => {
    const issue = { ...issueWithMonitor(new Date(NOW.getTime() + (2 * 60 + 12) * 60_000).toISOString()), id: "issue-a" } as Issue;
    const other = { ...issue, id: "issue-b" } as Issue;
    const onCheckNow = vi.fn();
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const root = createRoot(container);
    const render = () => flushSync(() => root.render(
      <>
        <IssueMonitorBanner issue={issue} onCheckNow={onCheckNow} onCancelMonitor={onCancel} />
        <IssueMonitorComposerStrip issue={issue} onCheckNow={onCheckNow} />
        <IssueMonitorBanner issue={other} onCheckNow={onCheckNow} />
      </>,
    ));
    render();
    const banners = () => Array.from(container.querySelectorAll('[data-testid="issue-monitor-banner"]'));
    const strip = () => container.querySelector('[data-testid="issue-monitor-composer-strip"]')!;
    const toggleOf = (el: Element) => el.querySelector("button[aria-expanded]") as HTMLButtonElement;

    expect(toggleOf(banners()[0]).getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggleOf(banners()[0]).getAttribute("aria-controls")!)?.textContent).toContain("Watching: vercel-deploy");

    flushSync(() => toggleOf(banners()[0]).click());

    for (const el of [banners()[0], strip()]) {
      expect(el.hasAttribute("data-collapsed")).toBe(true);
      expect(toggleOf(el).getAttribute("aria-expanded")).toBe("false");
      expect(el.textContent).toContain("Resumes in 2h 12m");
      expect(el.textContent).not.toContain("Watching: vercel-deploy");
    }
    expect(banners()[1].hasAttribute("data-collapsed")).toBe(false);
    expect(banners()[0].querySelector('[aria-label="Cancel monitor"]')).not.toBeNull();
    flushSync(() => (Array.from(strip().querySelectorAll("button")).find((b) => b.textContent === "Check now")!).click());
    expect(onCheckNow).toHaveBeenCalledTimes(1);

    flushSync(() => root.unmount());
    const remounted = createRoot(container);
    flushSync(() => remounted.render(<IssueMonitorBanner issue={issue} onCheckNow={onCheckNow} />));
    expect(container.querySelector('[data-testid="issue-monitor-banner"]')!.hasAttribute("data-collapsed")).toBe(true);
    flushSync(() => toggleOf(container.querySelector('[data-testid="issue-monitor-banner"]')!).click());
    expect(container.textContent).toContain("Watching: vercel-deploy");
    flushSync(() => remounted.unmount());
  });

  it("starts minimized when the caller asks for it until the reader expands it", () => {
    const issue = { ...issueWithMonitor(new Date(NOW.getTime() + 60 * 60_000).toISOString()), id: "issue-c" } as Issue;
    const root = createRoot(container);
    flushSync(() => root.render(<IssueMonitorComposerStrip issue={issue} defaultCollapsed />));
    const strip = () => container.querySelector('[data-testid="issue-monitor-composer-strip"]')!;
    expect(strip().hasAttribute("data-collapsed")).toBe(true);
    flushSync(() => (strip().querySelector("button[aria-expanded]") as HTMLButtonElement).click());
    expect(strip().hasAttribute("data-collapsed")).toBe(false);
    flushSync(() => root.render(<IssueMonitorComposerStrip issue={issue} defaultCollapsed />));
    expect(strip().hasAttribute("data-collapsed")).toBe(false);
    flushSync(() => root.unmount());
  });

  it("still toggles when the browser refuses to store the choice", () => {
    const issue = { ...issueWithMonitor(new Date(NOW.getTime() + 60 * 60_000).toISOString()), id: "issue-d" } as Issue;
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    const root = createRoot(container);
    flushSync(() => root.render(<IssueMonitorBanner issue={issue} />));
    const banner = () => container.querySelector('[data-testid="issue-monitor-banner"]')!;
    flushSync(() => (banner().querySelector("button[aria-expanded]") as HTMLButtonElement).click());
    expect(banner().hasAttribute("data-collapsed")).toBe(true);
    flushSync(() => (banner().querySelector("button[aria-expanded]") as HTMLButtonElement).click());
    expect(banner().hasAttribute("data-collapsed")).toBe(false);
    setItem.mockRestore();
    flushSync(() => root.unmount());
  });

  it("does not offer monitor cancellation for automatic retries", () => {
    const issue = { scheduledRetry: { status: "scheduled_retry", scheduledRetryAt: NOW.toISOString() } } as Issue;
    const root = createRoot(container);
    flushSync(() => root.render(<IssueMonitorBanner issue={issue} onCancelMonitor={vi.fn()} />));
    expect(container.querySelector('[aria-label="Cancel monitor"]')).toBeNull();
    flushSync(() => root.unmount());
  });

  it("shows the saved PR and a status check above the composer during a GitHub review wait", () => {
    const issue = issueWithMonitor(new Date(NOW.getTime() + 6 * 60 * 60_000).toISOString());
    issue.executionState!.monitor!.serviceName = "github";
    const product = {
      id: "pr-1", type: "pull_request", title: "Update runtime probe", url: null,
      metadata: { url: "https://github.com/example/private-repo/pull/42" },
      status: "ready_for_review", reviewState: "needs_board_review", updatedAt: NOW,
    } as unknown as IssueWorkProduct;
    const onCheckNow = vi.fn();
    const root = createRoot(container);
    const render = (products: IssueWorkProduct[], error?: string) => flushSync(() => root.render(
      <IssueMonitorComposerStrip issue={issue} workProducts={products} onCheckNow={onCheckNow} checkError={error} />,
    ));
    render([product]);
    expect(container.textContent).toContain("Pull request review requested");
    expect(container.textContent).toContain("Next check in 6h");
    expect(container.textContent).not.toContain("Resumes in");
    expect(container.querySelector("a")?.href).toBe("https://github.com/example/private-repo/pull/42");
    expect(container.querySelector("a")?.textContent).toBe("example/private-repo#42");
    const button = container.querySelector<HTMLButtonElement>("button:not([aria-expanded])")!;
    expect(button.textContent).toBe("Check status");
    flushSync(() => button.click());
    expect(onCheckNow).toHaveBeenCalledTimes(1);
    render([product], "GitHub status check could not start");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not start");
    render([{ ...product, metadata: { ...product.metadata, state: "merged" } }]);
    expect(container.textContent).not.toContain("review requested");
    expect(container.querySelector("a")).toBeNull();
    flushSync(() => root.unmount());
  });

  it("explains automatic workspace waiting without promising that a reply bypasses the lock", () => {
    const issue = {
      status: "todo", scheduledRetry: { status: "scheduled_retry", scheduledRetryReason: "workspace_busy", scheduledRetryAt: NOW.toISOString() },
    } as Issue;
    const root = createRoot(container);
    flushSync(() => root.render(<><IssueMonitorBanner issue={issue} onCheckNow={vi.fn()} /><IssueMonitorComposerStrip issue={issue} onCheckNow={vi.fn()} /></>));
    expect(container.textContent).toContain("Waiting for workspace");
    expect(container.textContent).toContain("You can keep sending instructions while the agent waits.");
    expect(container.textContent).not.toContain("wakes the agent now");
    expect(container.querySelector<HTMLButtonElement>("button:not([aria-expanded])")).toBeNull();
    flushSync(() => root.unmount());
  });

  it("renders the banner with a working Check now button while waiting", () => {
    const onCheckNow = vi.fn();
    expect(hasVisibleMonitorSurface(issueWithMonitor(new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString()))).toBe(true);
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        <IssueMonitorBanner
          issue={issueWithMonitor(new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString())}
          onCheckNow={onCheckNow}
        />,
      );
    });

    expect(container.textContent).toContain("Waiting on monitor — resumes in 2h");
    expect(container.textContent).toContain("Watching: vercel-deploy");

    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Check now"),
    );
    expect(button).toBeTruthy();
    flushSync(() => button?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onCheckNow).toHaveBeenCalledTimes(1);

    flushSync(() => root.unmount());
  });

  it("pulls a scheduled retry forward instead of checking a monitor the issue does not have", () => {
    const retryWaiting = {
      status: "in_progress",
      executionState: null,
      scheduledRetry: {
        status: "scheduled_retry",
        scheduledRetryAt: new Date(NOW.getTime() + 14 * 60 * 60_000).toISOString(),
        scheduledRetryAttempt: 1,
      },
    } as unknown as Issue;
    const onCheckNow = vi.fn();
    const onRetryNow = vi.fn();
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        <>
          <IssueMonitorBanner issue={retryWaiting} onCheckNow={onCheckNow} onRetryNow={onRetryNow} retryError="Retry refused" checkError="Issue has no scheduled monitor" />
          <IssueMonitorComposerStrip issue={retryWaiting} onCheckNow={onCheckNow} onRetryNow={onRetryNow} />
        </>,
      );
    });

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button:not([aria-expanded])"));
    expect(buttons.map((b) => b.textContent)).toEqual(["Retry now", "Retry now"]);
    for (const button of buttons) flushSync(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onRetryNow).toHaveBeenCalledTimes(2);
    expect(onCheckNow).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Retry refused");
    expect(container.textContent).not.toContain("Issue has no scheduled monitor");

    const monitorWaiting = { ...retryWaiting, executionState: { monitor: { status: "scheduled", nextCheckAt: new Date(NOW.getTime() + 60 * 60_000).toISOString(), attemptCount: 1 } } } as unknown as Issue;
    flushSync(() => root.render(<IssueMonitorComposerStrip issue={monitorWaiting} onCheckNow={onCheckNow} onRetryNow={onRetryNow} />));
    const monitorButton = container.querySelector<HTMLButtonElement>("button:not([aria-expanded])")!;
    expect(monitorButton.textContent).toBe("Check now");
    flushSync(() => monitorButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onCheckNow).toHaveBeenCalledTimes(1);
    expect(onRetryNow).toHaveBeenCalledTimes(2);

    flushSync(() => root.unmount());
  });

  it("hides the banner and strip when there is no monitor", () => {
    expect(hasVisibleMonitorSurface(issueWithMonitor(null))).toBe(false);
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        <>
          <IssueMonitorBanner issue={issueWithMonitor(null)} onCheckNow={vi.fn()} />
          <IssueMonitorComposerStrip issue={issueWithMonitor(null)} onCheckNow={vi.fn()} />
        </>,
      );
    });
    expect(container.textContent).toBe("");
    flushSync(() => root.unmount());
  });

  it("renders the composer strip with the reply-wakes-agent hint", () => {
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        <IssueMonitorComposerStrip
          issue={issueWithMonitor(new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString())}
          onCheckNow={vi.fn()}
        />,
      );
    });

    expect(container.querySelector("[data-testid='issue-monitor-composer-strip']")).toBeTruthy();
    expect(container.textContent).toContain("Resumes in 2h");
    expect(container.textContent).toContain("Sending a reply wakes the agent now");

    flushSync(() => root.unmount());
  });

  it("removes both countdowns and Check now when the retry starts, then shows a newly scheduled retry", () => {
    const root = createRoot(container);
    const issue = {
      status: "in_progress",
      scheduledRetry: {
        status: "scheduled_retry",
        scheduledRetryAt: new Date(NOW.getTime() - 2 * 60_000).toISOString(),
        scheduledRetryAttempt: 1,
      },
    } as Issue;
    const render = (next: Issue) => flushSync(() => root.render(
      <>
        <IssueMonitorBanner issue={next} onCheckNow={vi.fn()} />
        <IssueMonitorComposerStrip issue={next} onCheckNow={vi.fn()} />
      </>,
    ));

    render(issue);
    expect(container.textContent).toContain("Overdue by 2m");

    for (const status of ["queued", "running"] as const) {
      const promoted = { ...issue, scheduledRetry: { ...issue.scheduledRetry!, status } };
      render(promoted);
      expect(hasVisibleMonitorSurface(promoted)).toBe(false);
      expect(container.textContent).toBe("");
      expect(container.querySelector("button")).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    }

    render({ ...issue, scheduledRetry: { ...issue.scheduledRetry!, scheduledRetryAt: new Date(NOW.getTime() + 5 * 60_000).toISOString() } });
    expect(container.textContent).toContain("Resumes in 5m");

    render({ ...issue, status: "done" });
    expect(container.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    flushSync(() => root.unmount());
  });
});
