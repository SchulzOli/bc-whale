import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { resolveConnection } from "./targets.js";

const NAMES = ["BC_SERVER_USERNAME", "BC_SERVER_PASSWORD", "BC_WHALE_TEST_PASSWORD"];
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});
afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("cloud targets default to a sandbox and carry tenant and company without credentials", async () => {
  assert.deepEqual(await resolveConnection({ type: "cloud", environmentName: "Dev" }), {
    args: ["--environmenttype", "Sandbox", "--environmentname", "Dev"],
    env: {},
    launch: { environmentType: "Sandbox", environmentName: "Dev" },
    summary: "BC Online Sandbox 'Dev'",
    company: undefined,
  });
  const production = await resolveConnection({ type: "cloud", environmentName: "Live", environmentType: "Production", tenant: "contoso", company: "CRONUS" });
  assert.deepEqual(production.args, ["--environmenttype", "Production", "--environmentname", "Live", "--tenant", "contoso"]);
  assert.deepEqual(production.launch, { environmentType: "Production", environmentName: "Live", tenant: "contoso" });
  assert.equal(production.summary, "BC Online Production 'Live' (tenant contoso)");
  assert.equal(production.company, "CRONUS");
});

test("on-prem credentials come from the named environment variable and are passed by environment, never as arguments", async () => {
  process.env.BC_WHALE_TEST_PASSWORD = "p@ss w0rd";
  process.env.BC_SERVER_PASSWORD = "wrong-default";
  const connection = await resolveConnection({
    type: "onprem",
    server: "http://bc.example",
    serverInstance: "BC270",
    port: 7149,
    tenant: "default",
    username: "admin",
    passwordEnv: "BC_WHALE_TEST_PASSWORD",
  });
  assert.deepEqual(connection.args, [
    "--server",
    "http://bc.example",
    "--serverinstance",
    "BC270",
    "--environmenttype",
    "OnPrem",
    "--authentication",
    "UserPassword",
    "--port",
    "7149",
    "--tenant",
    "default",
  ]);
  assert.deepEqual(connection.env, { BC_SERVER_USERNAME: "admin", BC_SERVER_PASSWORD: "p@ss w0rd" });
  assert.ok(!JSON.stringify([connection.args, connection.launch, connection.summary]).includes("p@ss"));
  assert.deepEqual(connection.launch, {
    server: "http://bc.example",
    serverInstance: "BC270",
    authentication: "UserPassword",
    environmentType: "OnPrem",
    port: 7149,
    tenant: "default",
  });
});

test("on-prem targets fall back to BC_SERVER_* and name the missing variable when credentials are incomplete", async () => {
  await assert.rejects(
    resolveConnection({ type: "onprem", server: "http://bc.example", username: "admin" }),
    /set username and the env var 'BC_SERVER_PASSWORD'/,
  );
  await assert.rejects(
    resolveConnection({ type: "onprem", server: "http://bc.example", username: "admin", passwordEnv: "BC_WHALE_TEST_PASSWORD" }),
    /env var 'BC_WHALE_TEST_PASSWORD'/,
  );
  process.env.BC_SERVER_PASSWORD = "secret";
  await assert.rejects(resolveConnection({ type: "onprem", server: "http://bc.example" }), /Target needs credentials/);
  process.env.BC_SERVER_USERNAME = "admin";
  const connection = await resolveConnection({ type: "onprem", server: "http://bc.example" });
  assert.deepEqual(connection.env, { BC_SERVER_USERNAME: "admin", BC_SERVER_PASSWORD: "secret" });
  assert.equal(connection.summary, "http://bc.example/BC (UserPassword)");
});

test("Windows and AAD on-prem targets need no stored credentials", async () => {
  for (const authentication of ["Windows", "AAD"] as const) {
    const connection = await resolveConnection({ type: "onprem", server: "http://bc.example", authentication });
    assert.deepEqual(connection.env, {});
    assert.deepEqual(connection.args.slice(-2), ["--authentication", authentication]);
  }
});

test("an aborted signal stops resolution before any target access", async () => {
  await assert.rejects(resolveConnection({ type: "cloud", environmentName: "Dev" }, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});
