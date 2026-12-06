import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseNotes } from "../scripts/release-notes.mjs";

function repository(version, changelog) {
  const root = mkdtempSync(join(tmpdir(), "bc-whale-release-"));
  mkdirSync(join(root, "packages", "whale"), { recursive: true });
  writeFileSync(join(root, "packages", "whale", "plugin.json"), JSON.stringify({ name: "whale", version }));
  writeFileSync(join(root, "packages", "whale", "CHANGELOG.md"), changelog);
  return root;
}

test("release notes are the changelog section of the tagged plugin version", () => {
  const root = repository("1.2.0", "# Changelog\r\n\r\n## 1.2.0\r\n\r\n- New thing.\r\n  Continued.\r\n\r\n## 1.1.0\r\n\r\n- Old thing.\r\n");
  try {
    assert.deepEqual(releaseNotes("whale-v1.2.0", root), { plugin: "whale", version: "1.2.0", prerelease: false, notes: "- New thing.\n  Continued." });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("release notes reject unknown tags, version mismatches and missing or empty changelog sections", () => {
  const root = repository("1.2.0", "# Changelog\n\n## 1.2.0\n\n## 1.1.0\n\n- Old thing.\n");
  try {
    assert.throws(() => releaseNotes("v1.2.0", root), /is not <whale\|bc-whale>-v<version>/);
    assert.throws(() => releaseNotes("other-v1.2.0", root), /is not/);
    assert.throws(() => releaseNotes("whale-v1.1.0", root), /does not match whale plugin version 1\.2\.0/);
    assert.throws(() => releaseNotes("whale-v1.2.0", root), /section 1\.2\.0 is empty/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const missing = repository("1.3.0", "# Changelog\n\n## 1.2.0\n\n- Thing.\n");
  try {
    assert.throws(() => releaseNotes("whale-v1.3.0", missing), /no section for 1\.3\.0/);
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});

test("the current plugin versions have release notes", () => {
  for (const plugin of ["whale", "bc-whale"]) {
    const { version } = JSON.parse(readFileSync(new URL(`../packages/${plugin}/plugin.json`, import.meta.url), "utf8"));
    assert.ok(releaseNotes(`${plugin}-v${version}`).notes.length > 0);
  }
});
