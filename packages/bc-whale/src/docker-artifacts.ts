import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { exec, type Logger, silentLogger } from "./exec.js";

export const ARTIFACTS_CDN = "https://bcartifacts-exdbf9fwegejdqak.b02.azurefd.net";

export interface ArtifactSpec {
  type: "sandbox" | "onprem";
  version: string; // "latest", "29", "29.1", or full version
  country: string;
}

/** Accepts "sandbox/29/de", "onprem/latest/w1", AL-Go style "/(asterisk)/latest", "29.0.54011.55816/de" or a full URL. */
export function parseArtifactSpec(spec: string, defaultCountry = "w1"): ArtifactSpec | { url: string } {
  if (/^https?:\/\//i.test(spec)) return { url: spec };
  const parts = spec
    .replace(/^\/+/, "")
    .split("/")
    .map((p) => p.trim());
  let type: "sandbox" | "onprem" = "sandbox";
  if (parts[0] === "sandbox" || parts[0] === "onprem") type = parts.shift() as "sandbox" | "onprem";
  else if (parts[0] === "" || parts[0] === "*") parts.shift();
  const version = parts[0] && parts[0] !== "*" ? parts[0] : "latest";
  const country = parts[1] && parts[1] !== "*" && parts[1] !== "" ? parts[1] : defaultCountry;
  return { type, version, country };
}

export async function resolveArtifactUrl(spec: string, defaultCountry = "w1"): Promise<{ url: string; version: string; country: string; type: string }> {
  const parsed = parseArtifactSpec(spec, defaultCountry);
  if ("url" in parsed) {
    const m = /\/(sandbox|onprem)\/([\d.]+)\/(\w+)/i.exec(parsed.url);
    return { url: parsed.url, version: m?.[2] ?? "?", country: m?.[3] ?? "?", type: m?.[1] ?? "?" };
  }
  const index = await fetchJson<{ Version: string }[]>(`${ARTIFACTS_CDN}/${parsed.type}/indexes/${parsed.country}.json`);
  const versions = index.map((x) => x.Version);
  let match: string | undefined;
  if (parsed.version === "latest") match = versions.sort(cmp).at(-1);
  else if (/^\d+(\.\d+){3}$/.test(parsed.version)) match = versions.find((v) => v === parsed.version);
  else
    match = versions
      .filter((v) => v === parsed.version || v.startsWith(`${parsed.version}.`))
      .sort(cmp)
      .at(-1);
  if (!match) throw new Error(`No ${parsed.type} artifact '${parsed.version}' for country '${parsed.country}'.`);
  return { url: `${ARTIFACTS_CDN}/${parsed.type}/${match}/${parsed.country}`, version: match, country: parsed.country, type: parsed.type };
}

function cmp(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 4; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return (await res.json()) as T;
}

/** Download + extract one artifact into <cache>/<url path>, atomically (the image skips existing folders). */
async function ensureArtifact(url: string, cache: string, log: Logger): Promise<string> {
  const u = new URL(url);
  const dest = join(cache, ...decodeURIComponent(u.pathname).split("/").filter(Boolean));
  if (existsSync(join(dest, "manifest.json"))) {
    log(`Artifact cached: ${dest}`);
    return dest;
  }
  rmSync(dest, { recursive: true, force: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  const zip = `${tmp}.zip`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  log(`Downloading ${u.pathname}`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let received = 0;
  let lastPct = -10;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      const pct = total ? Math.floor((received / total) * 100) : 0;
      if (total && pct >= lastPct + 10) {
        lastPct = pct;
        log(`  ${pct}% of ${(total / 1048576).toFixed(0)} MB`);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as any), counter, createWriteStream(zip));
  log(`Extracting ${u.pathname}`);
  const r = await exec("tar", ["-xf", zip, "-C", tmp], { stream: false });
  rmSync(zip, { force: true });
  if (r.exitCode !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`Extracting ${url} failed: ${(r.stderr || r.stdout).trim().slice(-500)}`);
  }
  renameSync(tmp, dest);
  return dest;
}

/**
 * Download application + platform artifacts on the host into the shared cache that is mounted as c:\dl,
 * mirroring the image's Download-Artifacts logic (manifest redirects, platformUrl).
 */
export async function downloadArtifacts(artifactUrl: string, cache: string, log: Logger = silentLogger) {
  let url = artifactUrl;
  let appPath: string;
  let manifest: any;
  for (;;) {
    appPath = await ensureArtifact(url, cache, log);
    manifest = JSON.parse(readFileSync(join(appPath, "manifest.json"), "utf8").replace(/^\uFEFF/, ""));
    if (!manifest.applicationUrl) break;
    const u = new URL(url);
    url = /^https:\/\//.test(manifest.applicationUrl) ? manifest.applicationUrl : `https://${u.host}/${manifest.applicationUrl}${u.search}`;
  }
  const u = new URL(url);
  let platformUrl: string = manifest.platformUrl ?? `${u.pathname.slice(0, u.pathname.lastIndexOf("/"))}/platform`.replace(/^\//, "");
  if (!/^https:\/\//.test(platformUrl)) platformUrl = `https://${u.host}/${platformUrl}${u.search}`;
  const platformPath = await ensureArtifact(platformUrl, cache, log);
  return { appPath, platformPath };
}
