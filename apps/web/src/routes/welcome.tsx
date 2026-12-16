import { keys } from "@rivethub/client-runtime/query-keys";
import type { HarnessId, HarnessStatus } from "@rivethub/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../client/context";
import { useAccount, useCapabilities, useHarnesses, useModelJobs, useUpdateAccount } from "../client/queries";
import { DeviceApproval } from "../components/device-login";
import { Logo } from "../components/shell";
import { Button, cx, Dot, ErrorNote, Loading, SampleBadge } from "../components/ui";
import { describeMemoryRole } from "../lib/memoryRole";
import { isMemoryItemPath } from "../lib/return-to";
import { useDeviceSignIn } from "../lib/signin";
import {
  backfillCandidates,
  connectedHarnessCount,
  connectedSummary,
  DEFAULT_CHAT_ENDPOINT,
  DEFAULT_EMBED_ENDPOINT,
  detectedLocalEndpoints,
  harnessIconPrimitives,
  localModelConfigSnippet,
  partsToConnect,
  sortHarnesses,
  splitDetectedHarnesses,
  tileState,
  tileStatusLabel,
} from "../lib/welcomeHarnesses";

const DONE_KEY = "rivethub.welcomed";
const CAPTURE_PLUGIN_GUIDE = "https://rivethub.dev/capture.html";

function welcomed(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return true;
  }
}

function markWelcomed() {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    // the welcome screen shows again next visit
  }
}

/**
 * Sends a live hub's first visit in this browser to the welcome screen, unless the hub is already in use:
 * a hub that has captured sessions was set up before, from another browser or from the command line, and its
 * setup is not asked again.
 */
export function FirstRunGate() {
  const caps = useCapabilities().data;
  const harnesses = useHarnesses().data;
  const path = useRouterState({ select: (s) => s.location.pathname });
  if (caps?.account !== "live" || path === "/welcome" || welcomed() || !harnesses) return null;
  if (isMemoryItemPath(path)) return null;
  if (harnesses.some((h) => h.capture.state === "receiving" || h.capture.state === "stale")) return null;
  return <Navigate to="/welcome" replace />;
}

const STEPS = ["1. Harnesses", "2. Worker models", "3. Backfill"] as const;

const linkBtnCls =
  "border-0 bg-transparent px-0.5 py-1.5 text-[13px] font-medium text-muted-foreground underline decoration-input underline-offset-[3px] hover:text-primary hover:decoration-primary";

function HarnessIcon({ id }: { id: HarnessId }) {
  const primitives = harnessIconPrimitives(id);
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {primitives.map((el, idx) => {
        if (el.tag === "path") return <path key={idx} d={el.d} />;
        if (el.tag === "circle") return <circle key={idx} cx={el.cx} cy={el.cy} r={el.r} />;
        return <rect key={idx} x={el.x} y={el.y} width={el.width} height={el.height} rx={el.rx} />;
      })}
    </svg>
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  async function copy() {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Button size="xs" onClick={() => void copy()}>
      {copied ? "Copied" : label}
    </Button>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WelcomePage() {
  const [step, setStep] = useState(0);
  const [hubOnly, setHubOnly] = useState(false);

  return (
    <div className="flex min-h-dvh justify-center overflow-y-auto bg-background px-5 py-10 text-foreground sm:px-8 sm:py-14">
      <div className="flex w-full max-w-[820px] flex-col">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Logo size={26} />
            <SampleBadge capability="account" />
          </div>
          <nav aria-label="Setup steps">
            <ol className="m-0 flex list-none flex-wrap items-center gap-4 p-0 text-[12.5px]">
              {STEPS.map((label, i) => (
                <li key={label}>
                  <button
                    type="button"
                    aria-current={i === step ? "step" : undefined}
                    onClick={() => setStep(i)}
                    className={cx(
                      "border-0 bg-transparent p-0 font-medium transition-colors",
                      i === step ? "font-semibold text-foreground" : i < step ? "text-primary hover:text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        </header>

        {step === 0 && (
          <HarnessesStep
            onNext={() => {
              setHubOnly(false);
              setStep(1);
            }}
            onHubOnly={() => {
              setHubOnly(true);
              setStep(1);
            }}
          />
        )}
        {step === 1 && <WorkerModelsStep onBack={() => setStep(0)} onNext={() => setStep(2)} />}
        {step === 2 && <BackfillStep hubOnly={hubOnly} onBack={() => setStep(1)} />}
      </div>
    </div>
  );
}

function HarnessesStep({ onNext, onHubOnly }: { onNext: () => void; onHubOnly: () => void }) {
  const client = useClient();
  const qc = useQueryClient();
  const harnesses = useHarnesses();
  const [wiringIds, setWiringIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showOther, setShowOther] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const list = harnesses.data ? sortHarnesses(harnesses.data) : [];
  const { primary, other } = splitDetectedHarnesses(list);
  const visible = showOther ? list : primary;
  const connectedCount = harnesses.data ? connectedHarnessCount(harnesses.data) : 0;

  async function handleTileClick(h: HarnessStatus) {
    if (wiringIds.has(h.id)) return;
    const state = tileState(h);
    if (state === "connected") {
      setNotice({ kind: "info", text: connectedSummary(h) });
      return;
    }

    const parts = partsToConnect(h);
    if (parts.length === 0) {
      if (state === "manual") {
        const detail = h.recall.detail || h.capture.detail;
        setNotice({
          kind: "info",
          text: detail
            ? `${h.name} cannot be wired automatically by rh (${detail}). Configure it manually or check Settings.`
            : `${h.name} cannot be wired automatically by rh. Configure it manually or check Settings.`,
        });
      } else {
        setNotice({ kind: "info", text: `${h.name} was not detected yet. Install it and connect anytime in Settings.` });
      }
      return;
    }

    setNotice(null);
    setWiringIds((prev) => new Set(prev).add(h.id));
    try {
      for (const part of parts) {
        await client.connectHarness(h.id, part, { dryRun: false });
      }
      await qc.invalidateQueries({ queryKey: keys.harnesses });
      const refreshed = await harnesses.refetch();
      const updated = refreshed.data?.find((item) => item.id === h.id);
      if (updated && tileState(updated) === "connected") {
        setNotice({ kind: "info", text: connectedSummary(updated) });
      } else {
        setNotice({ kind: "info", text: `Updated ${h.name}. Check Settings if another step is still needed.` });
      }
    } catch (error) {
      await qc.invalidateQueries({ queryKey: keys.harnesses });
      await harnesses.refetch();
      const message = error instanceof Error ? error.message : "Something went wrong.";
      setNotice({ kind: "error", text: `Couldn't connect ${h.name}: ${message}` });
    } finally {
      setWiringIds((prev) => {
        const next = new Set(prev);
        next.delete(h.id);
        return next;
      });
    }
  }

  return (
    <section aria-labelledby="welcome-harnesses-heading" className="flex flex-col">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 id="welcome-harnesses-heading" className="m-0 text-[24px] leading-[1.2] font-semibold tracking-[-0.025em]">
            Own your agent data
          </h1>
          <p className="m-0 mt-1 text-[13.5px] text-muted-foreground">
            Connect harnesses. Wires capture and MCP for agents.
          </p>
        </div>
        <span
          className={cx(
            "inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap",
            connectedCount > 0 ? "text-primary" : "text-muted-foreground",
          )}
        >
          <Dot color={connectedCount > 0 ? "var(--primary)" : "var(--muted-foreground)"} size={7} />
          {connectedCount} connected
        </span>
      </div>

      {harnesses.isPending && <Loading label="Checking harnesses" />}
      {harnesses.isError && <ErrorNote error={harnesses.error} />}
      {!harnesses.isPending && !harnesses.isError && list.length === 0 && (
        <p className="m-0 rounded-lg border border-dashed border-input px-4 py-3 text-[13px] text-muted-foreground">
          No harnesses reported by this hub yet. You can continue as a standalone hub or connect harnesses later in Settings.
        </p>
      )}
      {!harnesses.isPending && !harnesses.isError && list.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {visible.map((h) => {
              const state = tileState(h);
              const isWiring = wiringIds.has(h.id);
              const label = tileStatusLabel(h, isWiring);
              const isConnected = !isWiring && state === "connected";
              return (
                <button
                  key={h.id}
                  type="button"
                  data-harness={h.id}
                  data-state={isWiring ? "connecting" : state}
                  aria-pressed={isConnected}
                  aria-busy={isWiring || undefined}
                  onClick={() => void handleTileClick(h)}
                  className={cx(
                    "flex flex-col items-center justify-center gap-1.5 rounded-[10px] px-2 py-3.5 text-center transition-[border-color,background-color] duration-150",
                    isWiring && "border-[1.5px] border-dashed border-muted-foreground bg-card text-foreground",
                    isConnected && "border-2 border-primary bg-selected text-foreground",
                    !isWiring && state === "partial" && "border-[1.5px] border-input bg-card text-foreground hover:border-muted-foreground hover:bg-raised",
                    !isWiring && (state === "ready" || state === "manual") && "border-[1.5px] border-border bg-card text-foreground hover:border-input hover:bg-raised",
                    !isWiring && state === "not-found" && "border-[1.5px] border-border bg-card text-foreground opacity-75 hover:border-input hover:bg-raised hover:opacity-100",
                  )}
                >
                  <span className={cx("grid size-6 place-items-center", isConnected ? "text-primary" : "text-muted-foreground")}>
                    <HarnessIcon id={h.id} />
                  </span>
                  <span className="text-[12px] leading-[1.2] font-semibold">{h.name}</span>
                  <span className={cx("text-[11px]", isConnected ? "font-semibold text-primary" : "text-muted-foreground")}>
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
          {other.length > 0 && (
            <div className="mt-2.5">
              <button type="button" className={linkBtnCls} onClick={() => setShowOther((v) => !v)}>
                {showOther ? "Hide undetected harnesses" : `Show ${other.length} other ${other.length === 1 ? "harness" : "harnesses"}`}
              </button>
            </div>
          )}
        </>
      )}

      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={cx(
            "m-0 mt-3 text-[13px]",
            notice.kind === "error" ? "rounded-lg border border-error/40 px-3 py-2 text-error" : "text-muted-foreground",
          )}
        >
          {notice.text}
        </p>
      )}

      <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="text-[12.5px] text-muted-foreground">
          <span>Don't see your harness? </span>
          <a
            href={CAPTURE_PLUGIN_GUIDE}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-muted-foreground underline decoration-input underline-offset-[3px] hover:text-primary hover:decoration-primary"
          >
            How to make a capture plugin
          </a>
        </div>
        <div className="flex items-center gap-3.5">
          <button type="button" className={linkBtnCls} onClick={onHubOnly}>
            No agents, just a hub
          </button>
          <Button variant="primary" size="md" className="px-4 py-2 font-semibold" onClick={onNext}>
            Next
          </Button>
        </div>
      </footer>
    </section>
  );
}

function WorkerModelsStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const account = useAccount();
  const modelJobs = useModelJobs();
  const updateAccount = useUpdateAccount();
  const signedInAs = account.data?.email;
  const cloudOff = !account.isSuccess || account.data.cloudDisabled === true;

  const detected = detectedLocalEndpoints(modelJobs.data);
  const [pickedMode, setPickedMode] = useState<"none" | "local" | "cloud" | null>(null);
  const defaultMode: "none" | "local" | "cloud" = detected.chat || detected.embed ? "local" : "none";
  const mode: "none" | "local" | "cloud" = pickedMode === "cloud" && cloudOff ? defaultMode : (pickedMode ?? defaultMode);

  const [reportsChoice, setReportsChoice] = useState<boolean | null>(null);
  const reports = reportsChoice ?? account.data?.crashReports ?? true;

  const [chatInput, setChatInput] = useState<string | null>(null);
  const [embedInput, setEmbedInput] = useState<string | null>(null);
  const chatEndpoint = chatInput ?? detected.chat;
  const embedEndpoint = embedInput ?? detected.embed;

  function savePreferences(updateSource?: "rivethub-cloud" | "github") {
    if (!account.isSuccess) return;
    if (reportsChoice !== null || updateSource !== undefined) {
      updateAccount.mutate({
        ...(updateSource ? { updateSource } : {}),
        crashReports: reports,
        usageCounts: reports,
      });
    }
  }

  const signIn = useDeviceSignIn(() => {
    savePreferences("rivethub-cloud");
    onNext();
  });
  const waiting = signIn.state.phase === "waiting" || signIn.state.phase === "starting";

  const configuredRoles = (modelJobs.data ?? [])
    .map((job) => describeMemoryRole(job, modelJobs.data ?? []))
    .filter((reading) => reading.state !== "No model set" && reading.role !== "default");

  const configSnippet = localModelConfigSnippet(chatEndpoint, embedEndpoint);

  function handleNext() {
    if (mode === "cloud" && !signedInAs) {
      void signIn.start();
      return;
    }
    savePreferences(mode === "cloud" ? "rivethub-cloud" : undefined);
    onNext();
  }

  return (
    <section aria-labelledby="welcome-models-heading" className="flex flex-col">
      <div className="mb-4">
        <h1 id="welcome-models-heading" className="m-0 text-[24px] leading-[1.2] font-semibold tracking-[-0.025em]">
          Choose your worker models
        </h1>
        <p className="m-0 mt-1 text-[13.5px] text-muted-foreground">
          Capture and keyword search need no model. Add models for summaries, topics, entities, and semantic search.
        </p>
      </div>

      <div className="flex flex-col border-t border-border">
        <div className="border-b border-border py-3.5">
          <label className="flex cursor-pointer items-center gap-2.5">
            <input
              type="radio"
              name="worker-models"
              value="none"
              checked={mode === "none"}
              onChange={() => {
                signIn.cancel();
                setPickedMode("none");
              }}
              className="accent-primary"
            />
            <span className="font-semibold">No models (keyword search only)</span>
            <span className="ml-auto text-[12px] text-muted-foreground">Works immediately</span>
          </label>
          <p className="m-0 mt-1.5 pl-6 text-[13px] text-muted-foreground">
            Keep everything local with full session capture and keyword search. You can add models anytime later.
          </p>
        </div>

        <div className="border-b border-border py-3.5">
          <label className="flex cursor-pointer items-center gap-2.5">
            <input
              type="radio"
              name="worker-models"
              value="local"
              checked={mode === "local"}
              onChange={() => {
                signIn.cancel();
                setPickedMode("local");
              }}
              className="accent-primary"
            />
            <span className="font-semibold">Run on local endpoints</span>
            <span className="ml-auto text-[12px] text-muted-foreground">On your own hardware</span>
          </label>
          {mode === "local" && (
            <div className="mt-3 flex flex-col gap-3 pl-6">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="welcome-chat-endpoint" className="mb-1 block text-[12px] text-muted-foreground">
                    Local endpoint hosting <code className="font-mono text-foreground">rivet-1</code>
                  </label>
                  <input
                    id="welcome-chat-endpoint"
                    type="url"
                    value={chatEndpoint}
                    placeholder={DEFAULT_CHAT_ENDPOINT}
                    onChange={(e) => setChatInput(e.target.value)}
                    className="w-full rounded-[7px] border border-input bg-card px-2.5 py-2 font-mono text-[12px] text-foreground outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label htmlFor="welcome-embed-endpoint" className="mb-1 block text-[12px] text-muted-foreground">
                    Local endpoint hosting <code className="font-mono text-foreground">rh-embed-1</code>
                  </label>
                  <input
                    id="welcome-embed-endpoint"
                    type="url"
                    value={embedEndpoint}
                    placeholder={DEFAULT_EMBED_ENDPOINT}
                    onChange={(e) => setEmbedInput(e.target.value)}
                    className="w-full rounded-[7px] border border-input bg-card px-2.5 py-2 font-mono text-[12px] text-foreground outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2 text-[12.5px] text-muted-foreground">
                {configuredRoles.length > 0 && (
                  <p className="m-0">
                    Currently configured on this hub:{" "}
                    {configuredRoles.map((r) => `${r.name} (${r.modelLine})`).join(", ")}.
                  </p>
                )}
                <p className="m-0">
                  <code className="font-mono text-foreground">rh</code> reads local model endpoints from{" "}
                  <code className="font-mono text-foreground">~/.rivethub/config.yaml</code> and cannot save them from this screen yet. Add this block and restart{" "}
                  <code className="font-mono text-foreground">rh</code>:
                </p>
                <div className="flex items-start justify-between gap-2 rounded-lg border border-border bg-code px-3 py-2.5">
                  <pre className="m-0 overflow-x-auto font-mono text-[12px] leading-[1.5] text-foreground">{configSnippet}</pre>
                  <CopyButton text={configSnippet} />
                </div>
              </div>
            </div>
          )}
        </div>

        {!cloudOff && (
          <div className="border-b border-border py-3.5">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="radio"
                name="worker-models"
                value="cloud"
                disabled={waiting}
                checked={mode === "cloud"}
                onChange={() => setPickedMode("cloud")}
                className="accent-primary"
              />
              <span className="font-semibold">Connect RivetHub Cloud</span>
              <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap text-muted-foreground">
                <Dot color={signedInAs ? "var(--primary)" : "var(--muted-foreground)"} size={7} />
                {signedInAs ? "Signed in" : "Account & hosted preview"}
              </span>
            </label>
            <div className="mt-1.5 flex flex-col gap-2.5 pl-6">
              <p className="m-0 text-[13px] text-muted-foreground">
                Approve this node in your browser for signed cloud updates and hosted worker access when enabled. Your session text only leaves your machine when you point a worker at a remote endpoint.
              </p>
              {signedInAs && <p className="m-0 text-[13px] text-foreground">Signed in as {signedInAs}.</p>}
              {!signedInAs && mode === "cloud" && (
                <>
                  {!waiting && (
                    <div>
                      <Button size="sm" onClick={() => void signIn.start()}>
                        Sign in with RivetHub
                      </Button>
                    </div>
                  )}
                  <DeviceApproval state={signIn.state} />
                  {waiting && (
                    <div>
                      <Button size="sm" onClick={signIn.cancel}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {signIn.state.phase === "failed" && <ErrorNote error={signIn.state.error} />}

      {account.isSuccess && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted-foreground">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              role="switch"
              checked={reports}
              onChange={(e) => {
                setReportsChoice(e.target.checked);
                updateAccount.mutate({ crashReports: e.target.checked, usageCounts: e.target.checked });
              }}
              className="accent-primary"
            />
            <span>Send crash reports and anonymous usage counts (no session text)</span>
          </label>
          <Link to="/settings/$section" params={{ section: "account" }} onClick={markWelcomed}>
            More in Settings
          </Link>
        </div>
      )}

      <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <button
          type="button"
          className={linkBtnCls}
          onClick={() => {
            signIn.cancel();
            onBack();
          }}
        >
          ← Back
        </button>
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            className={linkBtnCls}
            onClick={() => {
              signIn.cancel();
              savePreferences();
              onNext();
            }}
          >
            Skip
          </button>
          <Button variant="primary" size="md" className="px-4 py-2 font-semibold" disabled={account.isPending || waiting} onClick={handleNext}>
            Next
          </Button>
        </div>
      </footer>
    </section>
  );
}

function BackfillStep({ hubOnly, onBack }: { hubOnly: boolean; onBack: () => void }) {
  const harnesses = useHarnesses();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ name: string; size: number } | null>(null);

  const candidates = backfillCandidates(harnesses.data ?? []);

  return (
    <section aria-labelledby="welcome-backfill-heading" className="flex flex-col">
      <div className="mb-4">
        <h1 id="welcome-backfill-heading" className="m-0 text-[24px] leading-[1.2] font-semibold tracking-[-0.025em]">
          Backfill past data
        </h1>
        <p className="m-0 mt-1 text-[13.5px] text-muted-foreground">
          {hubOnly
            ? "Receive a RivetHub share bundle now, or open Home and import anytime later."
            : "Import existing sessions from installed harnesses or receive a RivetHub share bundle."}
        </p>
      </div>

      {!hubOnly && (
        <>
          <div className="mb-2 font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
            From harnesses
          </div>
          <div className="mb-5 border-t border-border">
            {candidates.length > 0 ? (
              candidates.map((h) => {
                const state = tileState(h);
                const command = "rh capture backfill";
                return (
                  <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2.5">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                      <span className="font-semibold text-foreground">{h.name}</span>
                      <span className="text-[12.5px] text-muted-foreground">
                        {state === "connected" ? "Connected" : "Detected"}
                        {h.path ? ` · ${h.path}` : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="rounded bg-code px-2 py-0.5 font-mono text-[12px] text-foreground">{command}</code>
                      <CopyButton text={command} label="Copy" />
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-3 text-[13px] text-muted-foreground">
                <span>No harnesses detected yet. Run this command in a terminal once a harness is installed:</span>
                <div className="flex items-center gap-2">
                  <code className="rounded bg-code px-2 py-0.5 font-mono text-[12px] text-foreground">rh capture backfill</code>
                  <CopyButton text="rh capture backfill" label="Copy" />
                </div>
              </div>
            )}
            <p className="m-0 mt-2 text-[12px] text-muted-foreground">
              Backfill runs from the <code className="font-mono text-foreground">rh</code> CLI today. Add{" "}
              <code className="font-mono text-foreground">--dry-run</code> first to count sessions without importing.
            </p>
          </div>
        </>
      )}

      <div className="mb-2 font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
        From export
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-input bg-card px-3.5 py-3">
        <div>
          <div className="text-[13px] font-semibold text-foreground">Import a RivetHub bundle</div>
          <div className="text-[12px] text-muted-foreground">
            Receive a sanitized RivetHub share bundle in the app or inspect a bundle file for CLI import
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/receive"
            onClick={markWelcomed}
            className="inline-flex items-center justify-center rounded-lg border border-border bg-background px-3 py-1.5 text-[12.5px] font-medium text-foreground hover:bg-raised hover:no-underline"
          >
            Receive bundle
          </Link>
          <input
            ref={fileInputRef}
            type="file"
            aria-label="Choose bundle file"
            accept=".rhbundle,.tar,.gz,.tgz,.zip"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) setSelectedFile({ name: file.name, size: file.size });
            }}
          />
          <Button size="md" onClick={() => fileInputRef.current?.click()}>
            {selectedFile ? selectedFile.name : "Choose file"}
          </Button>
        </div>
      </div>

      {selectedFile && (
        <div role="status" className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-code px-3 py-2 text-[12.5px] text-muted-foreground">
          <span>
            Selected <strong className="font-medium text-foreground">{selectedFile.name}</strong> ({formatBytes(selectedFile.size)}). Import it from a terminal with{" "}
            <code className="font-mono text-foreground">rh memory ingest-bundle {selectedFile.name}</code>. For a share code, open{" "}
            <Link to="/receive" onClick={markWelcomed}>
              Receive
            </Link>
            .
          </span>
        </div>
      )}

      <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <button type="button" className={linkBtnCls} onClick={onBack}>
          ← Back
        </button>
        <Link
          to="/"
          onClick={markWelcomed}
          className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground hover:brightness-110 hover:no-underline"
        >
          Open Home
        </Link>
      </footer>
    </section>
  );
}
