import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 10_000;

/** rh writes 32 random bytes as unpadded base64url; anything else, whitespace and CR/LF included, isn't a token. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]+$/;

const TokenPath = z.object({ path: z.string().min(1) });
const LoginCode = z.object({ code: z.string().min(1) });

export type RunRh = (
  file: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean },
) => Promise<{ stdout: string }>;

const defaultRun: RunRh = (file, args, opts) => execFileAsync(file, [...args], opts);

export interface MintOptions {
  /** The rh binary: the bundled one in a packaged app, `rh` on PATH in development. */
  rh: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  run?: RunRh;
  /**
   * How the request is sent. A packaged app passes Electron's `net.fetch`, which trusts what the window
   * trusts (the system and user certificate stores), so a node serving HTTPS from a private authority
   * signs in the same way it loads. Node's own `fetch` knows only its bundled roots.
   */
  fetch?: typeof fetch;
}

/**
 * Mints a single-use login code (local-auth contract, section 2 Electron):
 * on Unix, ask `rh auth token-path --json` where `local-owner.token` lives and
 * verify it is a regular 0600 file before reading; on Windows, ask `rh auth token`
 * so the runtime validates the owner and Windows DACL on the same file handle it reads.
 * Then `POST /api/auth/login-codes` with it as a Bearer. The token stays in main;
 * only the code leaves. Null when anything fails, so the caller falls back to the
 * node URL or tells the person.
 */
export async function mintLoginCode(origin: string, options: MintOptions): Promise<string | null> {
  try {
    const platform = options.platform ?? process.platform;
    const token =
      platform === "win32"
        ? await readOwnerTokenFromRuntime(options)
        : await readOwnerTokenFromPath(options);
    const response = await (options.fetch ?? fetch)(new URL("/api/auth/login-codes", origin).href, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("refused");
    return LoginCode.parse(await response.json()).code;
  } catch {
    // Fixed text on purpose: an error from fetch can quote the Authorization value.
    console.error("RivetHub: couldn't mint a login code");
    return null;
  }
}

async function readOwnerTokenFromRuntime(options: MintOptions): Promise<string> {
  const run = options.run ?? defaultRun;
  const { stdout } = await run(options.rh, ["auth", "token"], {
    env: options.env ?? process.env,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
  const token = stdout.trim();
  if (!TOKEN_FORMAT.test(token)) throw new Error("rh auth token didn't print a base64url token");
  return token;
}

async function readOwnerTokenFromPath(options: MintOptions): Promise<string> {
  const run = options.run ?? defaultRun;
  const { stdout } = await run(options.rh, ["auth", "token-path", "--json"], {
    env: options.env ?? process.env,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
  return readOwnerToken(TokenPath.parse(JSON.parse(stdout)).path);
}

/** The token file must be a regular file, not a link, that only its owner can touch. */
async function readOwnerToken(file: string): Promise<string> {
  const info = await lstat(file);
  if (!info.isFile() || (info.mode & 0o077) !== 0) {
    throw new Error("the owner token file must be a regular file with mode 0600");
  }
  const token = (await readFile(file, "utf8")).trim();
  if (!TOKEN_FORMAT.test(token)) throw new Error("the owner token file doesn't hold a base64url token");
  return token;
}

/** Where the window goes: `/login#code=…` when a code was minted (the fragment never reaches a server log), else the node URL. */
export function signedInUrl(nodeUrl: URL, code: string | null): string {
  if (code === null) return nodeUrl.href;
  const login = new URL("/login", nodeUrl.origin);
  login.hash = `code=${encodeURIComponent(code)}`;
  return login.href;
}
