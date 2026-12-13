import { secrets } from "bun";
import { DEMO } from "../demo.ts";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

const SERVICE = "orbis-linear-oauth";
export const CALLBACK_PORT = 47831;
export const REDIRECT_URL = `http://127.0.0.1:${CALLBACK_PORT}/callback`;

type Stored = {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
};

/**
 * OAuth state for one Linear account, kept in the macOS Keychain as a single
 * JSON item (service "orbis-linear-oauth", name = account name).
 */
export class KeychainOAuthProvider implements OAuthClientProvider {
  private cache: Stored | undefined;

  constructor(
    readonly account: string,
    private readonly openUrl: (url: URL) => void | Promise<void>,
  ) {}

  private async load(): Promise<Stored> {
    if (this.cache) return this.cache;
    const raw = await secrets.get({ service: SERVICE, name: this.account });
    this.cache = raw ? (JSON.parse(raw) as Stored) : {};
    return this.cache;
  }

  private async save(patch: Partial<Stored>): Promise<void> {
    const next = { ...(await this.load()), ...patch };
    this.cache = next;
    await secrets.set({ service: SERVICE, name: this.account, value: JSON.stringify(next) });
  }

  get redirectUrl(): string {
    return REDIRECT_URL;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "orbis",
      redirect_uris: [REDIRECT_URL],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  async clientInformation() {
    return (await this.load()).client;
  }

  async saveClientInformation(client: OAuthClientInformationMixed) {
    await this.save({ client });
  }

  async tokens() {
    return (await this.load()).tokens;
  }

  async saveTokens(tokens: OAuthTokens) {
    await this.save({ tokens });
  }

  async redirectToAuthorization(url: URL) {
    await this.openUrl(url);
  }

  async saveCodeVerifier(verifier: string) {
    await this.save({ verifier });
  }

  async codeVerifier() {
    const v = (await this.load()).verifier;
    if (!v) throw new Error(`orbis: no PKCE verifier saved for account ${this.account}`);
    return v;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (scope === "all") {
      this.cache = {};
      await secrets.delete({ service: SERVICE, name: this.account });
    } else if (scope === "client") await this.save({ client: undefined });
    else if (scope === "tokens") await this.save({ tokens: undefined });
    else if (scope === "verifier") await this.save({ verifier: undefined });
  }
}

export async function hasCredentials(account: string): Promise<boolean> {
  if (DEMO) return true;
  const raw = await secrets.get({ service: SERVICE, name: account });
  return !!raw && !!(JSON.parse(raw) as Stored).tokens;
}

export async function deleteCredentials(account: string): Promise<void> {
  if (DEMO) return;
  await secrets.delete({ service: SERVICE, name: account });
}

/** Re-key one account's Keychain item, e.g. from a temporary name to its final one. */
export async function moveCredentials(from: string, to: string): Promise<void> {
  if (DEMO) return;
  if (from === to) return;
  const raw = await secrets.get({ service: SERVICE, name: from });
  if (!raw) throw new Error(`orbis: no credentials saved for ${from}`);
  await secrets.set({ service: SERVICE, name: to, value: raw });
  await secrets.delete({ service: SERVICE, name: from });
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>orbis</title>` +
  `<body style="font:16px system-ui;background:#0b0d12;color:#e5e7eb;display:grid;place-items:center;height:100vh;margin:0">` +
  `<div style="text-align:center"><h1 style="font-weight:600">${title}</h1><p style="color:#9ca3af">${body}</p></div>`;

/** Wait for the browser to come back to the local callback with ?code=. */
export function waitForAuthCode(opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  return new Promise((resolve, reject) => {
    let server: ReturnType<typeof Bun.serve>;
    const stop = () => setTimeout(() => server?.stop(true), 100);
    const timer = setTimeout(() => {
      stop();
      reject(new Error("timed out waiting for Linear authorization"));
    }, timeoutMs);
    opts.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      stop();
      reject(new Error("cancelled"));
    });
    try {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: CALLBACK_PORT,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname !== "/callback") return new Response("Not found", { status: 404 });
          const code = url.searchParams.get("code");
          const error = url.searchParams.get("error");
          clearTimeout(timer);
          stop();
          const html = { headers: { "content-type": "text/html; charset=utf-8" } };
          if (code) {
            resolve(code);
            return new Response(PAGE("Linear connected", "You can close this tab and go back to orbis."), html);
          }
          reject(new Error(`Linear authorization failed: ${error ?? "no code"}`));
          return new Response(PAGE("Authorization failed", error ?? "no code"), { ...html, status: 400 });
        },
      });
    } catch (err) {
      clearTimeout(timer);
      reject(new Error(`port ${CALLBACK_PORT} is busy (another orbis login open?): ${(err as Error).message}`));
    }
  });
}
