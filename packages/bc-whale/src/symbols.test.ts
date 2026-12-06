import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AlProject, RepoModel } from "./repo.js";
import { copySymbolsToProjects, lastLines, outputDir, packageCacheDir, readPackageManifests } from "./symbols.js";

function project(root: string, name: string): AlProject {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return {
    path,
    relPath: name,
    app: { id: `${name}-id`, name, publisher: "Contoso", version: "1.0.0.0" } as AlProject["app"],
    isTest: false,
    localDependencies: [],
    externalDependencies: [],
  };
}

test("lastLines keeps the tail of CRLF or LF output", () => {
  assert.equal(lastLines("a\r\nb\r\nc\r\n", 2), "b\nc");
  assert.equal(lastLines("\n one \n"), "one");
  assert.equal(lastLines(Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n")).split("\n").length, 15);
});

test("symbols and built apps are copied to every project except a project's own built app", () => {
  const root = mkdtempSync(join(tmpdir(), "bc-whale-symbols-"));
  try {
    const app = project(root, "App");
    const tests = project(root, "Test");
    const repo: RepoModel = { root, projects: [app, tests], levels: [[app], [tests]], discovery: "scan" };
    writeFileSync(join(packageCacheDir(repo), "Microsoft_Base Application_27.0.0.0.app"), "base");
    writeFileSync(join(packageCacheDir(repo), "notes.txt"), "ignored");
    writeFileSync(join(outputDir(repo), "Contoso_App_1.0.0.0.app"), "app");
    writeFileSync(join(outputDir(repo), "Contoso_Test_1.0.0.0.app"), "test");
    copySymbolsToProjects(repo, [app, tests]);
    assert.deepEqual(readdirSync(join(app.path, ".alpackages")).sort(), ["Contoso_Test_1.0.0.0.app", "Microsoft_Base Application_27.0.0.0.app"]);
    assert.deepEqual(readdirSync(join(tests.path, ".alpackages")).sort(), ["Contoso_App_1.0.0.0.app", "Microsoft_Base Application_27.0.0.0.app"]);
    assert.equal(readFileSync(join(tests.path, ".alpackages", "Contoso_App_1.0.0.0.app"), "utf8"), "app");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("package manifests come from the index while name, size and mtime match, and stale entries are dropped", async () => {
  assert.deepEqual(await readPackageManifests(join(tmpdir(), "bc-whale-missing-folder")), []);
  const folder = mkdtempSync(join(tmpdir(), "bc-whale-manifests-"));
  try {
    const file = join(folder, "Contoso_App_1.0.0.0.APP");
    writeFileSync(file, "package");
    const stat = statSync(file);
    const cached = { key: `${stat.size}-${stat.mtimeMs}`, file: "moved/elsewhere.app", id: "app-id", name: "App", publisher: "Contoso", version: "1.0.0.0" };
    writeFileSync(join(folder, ".bc-whale-index.json"), JSON.stringify({ "Contoso_App_1.0.0.0.APP": cached, "Deleted.app": { ...cached, id: "deleted" } }));
    assert.deepEqual(await readPackageManifests(folder), [{ ...cached, file }]);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(folder, ".bc-whale-index.json"), "utf8"))), ["Contoso_App_1.0.0.0.APP"]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
