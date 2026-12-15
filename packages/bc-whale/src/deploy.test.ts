import assert from "node:assert/strict";
import { test } from "node:test";
import { failureReason, installedVersionWarnings, isEmptyFailedRun, publishPreflight, unchangedApps } from "./deploy.js";
import type { AlProject } from "./repo.js";

const project = (id: string, name: string, version: string, application = "29.1.0.0") => ({ app: { id, name, version, application } }) as unknown as AlProject;
const main = project("aaaaaaaa-0000-0000-0000-000000000001", "Main", "29.1.0.0");
const tests = project("aaaaaaaa-0000-0000-0000-000000000002", "Main Tests", "29.1.0.0");

test("an app needing a newer application than the target platform is blocked before publishing", () => {
  const r = publishPreflight([main], new Set([main.app.id]), { bcVersion: "29.0.54011.55816" });
  assert.equal(r.blockers.length, 1);
  assert.match(r.blockers[0], /requires application 29\.1\.0\.0.*BC 29\.0\.54011\.55816/);
  assert.deepEqual(publishPreflight([main], new Set([main.app.id]), { bcVersion: "29.1.57326.59467" }).blockers, []);
});

test("an installed newer dependency is skipped, an installed newer selected app is blocked", () => {
  const installed = [{ AppId: main.app.id.toUpperCase(), Version: "29.1.769.0", IsInstalled: true }];
  const onlyTests = publishPreflight([main, tests], new Set([tests.app.id]), { bcVersion: "29.1.57326.59467", installed });
  assert.deepEqual(onlyTests, { blockers: [], skipped: [{ name: "Main", version: "29.1.0.0", installed: "29.1.769.0" }] });
  const both = publishPreflight([main, tests], new Set([main.app.id, tests.app.id]), { installed });
  assert.equal(both.blockers.length, 1);
  assert.match(both.blockers[0], /Main 29\.1\.769\.0 is installed, newer than the built 29\.1\.0\.0/);
  // Same or older installed versions, and uninstalled ones, are normal upgrades.
  const older = [{ AppId: main.app.id, Version: "29.1.0.0", IsInstalled: true }];
  assert.deepEqual(publishPreflight([main], new Set([main.app.id]), { installed: older }), { blockers: [], skipped: [] });
  const notInstalled = [{ AppId: main.app.id, Version: "30.0.0.0", IsInstalled: false }];
  assert.deepEqual(publishPreflight([main], new Set([main.app.id]), { installed: notInstalled }), { blockers: [], skipped: [] });
});

test("tests warn when the target runs another version of an in-repo app than the local source", () => {
  const installed = [
    { AppId: main.app.id, Version: "29.1.769.0", IsInstalled: true },
    { AppId: tests.app.id, Version: "29.1.0.0", IsInstalled: true },
  ];
  assert.deepEqual(installedVersionWarnings([main, tests], installed), [
    "Main: target runs 29.1.769.0, local source is 29.1.0.0. Tests exercise the installed version.",
  ]);
  assert.match(installedVersionWarnings([tests], [])[0], /not installed/);
});

test("an app is skipped only when installed and byte-identical to the last publish to this target", () => {
  const installed = [{ AppId: main.app.id, Version: "29.1.0.0", IsInstalled: true }];
  const state = { [main.app.id]: { version: "29.1.0.0", sha256: "abc" } };
  const same = () => "abc";
  assert.deepEqual(unchangedApps([main, tests], installed, state, same), [main]);
  // A rebuilt file, a missing record, another installed version or an uninstalled app all publish again.
  assert.deepEqual(
    unchangedApps([main], installed, state, () => "other"),
    [],
  );
  assert.deepEqual(unchangedApps([main], installed, {}, same), []);
  assert.deepEqual(unchangedApps([main], [{ ...installed[0], Version: "29.0.0.0" }], state, same), []);
  assert.deepEqual(unchangedApps([main], [{ ...installed[0], IsInstalled: false }], state, same), []);
  assert.deepEqual(
    unchangedApps([main], installed, state, () => undefined),
    [],
  );
});

test("only a failed runtests call without any method outcome counts toward the connection stop", () => {
  const none = { passed: 0, failed: 0, skipped: 0 };
  assert.equal(isEmptyFailedRun(1, none), true);
  assert.equal(isEmptyFailedRun(3221225794, none), true);
  // Real test failures and successful empty calls never stop the run early.
  assert.equal(isEmptyFailedRun(1, { passed: 17, failed: 1, skipped: 0 }), false);
  assert.equal(isEmptyFailedRun(0, none), false);
});

test("a failed run reports altool's own message before the raw output tail", () => {
  const json = { succeeded: false, message: "Response status code does not indicate success: 401 (Unauthorized).", errorDetails: {} };
  assert.equal(failureReason(json, '  ],\n  "warnings": []\n}'), "Response status code does not indicate success: 401 (Unauthorized).");
  assert.equal(failureReason(undefined, "line 1\nconnection refused"), "line 1\nconnection refused");
  assert.equal(failureReason({ message: "  " }, "tail"), "tail");
});
