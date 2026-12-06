import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { cloud, getAdminToken } from "./cloud.js";

const NAMES = ["BC_ACCESS_TOKEN", "BC_WHALE_CLIENT_ID", "BC_WHALE_CLIENT_SECRET", "BC_WHALE_TENANT"];
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
const realFetch = globalThis.fetch;
let requests: { url: string; init: RequestInit }[] = [];

function respond(...responses: { status?: number; body: unknown }[]) {
  globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request ${String(url)}`);
    return new Response(typeof next.body === "string" ? next.body : JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as typeof fetch;
}

beforeEach(() => {
  requests = [];
  for (const name of NAMES) delete process.env[name];
  respond();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("an explicit access token wins and needs no network", async () => {
  process.env.BC_ACCESS_TOKEN = "explicit-token";
  process.env.BC_WHALE_CLIENT_ID = "client";
  process.env.BC_WHALE_CLIENT_SECRET = "secret";
  assert.equal(await getAdminToken({ tenant: "contoso" }), "explicit-token");
  assert.equal(requests.length, 0);
});

test("client credentials request a BC token for the target tenant and send the secret only in the form body", async () => {
  process.env.BC_WHALE_CLIENT_ID = "client";
  process.env.BC_WHALE_CLIENT_SECRET = "s3cret";
  process.env.BC_WHALE_TENANT = "fallback-tenant";
  respond({ body: { access_token: "app-token" } });
  assert.equal(await getAdminToken({ tenant: "contoso" }), "app-token");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://login.microsoftonline.com/contoso/oauth2/v2.0/token");
  assert.ok(!requests[0].url.includes("s3cret"));
  assert.equal(requests[0].init.method, "POST");
  const form = requests[0].init.body as URLSearchParams;
  assert.deepEqual(Object.fromEntries(form), {
    grant_type: "client_credentials",
    client_id: "client",
    client_secret: "s3cret",
    scope: "https://api.businesscentral.dynamics.com/.default",
  });
});

test("client credentials fall back to BC_WHALE_TENANT and fail without any tenant before sending the secret", async () => {
  process.env.BC_WHALE_CLIENT_ID = "client";
  process.env.BC_WHALE_CLIENT_SECRET = "s3cret";
  await assert.rejects(getAdminToken(), /BC_WHALE_TENANT \(or target tenant\) is required/);
  assert.equal(requests.length, 0);
  process.env.BC_WHALE_TENANT = "fallback-tenant";
  respond({ body: { access_token: "app-token" } });
  await getAdminToken();
  assert.equal(requests[0].url, "https://login.microsoftonline.com/fallback-tenant/oauth2/v2.0/token");
});

test("a rejected token request reports the identity provider's reason without the secret", async () => {
  process.env.BC_WHALE_CLIENT_ID = "client";
  process.env.BC_WHALE_CLIENT_SECRET = "s3cret";
  respond({ status: 401, body: { error_description: "AADSTS7000215: Invalid client secret provided." } });
  await assert.rejects(getAdminToken({ tenant: "contoso" }), (error: Error) => {
    assert.match(error.message, /Token request failed: AADSTS7000215/);
    assert.ok(!error.message.includes("s3cret"));
    return true;
  });
});

test("admin API calls authenticate with the bearer token, encode environment names and unwrap value lists", async () => {
  process.env.BC_ACCESS_TOKEN = "explicit-token";
  respond({ body: { value: [{ name: "Sandbox 1" }] } }, { body: { name: "Sandbox 1" } }, { body: "" });
  assert.deepEqual(await cloud.listEnvironments({}), [{ name: "Sandbox 1" }]);
  assert.deepEqual(await cloud.getEnvironment("Sandbox 1/x", {}), { name: "Sandbox 1" });
  assert.equal(await cloud.deleteEnvironment("Sandbox 1", {}), undefined);
  assert.equal(requests[0].url, "https://api.businesscentral.dynamics.com/admin/v2.24/applications/businesscentral/environments");
  assert.equal((requests[0].init.headers as Record<string, string>).Authorization, "Bearer explicit-token");
  assert.equal(requests[0].init.body, undefined);
  assert.ok(requests[1].url.endsWith("/environments/Sandbox%201%2Fx"));
  assert.equal(requests[2].init.method, "DELETE");
});

test("mutating admin API calls send only the documented body and never create production environments", async () => {
  process.env.BC_ACCESS_TOKEN = "explicit-token";
  respond({ body: {} }, { body: {} }, { body: {} }, { body: {} });
  await cloud.createEnvironment("New", { tenant: "contoso", countryCode: "DE", applicationVersion: "27.0" });
  await cloud.copyEnvironment("Prod", "Copy", { tenant: "contoso" });
  await cloud.installApp("New", "11111111-1111-1111-1111-111111111111", { version: "1.2.3.4" });
  await cloud.uninstallApp("New", "11111111-1111-1111-1111-111111111111", {});
  const sent = requests.map((request) => ({
    method: request.init.method,
    path: request.url.split("/environments/")[1],
    body: JSON.parse(request.init.body as string),
  }));
  assert.deepEqual(sent, [
    { method: "PUT", path: "New", body: { environmentType: "Sandbox", countryCode: "DE", applicationVersion: "27.0" } },
    { method: "POST", path: "Prod/copy", body: { environmentName: "Copy", type: "Sandbox" } },
    {
      method: "POST",
      path: "New/apps/11111111-1111-1111-1111-111111111111/install",
      body: { useEnvironmentUpdateWindow: false, acceptIsvEula: true, installOrUpdateNeededDependencies: true, targetVersion: "1.2.3.4" },
    },
    { method: "POST", path: "New/apps/11111111-1111-1111-1111-111111111111/uninstall", body: { useEnvironmentUpdateWindow: false, deleteData: false } },
  ]);
});

test("admin API failures report method, path, status and server message, with a rights hint for 403", async () => {
  process.env.BC_ACCESS_TOKEN = "explicit-token";
  respond(
    { status: 403, body: { message: "Forbidden." } },
    { status: 404, body: { error: { message: "Environment not found." } } },
    { status: 502, body: "<html>Bad Gateway</html>" },
  );
  await assert.rejects(
    cloud.listEnvironments({}),
    /GET \/applications\/businesscentral\/environments -> 403 \(the signed-in identity needs BC admin rights.*\): Forbidden\./,
  );
  await assert.rejects(cloud.getEnvironment("Missing", {}), /-> 404: Environment not found\./);
  await assert.rejects(cloud.operations("Any", {}), /-> 502: <html>Bad Gateway<\/html>/);
});
