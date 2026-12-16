import type { HarnessId, HarnessStatus, ModelJob } from "@rivethub/contracts";

export type HarnessTileState = "connected" | "partial" | "ready" | "manual" | "not-found";
export type ConnectPart = "capture" | "recall";

export type SvgPrimitive =
  | { readonly tag: "path"; readonly d: string }
  | { readonly tag: "circle"; readonly cx: number; readonly cy: number; readonly r: number }
  | { readonly tag: "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx?: number };

const WIRED_CAPTURE_STATES = new Set<string>(["receiving", "idle", "stale"]);
const WIRED_RECALL_STATES = new Set<string>(["connected", "elsewhere"]);

const STATE_ORDER: Record<HarnessTileState, number> = {
  connected: 0,
  partial: 1,
  ready: 2,
  manual: 3,
  "not-found": 4,
};

function installsCapture(h: HarnessStatus): boolean {
  return h.capture.method === "hook" || h.capture.method === "plugin";
}

function isCaptureActive(h: HarnessStatus): boolean {
  return WIRED_CAPTURE_STATES.has(h.capture.state);
}

function isCaptureWired(h: HarnessStatus): boolean {
  return isCaptureActive(h) || !installsCapture(h);
}

function isRecallWired(h: HarnessStatus): boolean {
  return WIRED_RECALL_STATES.has(h.recall.state);
}

/**
 * Returns the parts `rh` can still wire for this harness, in apply order (`capture` then `recall`).
 * Mirrors `harnessAction` so one-click onboarding and Settings agree on what `rh` can modify.
 */
export function partsToConnect(h: HarnessStatus): ConnectPart[] {
  if (!h.canConnect) return [];
  const parts: ConnectPart[] = [];
  if (installsCapture(h) && h.capture.state === "not-connected") parts.push("capture");
  if (h.recall.state === "not-connected") parts.push("recall");
  return parts;
}

export function tileState(h: HarnessStatus): HarnessTileState {
  if (isCaptureWired(h) && isRecallWired(h)) return "connected";

  const parts = partsToConnect(h);
  const anyActive = isCaptureActive(h) || isRecallWired(h);
  if (anyActive && parts.length > 0) return "partial";
  if (parts.length > 0) return "ready";
  if (h.found || anyActive) return "manual";
  return "not-found";
}

export function tileStatusLabel(h: HarnessStatus, wiring: boolean): string {
  if (wiring) return "Connecting…";
  const state = tileState(h);
  switch (state) {
    case "connected":
      return installsCapture(h) || isCaptureActive(h) ? "Connected" : "MCP only";
    case "partial":
      return partsToConnect(h)[0] === "recall" ? "Connect MCP" : "Finish setup";
    case "ready":
      return "Connect";
    case "manual":
      return "Manual setup";
    case "not-found":
      return "Not found";
  }
}

export function connectedSummary(h: HarnessStatus): string {
  return installsCapture(h) || isCaptureActive(h)
    ? `${h.name} is connected for capture and MCP.`
    : `${h.name} is connected for MCP recall.`;
}

export function splitDetectedHarnesses(sorted: readonly HarnessStatus[]): {
  primary: HarnessStatus[];
  other: HarnessStatus[];
} {
  const primary = sorted.filter((h) => tileState(h) !== "not-found");
  const other = sorted.filter((h) => tileState(h) === "not-found");
  return primary.length > 0 ? { primary, other } : { primary: [...sorted], other: [] };
}

export function sortHarnesses(harnesses: readonly HarnessStatus[]): HarnessStatus[] {
  return [...harnesses].sort((a, b) => {
    const stateDiff = STATE_ORDER[tileState(a)] - STATE_ORDER[tileState(b)];
    if (stateDiff !== 0) return stateDiff;
    const foundDiff = Number(b.found) - Number(a.found);
    if (foundDiff !== 0) return foundDiff;
    return a.name.localeCompare(b.name);
  });
}

export function connectedHarnessCount(harnesses: readonly HarnessStatus[]): number {
  return harnesses.filter((h) => tileState(h) === "connected").length;
}

/** Harnesses supported by `rh capture backfill` (mirrors `capture::backfill::HARNESSES`). */
const BACKFILL_SUPPORTED = new Set<string>([
  "claude-code",
  "grok-build",
  "opencode",
  "codex",
  "dsh",
  "antigravity",
]);

export function backfillCandidates(harnesses: readonly HarnessStatus[]): HarnessStatus[] {
  return sortHarnesses(harnesses).filter((h) => {
    if (!BACKFILL_SUPPORTED.has(h.id)) return false;
    const state = tileState(h);
    return h.found || state === "connected" || state === "partial";
  });
}

export const HARNESS_ICONS: Readonly<Record<string, readonly SvgPrimitive[]>> = {
  "claude-code": [{ tag: "path", d: "M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" }],
  codex: [
    { tag: "circle", cx: 12, cy: 12, r: 8 },
    { tag: "circle", cx: 12, cy: 12, r: 3 },
  ],
  "grok-build": [{ tag: "path", d: "M18 6L6 18M9 6h9v9" }],
  antigravity: [{ tag: "path", d: "M12 2l2.8 7.2L22 12l-7.2 2.8L12 22l-2.8-7.2L2 12l7.2-2.8z" }],
  opencode: [
    { tag: "rect", x: 4, y: 4, width: 16, height: 16, rx: 3 },
    { tag: "rect", x: 9, y: 9, width: 6, height: 6, rx: 1 },
  ],
  omp: [{ tag: "path", d: "M5 7h14M9 7v11M15 7v8a3 3 0 0 0 3 3" }],
  pi: [{ tag: "path", d: "M6 7h12M10 7v11M15 7v11" }],
  cursor: [{ tag: "path", d: "M5 3l14 9-7 2-3 7z" }],
  dsh: [{ tag: "path", d: "M4 16c3-7 8-10 16-8-2 6-7 10-16 8z" }],
  kimi: [{ tag: "path", d: "M7 4v16M17 4l-8 8 8 8" }],
  hermes: [{ tag: "path", d: "M6 4v16M18 4v16M6 12h12" }],
  kiro: [{ tag: "path", d: "M12 3l8 5v8l-8 5-8-5V8z" }],
  cowork: [
    { tag: "rect", x: 4, y: 5, width: 16, height: 14, rx: 2.5 },
    { tag: "path", d: "M12 5v14" },
  ],
};

export const FALLBACK_HARNESS_ICON: readonly SvgPrimitive[] = [
  { tag: "rect", x: 4, y: 4, width: 16, height: 16, rx: 4 },
  { tag: "path", d: "M9 10l2.5 2L9 14M13.5 14H16" },
];

export function harnessIconPrimitives(id: HarnessId): readonly SvgPrimitive[] {
  return HARNESS_ICONS[id] ?? FALLBACK_HARNESS_ICON;
}

export const DEFAULT_CHAT_ENDPOINT = "http://127.0.0.1:8080/v1";
export const DEFAULT_EMBED_ENDPOINT = "http://127.0.0.1:8081/v1";

function httpProvider(job: ModelJob | undefined): string {
  const provider = job?.provider?.trim();
  if (!provider) return "";
  return /^https?:\/\//i.test(provider) ? provider : "";
}

export function detectedLocalEndpoints(jobs: readonly ModelJob[] | undefined): { chat: string; embed: string } {
  if (!jobs?.length) return { chat: "", embed: "" };
  const summarizer = jobs.find((j) => j.role === "summarizer");
  const fallback = jobs.find((j) => j.role === "default");
  const embedder = jobs.find((j) => j.role === "embedder");
  return {
    chat: httpProvider(summarizer) || httpProvider(fallback),
    embed: httpProvider(embedder),
  };
}

export function localModelConfigSnippet(chatEndpoint: string, embedEndpoint: string): string {
  const chat = chatEndpoint.trim() || DEFAULT_CHAT_ENDPOINT;
  const embed = embedEndpoint.trim() || DEFAULT_EMBED_ENDPOINT;
  return [
    "providers:",
    "  local:",
    "    type: openai-compatible",
    `    base_url: ${chat}`,
    "    model: rivet-1",
    "memory:",
    "  models:",
    "    default:",
    "      provider: local",
    "    embedder:",
    `      endpoint: ${embed}`,
    "      model: rh-embed-1",
  ].join("\n");
}
