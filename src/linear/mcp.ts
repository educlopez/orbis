import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEMO, demoLinear } from "../demo.ts";
import { KeychainOAuthProvider, moveCredentials, deleteCredentials, waitForAuthCode } from "./oauth.ts";

export const LINEAR_MCP_URL = new URL("https://mcp.linear.app/mcp");

export class NotConnectedError extends Error {
  constructor(readonly account: string) {
    super(`${account} is not connected`);
  }
}

export function openInBrowser(url: URL | string) {
  Bun.spawn(["open", url.toString()], { stdout: "ignore", stderr: "ignore" });
}

export type ConnectOptions = {
  /** Open the browser for OAuth when there are no valid tokens (default true). */
  interactive?: boolean;
  /** Called with the authorization URL, so a UI can show it in case the browser does not open. */
  onAuthUrl?: (url: string) => void;
  signal?: AbortSignal;
};

/**
 * Connect to Linear's MCP server as one account. With interactive on, a
 * missing or expired login opens the browser and waits for the callback;
 * later runs reuse the tokens saved in the Keychain. With it off, a missing
 * login throws NotConnectedError instead of opening anything.
 */
export async function connectLinear(account: string, opts: ConnectOptions = {}): Promise<Client> {
  if (DEMO) return { demoAccount: account, close: async () => {} } as unknown as Client;
  const interactive = opts.interactive ?? true;
  const provider = new KeychainOAuthProvider(account, (url) => {
    if (!interactive) return;
    opts.onAuthUrl?.(url.toString());
    openInBrowser(url);
  });
  const make = () => new StreamableHTTPClientTransport(LINEAR_MCP_URL, { authProvider: provider });
  const client = new Client({ name: "orbis", version: "0.2.4" });

  let transport = make();
  try {
    await client.connect(transport);
    return client;
  } catch (err) {
    if (!(err instanceof UnauthorizedError)) throw err;
    if (!interactive) throw new NotConnectedError(account);
  }
  const code = await waitForAuthCode({ signal: opts.signal });
  await transport.finishAuth(code);
  transport = make();
  await client.connect(transport);
  return client;
}

export type WhoAmI = {
  user: { name: string; email: string; displayName?: string };
  workspace: { name: string; url: string };
};

/** Account name for a workspace: the last part of its URL, e.g. "edu-design". */
export function accountNameFor(me: WhoAmI): string {
  const key = me.workspace.url.replace(/\/+$/, "").split("/").pop() ?? me.workspace.name;
  return key.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "linear";
}

/**
 * Log in to a Linear workspace not configured yet. The browser shows Linear's
 * consent page, where the user picks the workspace; the account is named after
 * it. Credentials are moved from a temporary Keychain item to the final name.
 */
export async function connectNewAccount(opts: ConnectOptions & { nameFor?: (me: WhoAmI) => string } = {}) {
  const temp = `pending-${Date.now()}`;
  let client: Client | undefined;
  try {
    client = await connectLinear(temp, { ...opts, interactive: true });
    const me = await callTool<WhoAmI>(client, "whoami");
    const name = opts.nameFor?.(me) ?? accountNameFor(me);
    await client.close();
    await moveCredentials(temp, name);
    return { name, me };
  } catch (err) {
    await client?.close().catch(() => {});
    await deleteCredentials(temp).catch(() => {});
    throw err;
  }
}

/** Call a Linear MCP tool and parse its JSON text result. */
export async function callTool<T = unknown>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (DEMO) return demoLinear((client as unknown as { demoAccount: string }).demoAccount, name, args) as T;
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text")?.text ?? "";
  if (res.isError) throw new Error(`Linear ${name}: ${text}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}
