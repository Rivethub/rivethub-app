import type { HarnessStatus, ModelJob } from "@rivethub/contracts";
import { describe, expect, it } from "vitest";
import {
  backfillCandidates,
  connectedHarnessCount,
  detectedLocalEndpoints,
  FALLBACK_HARNESS_ICON,
  HARNESS_ICONS,
  harnessIconPrimitives,
  localModelConfigSnippet,
  partsToConnect,
  sortHarnesses,
  tileState,
  tileStatusLabel,
} from "./welcomeHarnesses";

function harness(overrides: Partial<HarnessStatus> = {}): HarnessStatus {
  return {
    id: "claude-code",
    name: "Claude Code",
    found: true,
    capture: { method: "hook", state: "not-connected", detail: "hook" },
    recall: { state: "not-connected", detail: "Not connected" },
    canConnect: true,
    ...overrides,
  };
}

describe("welcomeHarnesses state machine", () => {
  it("classifies connected harnesses across hook, idle, stale, store-scan, and client-push methods", () => {
    expect(tileState(harness({ capture: { method: "hook", state: "receiving", detail: "" }, recall: { state: "connected", detail: "" } }))).toBe("connected");
    expect(tileState(harness({ capture: { method: "hook", state: "idle", detail: "" }, recall: { state: "connected", detail: "" } }))).toBe("connected");
    expect(tileState(harness({ capture: { method: "plugin", state: "stale", detail: "" }, recall: { state: "connected", detail: "" } }))).toBe("connected");
    expect(tileState(harness({ capture: { method: "store-scan", state: "receiving", detail: "" }, recall: { state: "connected", detail: "" }, canConnect: false }))).toBe("connected");
    expect(tileState(harness({ capture: { method: "client-push", state: "receiving", detail: "" }, recall: { state: "elsewhere", detail: "Set up in T3" }, canConnect: false }))).toBe("connected");
    expect(tileState(harness({ capture: { method: "store-scan", state: "not-connected", detail: "" }, recall: { state: "connected", detail: "" }, canConnect: false }))).toBe("connected");
  });

  it("classifies partial harnesses when one side is connected and the other can still be connected", () => {
    const captureOnly = harness({
      id: "codex",
      name: "Codex",
      capture: { method: "hook", state: "stale", detail: "" },
      recall: { state: "not-connected", detail: "" },
      canConnect: true,
    });
    expect(tileState(captureOnly)).toBe("partial");
    expect(partsToConnect(captureOnly)).toEqual(["recall"]);
    expect(tileStatusLabel(captureOnly, false)).toBe("Connect MCP");

    const recallOnly = harness({
      id: "opencode",
      name: "OpenCode",
      capture: { method: "plugin", state: "not-connected", detail: "" },
      recall: { state: "connected", detail: "" },
      canConnect: true,
    });
    expect(tileState(recallOnly)).toBe("partial");
    expect(partsToConnect(recallOnly)).toEqual(["capture"]);
    expect(tileStatusLabel(recallOnly, false)).toBe("Finish setup");
  });

  it("classifies ready, manual, and not-found harnesses", () => {
    const ready = harness({ id: "opencode", name: "OpenCode", found: true, canConnect: true });
    expect(tileState(ready)).toBe("ready");
    expect(partsToConnect(ready)).toEqual(["capture", "recall"]);
    expect(tileStatusLabel(ready, false)).toBe("Connect");
    expect(tileStatusLabel(ready, true)).toBe("Connecting…");

    const readyStore = harness({
      id: "cursor",
      name: "Cursor",
      found: true,
      capture: { method: "store-scan", state: "not-connected", detail: "" },
      recall: { state: "not-connected", detail: "" },
      canConnect: true,
    });
    expect(tileState(readyStore)).toBe("ready");
    expect(partsToConnect(readyStore)).toEqual(["recall"]);

    const manual = harness({
      id: "hermes",
      name: "Hermes",
      found: true,
      capture: { method: "store-scan", state: "stale", detail: "" },
      recall: { state: "not-connected", detail: "" },
      canConnect: false,
    });
    expect(tileState(manual)).toBe("manual");
    expect(partsToConnect(manual)).toEqual([]);
    expect(tileStatusLabel(manual, false)).toBe("Manual setup");

    const missing = harness({
      id: "pi",
      name: "Pi",
      found: false,
      capture: { method: "hook", state: "not-connected", detail: "" },
      recall: { state: "not-connected", detail: "" },
      canConnect: false,
    });
    expect(tileState(missing)).toBe("not-found");
    expect(partsToConnect(missing)).toEqual([]);
    expect(tileStatusLabel(missing, false)).toBe("Not found");
  });

  it("sorts connected and detected harnesses ahead of missing ones and counts connected", () => {
    const list: HarnessStatus[] = [
      harness({ id: "pi", name: "Pi", found: false, canConnect: false }),
      harness({ id: "opencode", name: "OpenCode", found: true, canConnect: true }),
      harness({ id: "hermes", name: "Hermes", found: true, canConnect: false }),
      harness({ id: "claude-code", name: "Claude Code", capture: { method: "hook", state: "receiving", detail: "" }, recall: { state: "connected", detail: "" } }),
      harness({ id: "codex", name: "Codex", capture: { method: "hook", state: "idle", detail: "" }, recall: { state: "not-connected", detail: "" } }),
    ];

    expect(sortHarnesses(list).map((h) => h.id)).toEqual(["claude-code", "codex", "opencode", "hermes", "pi"]);
    expect(connectedHarnessCount(list)).toBe(1);
    expect(backfillCandidates(list).map((h) => h.id)).toEqual(["claude-code", "codex", "opencode", "hermes"]);
  });

  it("provides icons for all known harnesses and a fallback for unknown ids", () => {
    for (const id of ["claude-code", "codex", "grok-build", "antigravity", "opencode", "omp", "pi", "cursor", "dsh", "kimi", "hermes", "kiro", "cowork"]) {
      expect(HARNESS_ICONS[id]?.length).toBeGreaterThan(0);
      expect(harnessIconPrimitives(id)).toBe(HARNESS_ICONS[id]);
    }
    expect(harnessIconPrimitives("some-future-harness")).toBe(FALLBACK_HARNESS_ICON);
  });

  it("extracts HTTP local endpoints from model jobs and builds an honest config snippet", () => {
    const jobs: ModelJob[] = [
      { role: "default", provider: "http://127.0.0.1:9000/v1", model: "rivet-1", inheritsDefault: false, health: "healthy", detail: "", queued: 0 },
      { role: "embedder", provider: "http://127.0.0.1:9001/v1", model: "rh-embed", inheritsDefault: false, health: "healthy", detail: "", queued: 0 },
    ];
    expect(detectedLocalEndpoints(jobs)).toEqual({ chat: "http://127.0.0.1:9000/v1", embed: "http://127.0.0.1:9001/v1" });
    expect(detectedLocalEndpoints([{ role: "default", provider: "claude-cli", model: "opus", inheritsDefault: false, health: "healthy", detail: "", queued: 0 }])).toEqual({ chat: "", embed: "" });

    const yaml = localModelConfigSnippet("http://127.0.0.1:9000/v1", "");
    expect(yaml).toBe(
      [
        "providers:",
        "  local:",
        "    type: openai-compatible",
        "    base_url: http://127.0.0.1:9000/v1",
        "    model: rivet-1",
        "memory:",
        "  models:",
        "    default:",
        "      provider: local",
        "    embedder:",
        "      endpoint: http://127.0.0.1:8081/v1",
        "      model: rh-embed-1",
      ].join("\n"),
    );
  });
});
