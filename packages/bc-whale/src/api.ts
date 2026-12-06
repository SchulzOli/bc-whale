import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, resolveAltool } from "./altool.js";
import { type Ctx, connectionFor, open } from "./api-context.js";
import { cloud } from "./cloud.js";
import { forgetContainerTarget, saveTarget, type Target, USER_CONFIG } from "./config.js";
import * as dockerOps from "./docker.js";
import { exec, type Logger } from "./exec.js";
import { loadRepo } from "./repo.js";
import { outputDir, packageCacheDir } from "./symbols.js";

export * from "./api-context.js";
export * from "./api-fix.js";
export * from "./api-graph.js";
export * from "./api-hosts.js";
export * from "./api-lifecycle.js";
export * from "./api-profile.js";
export { validateLifecycle } from "./lifecycle.js";

// ---------------- info / doctor ----------------

export async function info(ctx: Ctx) {
  const { repo, cfg } = open(ctx);
  const cache = packageCacheDir(repo);
  const out = outputDir(repo);
  return {
    root: repo.root,
    discovery: repo.discovery,
    workspaceFile: repo.workspaceFile,
    buildOrder: repo.levels.map((lvl, i) => ({ level: i, projects: lvl.map((p) => p.app.name) })),
    projects: repo.projects.map((p) => ({
      name: p.app.name,
      id: p.app.id,
      publisher: p.app.publisher,
      version: p.app.version,
      application: p.app.application,
      runtime: p.app.runtime,
      path: p.relPath,
      isTest: p.isTest,
      dependsOn: p.localDependencies.map((d) => repo.projects.find((x) => x.app.id === d)?.app.name),
      externalDependencies: p.externalDependencies.map((d) => `${d.publisher} ${d.name} ${d.version}`),
      built: existsSync(join(out, `${p.app.publisher}_${p.app.name}_${p.app.version}.app`)),
    })),
    config: {
      country: cfg.country,
      analyzers: cfg.analyzers,
      ruleset: cfg.ruleset,
      customAnalyzers: cfg.customAnalyzers,
      failOn: cfg.failOn,
      nugetFeeds: cfg.nugetFeeds,
      defaultTarget: cfg.defaultTarget,
      sources: cfg.sources,
    },
    targets: Object.fromEntries(Object.entries(cfg.targets).map(([k, v]) => [k, v])),
    packageCache: { path: cache, packages: readdirSync(cache).filter((f) => f.endsWith(".app")).length },
    output: out,
  };
}

export async function doctor() {
  const checks: { check: string; ok: boolean; optional?: boolean; detail: string; fix?: string }[] = [];
  const add = (check: string, ok: boolean, detail: string, fix?: string, optional = false) =>
    checks.push({ check, ok, ...(optional ? { optional } : {}), detail, ...(ok ? {} : { fix }) });
  try {
    const t = await resolveAltool();
    const ok = compareVersions(t.version, "17.0") >= 0;
    add(
      "altool",
      ok,
      `${t.version} (${t.source}) ${t.path}`,
      "Update the AL Language extension (workspace compile, runtests, listtests need a current altool).",
    );
    if (compareVersions(t.version, "30.0") < 0)
      add(
        "altool features",
        false,
        `altool ${t.version} lacks runtests/listtests/downloadsymbols`,
        "Install AL extension >= 30 or 'dotnet tool update -g microsoft.dynamics.businesscentral.development.tools --prerelease'.",
      );
  } catch (e: any) {
    add("altool", false, e.message, "Install the AL Language extension for VS Code.");
  }
  const globalAl = await exec("al", ["--version"], { stream: false }).catch(() => undefined);
  if (globalAl?.exitCode === 0) {
    const v = globalAl.stdout.trim().split("+")[0];
    const current = (await resolveAltool().catch(() => undefined))?.version ?? v;
    add(
      "dotnet tool 'al'",
      compareVersions(v, current) >= 0,
      `${v}`,
      "Outdated global tool - update with 'dotnet tool update -g microsoft.dynamics.businesscentral.development.tools --prerelease' (bc-whale uses the newest altool anyway).",
      true,
    );
  }
  add("node", parseInt(process.versions.node, 10) >= 20, process.versions.node, "Install Node.js 20+.");
  const dockerV = await exec("docker", ["version", "--format", "{{.Server.Os}} {{.Server.Version}}"], { stream: false }).catch(() => undefined);
  add(
    "docker",
    dockerV?.exitCode === 0 && dockerV.stdout.includes("windows"),
    dockerV?.exitCode === 0 ? dockerV.stdout.trim() : "not available",
    "Install Docker (Windows containers) for local BC containers - or use cloud sandboxes.",
    true,
  );
  const az = await exec(process.platform === "win32" ? "az.cmd" : "az", ["account", "show", "--query", "user.name", "-o", "tsv"], { stream: false }).catch(
    () => undefined,
  );
  add(
    "azure cli",
    az?.exitCode === 0,
    az?.exitCode === 0 ? `signed in as ${az.stdout.trim()}` : "not signed in",
    "Run 'az login' to manage BC online environments.",
    true,
  );
  const git = await exec("git", ["--version"], { stream: false }).catch(() => undefined);
  add("git", git?.exitCode === 0, git?.stdout.trim() ?? "missing");
  add("user config", true, existsSync(USER_CONFIG) ? USER_CONFIG : `${USER_CONFIG} (not created yet)`);
  return { ok: checks.every((c) => c.ok || c.optional), checks };
}

// ---------------- targets ----------------

export function targetAdd(ctx: Ctx & { name: string; target: Target; scope?: "repo" | "user"; makeDefault?: boolean }) {
  const root = loadRepo(ctx.repo ?? process.cwd()).root;
  const file = saveTarget(ctx.scope ?? "user", root, ctx.name, ctx.target, ctx.makeDefault);
  return { saved: ctx.name, file };
}

export function targetRemove(ctx: Ctx & { name: string; scope?: "repo" | "user" }) {
  const root = loadRepo(ctx.repo ?? process.cwd()).root;
  return { removed: ctx.name, file: saveTarget(ctx.scope ?? "user", root, ctx.name, undefined) };
}

export async function targetCheck(ctx: Ctx & { target?: string }) {
  const { name, connection } = await connectionFor(ctx, ctx.target);
  return { target: name, summary: connection.summary, args: connection.args, credentialsProvided: Object.keys(connection.env) };
}

// ---------------- containers & cloud ----------------

export const containers = {
  list: () => dockerOps.listContainers(),
  create: async (o: dockerOps.CreateContainerOptions & { repo?: string; registerTarget?: boolean; makeDefault?: boolean }) => {
    const r = await dockerOps.createContainer(o);
    if (o.registerTarget ?? true) {
      const root = loadRepo(o.repo ?? process.cwd()).root;
      saveTarget("user", root, o.name, { type: "docker", container: o.name }, o.makeDefault);
    }
    return r;
  },
  wait: (name: string, log?: Logger) => dockerOps.waitForContainer(name, { log }).then(() => dockerOps.inspectContainer(name)),
  action: async (name: string, action: Parameters<typeof dockerOps.containerAction>[1]) => {
    const r = await dockerOps.containerAction(name, action);
    return action === "remove" ? { ...r, targetRemoved: forgetContainerTarget(name) } : r;
  },
  logs: dockerOps.containerLogs,
  installApps: dockerOps.installArtifactApps,
  installedApps: dockerOps.listInstalledApps,
  importLicense: dockerOps.importLicense,
  setCredential: async (name: string, username: string, password: string) => {
    await dockerOps.saveContainerCredential(name, { username, password });
    return { name, username, stored: true };
  },
  artifact: (spec: string, country?: string) => dockerOps.resolveArtifactUrl(spec, country),
};

export { cloud };
