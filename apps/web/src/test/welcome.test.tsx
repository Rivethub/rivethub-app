import type { Account, HarnessStatus, ModelJob } from "@rivethub/contracts";
import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import type { AppClient } from "../client/context";
import { createSampleClient } from "../dev/sample-client";

function makeHarness(overrides: Partial<HarnessStatus> = {}): HarnessStatus {
  return {
    id: "claude-code",
    name: "Claude Code",
    found: true,
    path: "~/.claude/settings.json",
    capture: { method: "hook", state: "not-connected", detail: "hook" },
    recall: { state: "not-connected", detail: "Not connected" },
    canConnect: true,
    ...overrides,
  };
}

function renderWelcome(overrides: Partial<AppClient> = {}) {
  const base = createSampleClient();
  const history = createMemoryHistory({ initialEntries: ["/welcome"] });
  const client = { ...base, ...overrides } as AppClient;
  const user = userEvent.setup();
  render(<App client={client} history={history} />);
  return { user, history, client };
}

afterEach(() => {
  localStorage.clear();
});

describe("Welcome first-time flow", () => {
  it("wires capture and recall sequentially on tile click and highlights connected tiles with a green outline", async () => {
    let state: HarnessStatus[] = [
      makeHarness({ id: "opencode", name: "OpenCode", capture: { method: "plugin", state: "not-connected", detail: "plug-in" } }),
      makeHarness({ id: "cursor", name: "Cursor", capture: { method: "store-scan", state: "not-connected", detail: "store" } }),
      makeHarness({ id: "pi", name: "Pi", found: false, canConnect: false }),
    ];

    let releaseFirst: (() => void) | undefined;
    const calls: Array<{ id: string; part: "capture" | "recall"; options: { dryRun?: boolean } | undefined }> = [];
    const connectHarness = vi.fn(async (id: string, part: "capture" | "recall", options?: { dryRun?: boolean }) => {
      calls.push({ id, part, options });
      if (calls.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      state = state.map((h) => {
        if (h.id !== id) return h;
        return part === "capture"
          ? { ...h, capture: { ...h.capture, state: "idle" } }
          : { ...h, recall: { ...h.recall, state: "connected" } };
      });
      return { diff: "+ wired", backupPath: "" };
    });

    const { user } = renderWelcome({
      harnesses: async () => structuredClone(state),
      connectHarness,
    });

    expect(await screen.findByRole("heading", { name: "Own your agent data" })).toBeInTheDocument();
    expect(screen.getByText("0 connected")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to make a capture plugin" })).toHaveAttribute("href", "https://rivethub.dev/capture.html");

    const openCodeTile = await screen.findByRole("button", { name: /OpenCode/ });
    const clickPromise = user.click(openCodeTile);

    await waitFor(() => expect(screen.getByRole("button", { name: /OpenCode/ })).toHaveTextContent("Connecting…"));
    expect(screen.getByRole("button", { name: /OpenCode/ })).toHaveClass("border-dashed");

    releaseFirst?.();
    await clickPromise;

    await waitFor(() => {
      const tile = screen.getByRole("button", { name: /OpenCode/ });
      expect(tile).toHaveAttribute("aria-pressed", "true");
      expect(tile).toHaveClass("border-2", "border-primary", "bg-selected");
      expect(tile).toHaveTextContent("Connected");
    });
    expect(calls).toEqual([
      { id: "opencode", part: "capture", options: { dryRun: false } },
      { id: "opencode", part: "recall", options: { dryRun: false } },
    ]);
    expect(screen.getByText("1 connected")).toBeInTheDocument();

    // Clicking an already-connected tile keeps it connected and does not call connectHarness again.
    await user.click(screen.getByRole("button", { name: /OpenCode/ }));
    expect(connectHarness).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("OpenCode is connected for capture and MCP.");

    // Store-scan harness only wires recall (not capture) and labels honestly as MCP only.
    await user.click(screen.getByRole("button", { name: /Cursor/ }));
    await waitFor(() => {
      const tile = screen.getByRole("button", { name: /Cursor/ });
      expect(tile).toHaveAttribute("aria-pressed", "true");
      expect(tile).toHaveClass("border-2", "border-primary", "bg-selected");
      expect(tile).toHaveTextContent("MCP only");
    });
    expect(calls.slice(2)).toEqual([{ id: "cursor", part: "recall", options: { dryRun: false } }]);
    expect(screen.getByText("2 connected")).toBeInTheDocument();

    // Undetected harnesses are collapsed behind a quiet toggle when detected harnesses exist.
    expect(screen.queryByRole("button", { name: /Pi/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show 1 other harness" }));
    expect(screen.getByRole("button", { name: /Pi/ })).toBeInTheDocument();
  });

  it("reports a failed connectHarness call honestly without turning the tile green", async () => {
    const harnesses = [
      makeHarness({ id: "codex", name: "Codex" }),
      makeHarness({ id: "hermes", name: "Hermes", found: true, canConnect: false, recall: { state: "not-connected", detail: "no automatic installer" } }),
    ];
    const connectHarness = vi.fn().mockRejectedValue(new Error("permission denied writing ~/.codex/config.toml"));

    const { user } = renderWelcome({
      harnesses: async () => structuredClone(harnesses),
      connectHarness,
    });

    await user.click(await screen.findByRole("button", { name: /Codex/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't connect Codex: permission denied writing ~/.codex/config.toml");
    const codexTile = screen.getByRole("button", { name: /Codex/ });
    expect(codexTile).toHaveAttribute("aria-pressed", "false");
    expect(codexTile).not.toHaveClass("border-primary");
    expect(codexTile).not.toHaveClass("bg-selected");
    expect(screen.getByText("0 connected")).toBeInTheDocument();

    // Manual harness shows an honest note without calling connectHarness.
    await user.click(screen.getByRole("button", { name: /Hermes/ }));
    expect(screen.getByRole("status")).toHaveTextContent(/Hermes cannot be wired automatically/);
    expect(connectHarness).toHaveBeenCalledTimes(1);
  });

  it("walks through all 3 steps with local endpoints and sets rivethub.welcomed on Open Home", async () => {
    const jobs: ModelJob[] = [
      { role: "default", provider: "http://127.0.0.1:9000/v1", model: "rivet-1", inheritsDefault: false, health: "healthy", detail: "Healthy", queued: 0 },
      { role: "embedder", provider: "http://127.0.0.1:9001/v1", model: "rh-embed", inheritsDefault: false, health: "healthy", detail: "Healthy", queued: 0 },
    ];
    const harnesses = [
      makeHarness({
        id: "claude-code",
        name: "Claude Code",
        capture: { method: "hook", state: "receiving", detail: "hook" },
        recall: { state: "connected", detail: "Yes" },
      }),
    ];

    const { user, history } = renderWelcome({
      harnesses: async () => structuredClone(harnesses),
      modelJobs: async () => structuredClone(jobs),
    });

    await user.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "Choose your worker models" })).toBeInTheDocument();
    expect(screen.getByText(/Signed in as phil@example\.com/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Run on local endpoints/ })).toBeChecked();

    const chatInput = screen.getByLabelText(/Local endpoint hosting rivet-1/);
    const embedInput = screen.getByLabelText(/Local endpoint hosting rh-embed/);
    expect(chatInput).toHaveValue("http://127.0.0.1:9000/v1");
    expect(embedInput).toHaveValue("http://127.0.0.1:9001/v1");

    await user.clear(chatInput);
    await user.type(chatInput, "http://127.0.0.1:8088/v1");
    expect(screen.getByText(/base_url: http:\/\/127\.0\.0\.1:8088\/v1/)).toBeInTheDocument();
    expect(screen.getByText(/cannot save them from this screen yet/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "Backfill past data" })).toBeInTheDocument();
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getAllByText("rh capture backfill").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Receive bundle" })).toHaveAttribute("href", "/receive");

    const fileInput = screen.getByLabelText("Choose bundle file");
    await user.upload(fileInput, new File(["bundle"], "team.rhbundle", { type: "application/octet-stream" }));
    expect(screen.getByRole("status")).toHaveTextContent(/Selected team\.rhbundle/);
    expect(screen.getByRole("status")).toHaveTextContent("rh memory ingest-bundle team.rhbundle");

    expect(localStorage.getItem("rivethub.welcomed")).toBeNull();
    await user.click(screen.getByRole("link", { name: "Open Home" }));
    expect(localStorage.getItem("rivethub.welcomed")).toBe("1");
    await waitFor(() => expect(history.location.pathname).toBe("/"));
  });

  it("skips harness backfill when choosing No agents, just a hub", async () => {
    const harnesses = [
      makeHarness({
        id: "claude-code",
        name: "Claude Code",
        capture: { method: "hook", state: "receiving", detail: "hook" },
        recall: { state: "connected", detail: "Yes" },
      }),
    ];
    const { user } = renderWelcome({
      harnesses: async () => structuredClone(harnesses),
      modelJobs: async () => [],
    });

    await user.click(await screen.findByRole("button", { name: "No agents, just a hub" }));
    expect(await screen.findByRole("radio", { name: /No models \(keyword search only\)/ })).toBeChecked();
    expect(screen.queryByLabelText(/Local endpoint hosting rivet-1/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "Backfill past data" })).toBeInTheDocument();
    expect(screen.queryByText("From harnesses")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Receive bundle" })).toHaveAttribute("href", "/receive");
  });

  it("supports RivetHub Cloud device sign-in on Step 2 and advances on approval", async () => {
    const signedOut: Account = {
      updateSource: "github",
      channel: "stable",
      autoDownload: true,
      version: "0.8.20",
      crashReports: true,
      usageCounts: true,
    };
    let currentAccount: Account = { ...signedOut };
    const updateAccount = vi.fn(async (patch: Partial<Account>) => {
      currentAccount = { ...currentAccount, ...patch };
    });
    const signIn = vi.fn(async () => ({
      userCode: "RVTB-1234",
      verificationUri: "https://rivethub.cloud/device#user_code=RVTB-1234",
      expiresIn: 600,
      pollIntervalMs: 10,
    }));
    const pollSignIn = vi.fn(async () => {
      currentAccount = { ...currentAccount, email: "ada@example.com", updateSource: "rivethub-cloud" };
      return { status: "signed-in" as const, account: currentAccount };
    });

    const { user } = renderWelcome({
      account: async () => ({ ...currentAccount }),
      modelJobs: async () => [],
      updateAccount,
      signIn,
      pollSignIn,
    });

    await user.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "Choose your worker models" })).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: /No models \(keyword search only\)/ })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: /Connect RivetHub Cloud/ }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "Backfill past data" }, { timeout: 3000 })).toBeInTheDocument();
    expect(signIn).toHaveBeenCalledOnce();
    expect(updateAccount).toHaveBeenCalledWith({ updateSource: "rivethub-cloud", crashReports: true, usageCounts: true });
  });

  it("saves the crash report choice when the step is left through the step list", async () => {
    const updateAccount = vi.fn(async () => {});
    const { user } = renderWelcome({
      account: async () => ({
        updateSource: "github",
        channel: "stable",
        autoDownload: true,
        version: "0.8.20",
        crashReports: true,
        usageCounts: true,
      }),
      modelJobs: async () => [],
      updateAccount,
    });

    await user.click(await screen.findByRole("button", { name: "Next" }));
    await user.click(await screen.findByRole("switch", { name: /Send crash reports/ }));
    await user.click(screen.getByRole("button", { name: "3. Backfill" }));

    expect(await screen.findByRole("heading", { name: "Backfill past data" })).toBeInTheDocument();
    expect(updateAccount).toHaveBeenCalledWith({ crashReports: false, usageCounts: false });
  });
});
