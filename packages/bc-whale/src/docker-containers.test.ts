import assert from "node:assert/strict";
import { createServer } from "node:http";
import { it } from "node:test";
import { containerReady, devEndpointUrl, endpointResponds, readinessProbe } from "./docker-containers.js";

it("a container is ready only with the ready line of the current run and a healthy healthcheck", () => {
  const ready = ["Initializing...", "Ready for connections!"];
  assert.equal(containerReady(ready, undefined), true);
  assert.equal(containerReady(ready, "healthy"), true);
  // Restarted container: the healthcheck has not passed yet, so a ready line alone is not enough.
  assert.equal(containerReady(ready, "starting"), false);
  assert.equal(containerReady(ready, "unhealthy"), false);
  assert.equal(containerReady(["Initializing..."], "healthy"), false);
});

it("container PowerShell errors are decoded from CLIXML and keep only the message", async () => {
  const { decodeClixml } = await import("./exec.js");
  const { powershellErrorSummary } = await import("./docker-containers.js");
  const clixml =
    '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' +
    '<Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><PR N="Record"><AV>Module werden vorbereitet.</AV></PR></MS></Obj>' +
    '<S S="Error">ConvertTo-NSTRestMethodV3Error : Unable to connect to the remote server_x000D__x000A_</S>' +
    '<S S="Error">At C:\\Program Files\\Microsoft Dynamics _x000D__x000A_</S>' +
    '<S S="Error">NAV\\290\\Service\\Admin\\Invoke-NSTRestMethodV3.ps1:299 _x000D__x000A_</S>' +
    '<S S="Error">    + CategoryInfo          : InvalidOperation: (a &amp; b) _x000D__x000A_</S></Objs>';
  const decoded = decodeClixml(clixml);
  assert.doesNotMatch(decoded, /CLIXML|_x000D_|Module werden|&amp;/);
  assert.match(decoded, /\(a & b\)/);
  assert.equal(powershellErrorSummary(decoded), "ConvertTo-NSTRestMethodV3Error : Unable to connect to the remote server");
  assert.equal(decodeClixml("  plain error \n"), "plain error");
  // A progress-only CLIXML block (az token failure) leaves nothing behind.
  assert.equal(decodeClixml('#< CLIXML\n<Objs><Obj S="progress"><AV>x</AV></Obj></Objs>'), "");
});

it("the dev endpoint probe accepts any HTTP answer and rejects a hanging or closed port", async () => {
  assert.equal(devEndpointUrl({ name: "cronus29", ip: "10.0.0.5", useSSL: true }), "https://cronus29:7049/BC/dev/metadata");
  assert.equal(devEndpointUrl({ name: "cronus29", ip: "10.0.0.5", useSSL: false }), "http://10.0.0.5:7049/BC/dev/metadata");
  const answering = createServer((_req, res) => {
    res.statusCode = 401;
    res.end();
  });
  const hanging = createServer(() => {});
  try {
    await new Promise<void>((r) => answering.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => hanging.listen(0, "127.0.0.1", r));
    const port = (s: typeof answering) => (s.address() as { port: number }).port;
    assert.equal(await endpointResponds(`http://127.0.0.1:${port(answering)}/BC/dev/metadata`), true);
    assert.equal(await endpointResponds(`http://127.0.0.1:${port(hanging)}/BC/dev/metadata`, 300), false);
    const closed = port(answering);
    await new Promise<void>((r) => answering.close(() => r()));
    assert.equal(await endpointResponds(`http://127.0.0.1:${closed}/`, 300), false);
  } finally {
    hanging.closeAllConnections();
    hanging.close();
    if (answering.listening) answering.close();
  }
});

it("Windows-auth containers on Windows hosts are probed with credentials, others by reachability", async () => {
  const answering = createServer((_req, res) => {
    res.statusCode = 401;
    res.setHeader("WWW-Authenticate", "Negotiate");
    res.end();
  });
  try {
    await new Promise<void>((r) => answering.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(answering.address() as { port: number }).port}/BC/dev/metadata`;
    // A 401 answer is reachable, but not ready for a Windows-auth container: logins are refused.
    assert.equal(await readinessProbe({ auth: "NavUserPassword" }, "win32")(url), true);
    assert.equal(await readinessProbe({ auth: "Windows" }, "linux")(url), true);
    if (process.platform === "win32") assert.equal(await readinessProbe({ auth: "Windows" }, "win32")(url), false);
  } finally {
    answering.close();
  }
});
