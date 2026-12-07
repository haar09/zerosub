import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { paseoHome } from "./paths";

export interface ProviderSwitchTarget {
  provider: string;
  model?: string | null;
  modeId: string;
  thinkingOptionId?: string | null;
  text: string;
}

interface SwitchClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId?: string; features?: { providerSwitching?: boolean } } | null;
  switchAgentProvider(agentId: string, target: ProviderSwitchTarget): Promise<{ agent?: { provider: string } }>;
}

interface DaemonFiles {
  readDaemonInstance(home: string): Promise<{ listen?: string; serverId?: string } | null>;
  readLocalCredentialForTarget(home: string, endpoint: string): string | null;
}

interface HostClient {
  createLeanHostClient(endpoint: string, options: {
    clientId: string;
    clientType: "cli";
    localCredential: () => string | undefined;
    connectTimeoutMs: number;
    reconnect: { enabled: false };
  }): SwitchClient;
}

export type OpenProviderSwitcher = () => Promise<SwitchClient | null>;

/** The plugin API does not wrap provider switching yet. Use the running worker's own SDK and
 * published local daemon endpoint, with the same local credential lookup as the Paseo CLI. */
export const openProviderSwitcher: OpenProviderSwitcher = async () => {
  const worker = process.argv[1];
  if (!worker || !isAbsolute(worker)) return null;
  const hostRequire = createRequire(worker);
  let filesPath: string;
  let clientPath: string;
  try {
    filesPath = hostRequire.resolve("@getpaseo/server/daemon-files");
    clientPath = hostRequire.resolve("@getpaseo/client/node/lean");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
  const [files, sdk] = await Promise.all([
    import(pathToFileURL(filesPath).href) as Promise<DaemonFiles>,
    import(pathToFileURL(clientPath).href) as Promise<HostClient>,
  ]);
  const home = paseoHome();
  const instance = await files.readDaemonInstance(home);
  const endpoint = instance?.listen;
  if (!endpoint) throw new Error("Paseo has no published local daemon endpoint");
  const client = sdk.createLeanHostClient(endpoint, {
    clientId: `zerosub-switch-${randomUUID()}`,
    clientType: "cli",
    localCredential: () => files.readLocalCredentialForTarget(home, endpoint) ?? undefined,
    connectTimeoutMs: 3_500,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    const info = client.getLastServerInfoMessage();
    if (instance.serverId && info?.serverId !== instance.serverId) throw new Error("The local Paseo daemon changed");
    if (info?.features?.providerSwitching && typeof client.switchAgentProvider === "function") return client;
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  await client.close().catch(() => undefined);
  return null;
};
