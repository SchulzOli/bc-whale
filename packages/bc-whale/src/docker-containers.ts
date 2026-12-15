import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { release } from "node:os";
import { join } from "node:path";
import { USER_DIR } from "./config.js";
import { downloadArtifacts, resolveArtifactUrl } from "./docker-artifacts.js";
import { decodeClixml, exec, type Logger, silentLogger } from "./exec.js";
import { encryptWithKey, generatePassword, protectSecret, unprotectSecret } from "./secrets.js";

export const DEFAULT_IMAGE_REPO = "mcr.microsoft.com/businesscentral";

export interface ContainerInfo {
  name: string;
  status: string;
  running: boolean;
  healthy?: string;
  /** Docker State.StartedAt of the current run (RFC 3339). */
  startedAt?: string;
  ip?: string;
  image: string;
  bcVersion?: string;
  country?: string;
  artifactUrl?: string;
  auth?: string;
  useSSL: boolean;
  username?: string;
  managedByBcWhale: boolean;
}

export async function docker(args: string[], log: Logger = silentLogger, stream = false, signal?: AbortSignal) {
  const r = await exec("docker", args, { log, stream, signal });
  if (r.terminationError) throw new Error(r.terminationError);
  signal?.throwIfAborted();
  if (r.exitCode !== 0) throw new Error(`docker ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export async function inspectContainer(name: string, signal?: AbortSignal): Promise<ContainerInfo> {
  const raw = JSON.parse(await docker(["inspect", name], silentLogger, false, signal))[0];
  const env: Record<string, string> = {};
  for (const e of raw.Config?.Env ?? []) {
    const i = e.indexOf("=");
    env[e.slice(0, i).toLowerCase()] = e.slice(i + 1);
  }
  const nets = raw.NetworkSettings?.Networks ?? {};
  const ip = Object.values<any>(nets)
    .map((n) => n.IPAddress)
    .find((x) => x) as string | undefined;
  const labels = raw.Config?.Labels ?? {};
  return {
    name: String(raw.Name).replace(/^\//, ""),
    status: raw.State?.Status,
    running: !!raw.State?.Running,
    healthy: raw.State?.Health?.Status,
    startedAt: raw.State?.StartedAt && !String(raw.State.StartedAt).startsWith("0001-") ? raw.State.StartedAt : undefined,
    ip,
    image: raw.Config?.Image,
    bcVersion: labels.version ?? env.artifacturl?.match(/\/(\d+\.\d+\.\d+\.\d+)\//)?.[1],
    country: labels.country ?? env.artifacturl?.match(/\/\d+\.\d+\.\d+\.\d+\/([a-z0-9]{2})(?:[/?]|$)/i)?.[1],
    artifactUrl: env.artifacturl,
    auth: env.auth ?? "NavUserPassword",
    useSSL: (env.usessl ?? "N").toUpperCase() === "Y",
    username: env.username,
    managedByBcWhale: labels["bc-whale"] === "1",
  };
}

export async function listContainers(): Promise<ContainerInfo[]> {
  // BcContainerHelper containers carry label "nav", bc-whale containers "bc-whale=1".
  const names = new Set<string>();
  for (const label of ["nav", "bc-whale=1"]) {
    for (const n of (await docker(["ps", "-a", "--filter", `label=${label}`, "--format", "{{.Names}}"])).split(/\r?\n/)) if (n) names.add(n);
  }
  return Promise.all([...names].map((name) => inspectContainer(name)));
}

// ---------- credentials ----------

function containerDir(name: string) {
  return join(USER_DIR, "containers", name);
}

export interface ContainerCredential {
  username: string;
  password: string;
}

export async function saveContainerCredential(name: string, cred: ContainerCredential) {
  const dir = containerDir(name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "credential.json"), JSON.stringify({ username: cred.username, password: await protectSecret(cred.password) }, null, 2));
}

export async function loadContainerCredential(name: string, signal?: AbortSignal): Promise<ContainerCredential | undefined> {
  const f = join(containerDir(name), "credential.json");
  if (!existsSync(f)) return undefined;
  const raw = JSON.parse(readFileSync(f, "utf8"));
  return { username: raw.username, password: await unprotectSecret(raw.password, signal) };
}

// ---------- lifecycle ----------

export interface CreateContainerOptions {
  name: string;
  artifact: string;
  country?: string;
  username?: string;
  password?: string;
  auth?: "NavUserPassword" | "Windows";
  memory?: string;
  image?: string;
  isolation?: "process" | "hyperv";
  licenseFile?: string;
  publishPorts?: boolean;
  artifactCache?: string;
  replace?: boolean;
  wait?: boolean;
  timeoutMinutes?: number;
  log?: Logger;
}

/** Pick the generic image tag that matches the host OS build. */
export function defaultImage(): { image: string; isolation: "process" | "hyperv" } {
  const build = parseInt(release().split(".")[2] ?? "0", 10);
  if (process.platform !== "win32") return { image: `${DEFAULT_IMAGE_REPO}:ltsc2022`, isolation: "hyperv" };
  if (build >= 26100) return { image: `${DEFAULT_IMAGE_REPO}:ltsc2025`, isolation: "process" };
  if (build >= 20348) return { image: `${DEFAULT_IMAGE_REPO}:ltsc2022`, isolation: "process" };
  return { image: `${DEFAULT_IMAGE_REPO}:ltsc2022`, isolation: "hyperv" };
}

export async function createContainer(o: CreateContainerOptions) {
  const log = o.log ?? silentLogger;
  if (!/^[a-z][a-z0-9-]{1,14}$/i.test(o.name))
    throw new Error("Container name must be 2-15 chars, letters/digits/hyphen, starting with a letter (NetBIOS limit).");
  const art = await resolveArtifactUrl(o.artifact, o.country ?? "w1");
  log(`Artifact: ${art.url}`);
  const existing = await exec("docker", ["inspect", o.name], { stream: false });
  if (existing.exitCode === 0) {
    if (!o.replace) throw new Error(`Container '${o.name}' already exists. Use replace to recreate it.`);
    log(`Removing existing container ${o.name}`);
    await docker(["rm", "-f", o.name]);
  }
  const def = defaultImage();
  const image = o.image ?? def.image;
  const isolation = o.isolation ?? def.isolation;
  const auth = o.auth ?? "NavUserPassword";
  const username = o.username ?? "admin";
  const password = o.password ?? generatePassword();

  const dir = containerDir(o.name);
  const myDir = join(dir, "my");
  rmSync(myDir, { recursive: true, force: true });
  mkdirSync(myDir, { recursive: true });
  // The generic image decrypts securePassword with this key and deletes the key file afterwards.
  const key = randomBytes(32);
  // SetupVariables.ps1 reads it with Get-Content and casts to byte[] -> one decimal byte per line.
  writeFileSync(join(myDir, "aes.key"), `${Array.from(key).join("\r\n")}\r\n`);
  const securePassword = await encryptWithKey(password, key);

  const cache = o.artifactCache ?? (process.platform === "win32" ? "C:\\bcartifacts.cache" : undefined);
  if (cache) {
    mkdirSync(cache, { recursive: true });
    await downloadArtifacts(art.url, cache, log);
  }

  const args = [
    "run",
    "-d",
    "--name",
    o.name,
    "--hostname",
    o.name,
    "--isolation",
    isolation,
    "--memory",
    o.memory ?? "8G",
    "--restart",
    "unless-stopped",
    "--label",
    "bc-whale=1",
    "-v",
    `${myDir}:c:\\run\\my`,
    "-e",
    "accept_eula=Y",
    "-e",
    "accept_outdated=Y",
    "-e",
    `artifactUrl=${art.url}`,
    "-e",
    `auth=${auth}`,
    "-e",
    `username=${username}`,
    "-e",
    `securePassword=${securePassword}`,
    "-e",
    "passwordKeyFile=c:\\run\\my\\aes.key",
    "-e",
    "removePasswordKeyFile=Y",
    "-e",
    "useSSL=N",
    "-e",
    "enableApiServices=Y",
    "-e",
    "ExitOnError=N",
  ];
  if (art.type === "sandbox") args.push("-e", "isBcSandbox=Y");
  if (cache) args.push("-v", `${cache}:c:\\dl`);
  if (o.licenseFile) {
    const lic = join(myDir, `license${o.licenseFile.toLowerCase().endsWith(".flf") ? ".flf" : ".bclicense"}`);
    writeFileSync(lic, readFileSync(o.licenseFile));
    args.push("-e", `licenseFile=c:\\run\\my\\${lic.split(/[\\/]/).pop()}`);
  }
  if (o.publishPorts) args.push("-p", "80:80", "-p", "7048:7048", "-p", "7049:7049", "-p", "7085:7085", "-p", "7086:7086");
  args.push(image);

  await saveContainerCredential(o.name, { username, password });
  log(`Starting container ${o.name} (${image}, ${isolation})`);
  await docker(args);
  const result = { name: o.name, artifactUrl: art.url, version: art.version, country: art.country, image, username, auth };
  if (o.wait === false) return { ...result, ready: false };
  await waitForContainer(o.name, { timeoutMinutes: o.timeoutMinutes ?? 60, log });
  const info = await inspectContainer(o.name);
  return { ...result, ready: true, ip: info.ip, webClient: `http://${info.ip}/BC/` };
}

/**
 * Ready = the current run (logs since State.StartedAt, so lines of earlier runs never count) printed
 * "Ready for connections!" and, when the image has a healthcheck, Docker reports it healthy.
 */
export function containerReady(lines: string[], health: string | undefined): boolean {
  return lines.some((l) => l.includes("Ready for connections!")) && (health === undefined || health === "healthy");
}

/** Dev endpoint of a container, as altool reaches it (SSL: certificate name via hosts entry; plain HTTP: IP). */
export function devEndpointUrl(info: Pick<ContainerInfo, "name" | "ip" | "useSSL">): string {
  return `${info.useSSL ? `https://${info.name}` : `http://${info.ip}`}:7049/BC/dev/metadata`;
}

/**
 * True when the server answers HTTP at all (any status, 401 included). After "Ready for connections!" the service tier
 * can still load app metadata for minutes; requests then hang and altool fails with "Handshake was canceled".
 * Sends no credentials; the certificate is not checked because only reachability is probed.
 */
export function endpointResponds(url: string, timeoutMs = 15_000): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const request = url.startsWith("https:") ? httpsRequest : httpRequest;
    const req = request(url, { method: "GET", timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      res.resume();
      resolveProbe(true);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolveProbe(false));
    req.end();
  });
}

/**
 * Windows-auth containers answer "401 Negotiate" without credentials both when ready and while the service tier still
 * refuses logins, so only an authenticated request tells them apart: true when the current Windows user gets HTTP 200.
 * The URL is passed by environment, never inside the script.
 */
export async function windowsAuthResponds(url: string, timeoutMs = 60_000): Promise<boolean> {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  const script = [
    // A script block callback runs on a .NET worker thread without a runspace and fails; use a compiled one.
    "Add-Type -TypeDefinition 'public static class BcWhaleProbeTrust { public static bool Accept(object s, System.Security.Cryptography.X509Certificates.X509Certificate c, System.Security.Cryptography.X509Certificates.X509Chain ch, System.Net.Security.SslPolicyErrors e) { return true; } }'",
    "[Net.ServicePointManager]::ServerCertificateValidationCallback = [Delegate]::CreateDelegate([Net.Security.RemoteCertificateValidationCallback], [BcWhaleProbeTrust].GetMethod('Accept'))",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
    `try { $r = Invoke-WebRequest -UseBasicParsing -UseDefaultCredentials -Uri $env:BC_WHALE_PROBE_URL -TimeoutSec ${seconds}; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }`,
  ].join("; ");
  const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    stream: false,
    env: { ...process.env, BC_WHALE_PROBE_URL: url },
    timeoutMs: timeoutMs + 15_000,
  });
  return r.exitCode === 0;
}

/** The readiness probe for a container: authenticated for Windows auth on Windows hosts, reachability otherwise. */
export function readinessProbe(info: Pick<ContainerInfo, "auth">, platform: NodeJS.Platform = process.platform): (url: string) => Promise<boolean> {
  return platform === "win32" && (info.auth ?? "").toLowerCase() === "windows" ? (url) => windowsAuthResponds(url) : (url) => endpointResponds(url);
}

export async function waitForContainer(name: string, o: { timeoutMinutes?: number; log?: Logger; probe?: (url: string) => Promise<boolean> } = {}) {
  const log = o.log ?? silentLogger;
  const deadline = Date.now() + (o.timeoutMinutes ?? 60) * 60_000;
  let printed = 0;
  let waitingForEndpoint = false;
  for (;;) {
    const info = await inspectContainer(name);
    const logs = await exec("docker", ["logs", ...(info.startedAt ? ["--since", info.startedAt] : []), name], { stream: false });
    const lines = (logs.stdout + logs.stderr).split(/\r?\n/).filter((l) => l.trim());
    for (const l of lines.slice(printed)) log(`[${name}] ${l}`);
    printed = lines.length;
    if (containerReady(lines, info.healthy)) {
      const url = devEndpointUrl(info);
      if (await (o.probe ?? readinessProbe(info))(url)) return info;
      if (!waitingForEndpoint) log(`[${name}] Ready for connections, waiting for the dev endpoint ${url} to accept requests...`);
      waitingForEndpoint = true;
    }
    const fatal = lines.find((l) => /^ERROR|Initializing\.\.\. failed|Exception/i.test(l.trim()));
    const scriptError = lines.findIndex((l) => /^at .*C:\\Run\\\w+\.ps1: line \d+/i.test(l.trim()));
    if (scriptError > 0) throw new Error(`Container ${name} setup failed: ${lines.slice(Math.max(0, scriptError - 3), scriptError + 1).join(" | ")}`);
    if (!info.running) throw new Error(`Container ${name} stopped during setup. ${fatal ?? ""}`);
    if (Date.now() > deadline)
      throw new Error(
        waitingForEndpoint
          ? `Timeout waiting for the dev endpoint of container ${name}: the container is ready but the server does not accept requests (no answer, or logins refused).`
          : `Timeout waiting for container ${name} to become ready (health: ${info.healthy ?? "none"}).`,
      );
    await new Promise((r) => setTimeout(r, 5000));
  }
}

export async function containerAction(name: string, action: "start" | "stop" | "restart" | "remove") {
  if (action === "remove") {
    await docker(["rm", "-f", name]);
    rmSync(containerDir(name), { recursive: true, force: true });
    return { name, removed: true };
  }
  await docker([action, name]);
  return { name, action };
}

export async function containerLogs(name: string, tail = 200) {
  const r = await exec("docker", ["logs", "--tail", String(tail), name], { stream: false });
  return (r.stdout + r.stderr).trim();
}

/** The message of a PowerShell error record: the lines before its (console-wrapped) position block "At C:\\...". */
export function powershellErrorSummary(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const at = lines.findIndex((l) => /^At (line:\d|[A-Za-z]:\\|\S+\.ps1)/.test(l));
  return (at > 0 ? lines.slice(0, at) : lines.slice(-5)).slice(0, 5).join(" | ");
}

/** Run a PowerShell script inside the container with the NAV/BC management cmdlets loaded. */
export async function invokeInContainer(name: string, script: string, log: Logger = silentLogger) {
  const prelude =
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';" +
    // prompt.ps1 is the image's own module loader and knows every BC version's admin module layout.
    ". 'c:\\run\\prompt.ps1' -silent *> $null;";
  const encoded = Buffer.from(prelude + script, "utf16le").toString("base64");
  const r = await exec("docker", ["exec", name, "powershell", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", encoded], {
    log,
    stream: true,
  });
  if (r.exitCode !== 0) throw new Error(`Script in container ${name} failed: ${powershellErrorSummary(decodeClixml(r.stderr || r.stdout))}`);
  return r.stdout;
}
