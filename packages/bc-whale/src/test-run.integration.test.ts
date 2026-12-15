import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { exec } from "./exec.js";

const dist = dirname(fileURLToPath(import.meta.url));

function fixture(mode: string) {
  const root = mkdtempSync(join(tmpdir(), "bc-whale-test-control-"));
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "Tests"));
  writeFileSync(
    join(root, "Tests", "app.json"),
    JSON.stringify({
      id: "11111111-1111-1111-1111-111111111111",
      name: "Probe Tests",
      publisher: "Validation",
      version: "1.0.0.0",
    }),
  );
  writeFileSync(join(root, "Tests", "Probe.al"), "codeunit 50100 Probe { Subtype = Test; }");
  writeFileSync(
    join(root, "bc-whale.json"),
    JSON.stringify({
      analyzers: [],
      targets: { fake: { type: "onprem", server: "http://unused", authentication: "Windows" } },
    }),
  );
  const preload = join(root, "altool-fixture.mjs");
  writeFileSync(
    preload,
    `
import fs from 'node:fs'; import path from 'node:path';
const args=process.argv.slice(1), cmd=path.basename(args[0]??'');
const audit=process.env.TEST_AUDIT, mode=process.env.TEST_MODE;
const option=(name)=>args[args.indexOf(name)+1];
if (['workspace','listtests','runtests'].includes(cmd)) {
 fs.appendFileSync(audit,cmd+'\\n');
 if(cmd==='workspace') {
  if(mode==='compile-hang') { setInterval(()=>{},1000); await new Promise(()=>{}); }
  const folders=JSON.parse(fs.readFileSync(args[2],'utf8')).folders;
  for(const f of folders) {
   const app=JSON.parse(fs.readFileSync(path.join(f.path,'app.json'),'utf8'));
   const issues=mode==='compile-error' ? [{ruleId:'AL0001',shortMessage:'Synthetic compile error',properties:{severity:'Error'}}] :
    mode==='warnings-large' || mode==='errors-large' ? Array.from({length:80},(_,i)=>({ruleId:'AL'+i,shortMessage:'Issue '+i+' '+ 'x'.repeat(3000),properties:{severity:mode==='errors-large'?'Error':'Warning'}})) : [];
   fs.writeFileSync(path.join(option('--errorlogdirectory'),app.name+'_20261106_120000.errorLog.json'),JSON.stringify({issues}));
   if(mode!=='compile-error' && mode!=='errors-large') fs.writeFileSync(path.join(option('-o'),app.publisher+'_'+app.name+'_'+app.version+'.app'),'fixture');
  }
  process.exit(mode==='compile-error' || mode==='errors-large'?1:0);
 }
 if(cmd==='listtests') {
  if(mode==='discovery-hang') { setInterval(()=>{},1000); await new Promise(()=>{}); }
  if(mode==='shared-budget') await new Promise(r=>setTimeout(r,1100));
  const count=mode==='two-codeunits'?2:mode==='unauthorized'?4:1;
  const second=Array.from({length:count-1},(_,i)=>({id:50101+i,name:'More'+i,methods:[{name:'Run'}]}));
  console.log(JSON.stringify({codeunits:[{id:50100,name:'Probe',methods:[{name:'Run'}]},...second]})); process.exit(0);
 }
 if(cmd==='runtests') {
  fs.writeFileSync(process.env.TEST_PID,String(process.pid));
  if(mode==='test-hang') { setInterval(()=>{},1000); await new Promise(()=>{}); }
  if(mode==='shared-budget') await new Promise(r=>setTimeout(r,1100));
  if(mode==='unauthorized') { console.log(JSON.stringify({succeeded:false,message:'Response status code does not indicate success: 401 (Unauthorized).',errorDetails:{code:'UnknownError'}})); process.exit(1); }
  const groups=JSON.parse(fs.readFileSync(option('--testgroups'),'utf8'));
  console.log(JSON.stringify({succeeded:true,tests:groups.map(g=>({codeunitId:g.codeunitId,method:'Run',result:'Passed'}))})); process.exit(0);
 }
}
`,
  );
  const env = {
    ...process.env,
    BC_WHALE_ALTOOL: process.execPath,
    BC_WHALE_HOME: join(root, "home"),
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    TEST_AUDIT: join(root, "audit"),
    TEST_MODE: mode,
    TEST_PID: join(root, "pid"),
  };
  return { root, env, audit: () => (existsSync(env.TEST_AUDIT) ? readFileSync(env.TEST_AUDIT, "utf8") : "") };
}

it("MCP returns truthful bounded build results and keeps the full diagnostic archive", { timeout: 30000 }, async () => {
  for (const [mode, succeeded] of [
    ["warnings-large", true],
    ["errors-large", false],
  ] as const) {
    const f = fixture(mode);
    const client = new Client({ name: "large-build-test", version: "1" });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "mcp.js")], env: f.env, stderr: "pipe" }));
      const result = await client.callTool({ name: "bc_whale_build", arguments: { repo: f.root } });
      assert.equal(Boolean(result.isError), !succeeded);
      assert.ok(Array.isArray(result.content) && result.content[0].type === "text");
      const text = result.content[0].text;
      assert.ok(text.length <= 60000);
      const data = JSON.parse(text);
      assert.equal(data.succeeded, succeeded);
      assert.equal(data.projects[0].succeeded, succeeded);
      assert.equal(data.totalDiagnostics, 80);
      assert.ok(data.diagnostics.length < 50);
      assert.equal(data.omittedDiagnostics, 80 - data.diagnostics.length);
      const archive = JSON.parse(readFileSync(data.reportFile, "utf8"));
      assert.equal(archive.diagnostics.length, 80);
      assert.equal(archive.diagnostics[79].ruleId, "AL79");
    } finally {
      await client.close();
      rmSync(f.root, { recursive: true, force: true });
    }
  }
});

it("MCP preserves diagnostic change counts when their IDs exceed the response limit", { timeout: 30000 }, async () => {
  const f = fixture("pass");
  const client = new Client({ name: "large-build-delta-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "mcp.js")], env: f.env, stderr: "pipe" }));
    const first = await client.callTool({ name: "bc_whale_build", arguments: { repo: f.root } });
    assert.ok(Array.isArray(first.content) && first.content[0].type === "text");
    const archivePath = JSON.parse(first.content[0].text).reportFile;
    const archive = JSON.parse(readFileSync(archivePath, "utf8"));
    archive.diagnostics = Array.from({ length: 3500 }, (_, i) => ({ id: i.toString(16).padStart(24, "0") }));
    writeFileSync(archivePath, JSON.stringify(archive));
    const second = await client.callTool({ name: "bc_whale_build", arguments: { repo: f.root } });
    assert.equal(Boolean(second.isError), false);
    assert.ok(Array.isArray(second.content) && second.content[0].type === "text");
    const data = JSON.parse(second.content[0].text);
    assert.equal(data.succeeded, true);
    assert.deepEqual(data.diagnosticChanges, { addedCount: 0, resolvedCount: 3500, unchanged: 0, idsOmitted: true });
    assert.equal(JSON.parse(readFileSync(data.reportFile, "utf8")).diagnosticChanges.resolved.length, 3500);
  } finally {
    await client.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("compile errors block MCP test execution before discovery or target access", { timeout: 30000 }, async () => {
  const f = fixture("compile-error");
  const client = new Client({ name: "test-control", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "mcp.js")], env: f.env, stderr: "pipe" }));
    const result = await client.callTool({ name: "bc_whale_test", arguments: { repo: f.root, target: "fake", timeoutMs: 15000 } });
    assert.equal(result.isError, true);
    const content = result.content;
    assert.ok(Array.isArray(content) && content[0].type === "text");
    assert.ok(content[0].text.trimStart().startsWith("{"), content[0].text);
    const data = JSON.parse(content[0].text);
    assert.equal(data.phase, "build");
    assert.equal(data.build.succeeded, false);
    assert.equal(data.build.projects[0].errors, 1);
    assert.equal(f.audit(), "workspace\n");
  } finally {
    await client.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("successful build and tests still pass without publishing", { timeout: 15000 }, async () => {
  const f = fixture("pass");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "7000"], {
      env: f.env,
      timeoutMs: 12000,
    });
    assert.equal(result.exitCode, 0, result.output);
    const data = JSON.parse(result.stdout);
    assert.equal(data.succeeded, true);
    assert.equal(data.projects[0].passed, 1);
    assert.match(data.deploymentNote, /does not publish/);
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\n");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("test apps share the same deadline rather than renewing it for each subprocess", { timeout: 18000 }, async () => {
  const f = fixture("shared-budget");
  try {
    mkdirSync(join(f.root, "SecondTests"));
    writeFileSync(
      join(f.root, "SecondTests", "app.json"),
      JSON.stringify({
        id: "22222222-2222-2222-2222-222222222222",
        name: "Second Tests",
        publisher: "Validation",
        version: "1.0.0.0",
      }),
    );
    writeFileSync(join(f.root, "SecondTests", "Probe.al"), "codeunit 50101 SecondProbe { Subtype = Test; }");
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "3500"], {
      env: f.env,
      timeoutMs: 12000,
    });
    assert.equal(result.exitCode, 1);
    const data = JSON.parse(result.stdout);
    assert.equal(data.timedOut, true, result.output);
    assert.equal(data.succeeded, false);
    assert.ok(result.durationMs < 10000);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("a hanging discovery returns under the total deadline without starting tests", { timeout: 15000 }, async () => {
  const f = fixture("discovery-hang");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "2500"], {
      env: f.env,
      timeoutMs: 10000,
    });
    assert.equal(result.exitCode, 1);
    const data = JSON.parse(result.stdout);
    assert.equal(data.succeeded, false);
    assert.equal(data.phase, "discovery");
    assert.equal(data.timedOut, true);
    assert.equal(f.audit(), "workspace\nlisttests\n");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("a hanging compiler times out before discovery or target access", { timeout: 15000 }, async () => {
  const f = fixture("compile-hang");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "2500"], {
      env: f.env,
      timeoutMs: 10000,
    });
    assert.equal(result.exitCode, 1, result.output);
    const data = JSON.parse(result.stdout);
    assert.equal(data.succeeded, false);
    assert.equal(data.phase, "build");
    assert.equal(data.timedOut, true);
    assert.equal(f.audit(), "workspace\n");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("a hanging runtime returns failure and warns about the BC server session", { timeout: 15000 }, async () => {
  const f = fixture("test-hang");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "2500"], {
      env: f.env,
      timeoutMs: 10000,
    });
    assert.equal(result.exitCode, 1, result.output);
    const data = JSON.parse(result.stdout);
    assert.equal(data.succeeded, false);
    assert.equal(data.phase, "test");
    assert.equal(data.timedOut, true);
    assert.equal(data.projects[0].succeeded, false);
    assert.match(data.serverStateWarning, /server session may still be running/);
    const pid = Number(readFileSync(f.env.TEST_PID, "utf8"));
    assert.throws(() => process.kill(pid, 0), "the local runtime process has stopped");
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\n");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("real MCP cancellation terminates the owned running test process", { timeout: 20000 }, async () => {
  const f = fixture("test-hang");
  const client = new Client({ name: "cancel-test", version: "1" });
  const controller = new AbortController();
  let running: Promise<unknown> | undefined;
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "mcp.js")], env: f.env, stderr: "pipe" }));
    running = client
      .callTool({ name: "bc_whale_test", arguments: { repo: f.root, target: "fake", timeoutMs: 12000 } }, undefined, { signal: controller.signal })
      .catch((e: unknown) => e);
    const deadline = Date.now() + 8000;
    while (!existsSync(f.env.TEST_PID) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(f.env.TEST_PID), "test process started");
    const pid = Number(readFileSync(f.env.TEST_PID, "utf8"));
    controller.abort();
    await running;
    const stoppedBy = Date.now() + 6500;
    let alive = true;
    while (alive && Date.now() < stoppedBy) {
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      if (alive) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(alive, false, "cancel notification stopped the altool process");
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\n");
  } finally {
    controller.abort();
    await running;
    await client.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("unchanged sources skip the compile gate and each codeunit runs and is recorded separately", { timeout: 30000 }, async () => {
  const f = fixture("two-codeunits");
  // Keep fixture bookkeeping out of the fingerprinted repo files.
  mkdirSync(join(f.root, ".bc-whale"), { recursive: true });
  f.env.TEST_AUDIT = join(f.root, ".bc-whale", "audit");
  f.env.TEST_PID = join(f.root, ".bc-whale", "pid");
  try {
    const runCli = async () => {
      const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "10000"], {
        env: f.env,
        timeoutMs: 15000,
      });
      assert.equal(result.exitCode, 0, result.output);
      return JSON.parse(result.stdout);
    };
    const first = await runCli();
    assert.equal(first.build.succeeded, true);
    assert.equal(first.projects[0].passed, 2);
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\nruntests\n");
    const report = JSON.parse(readFileSync(first.projects[0].resultFile, "utf8"));
    assert.equal(report.complete, true);
    assert.deepEqual(
      report.runs.map((r: { codeunits: string }) => r.codeunits),
      ["50100", "50101"],
    );
    const second = await runCli();
    assert.match(second.build.skipped, /unchanged/);
    assert.equal(second.projects[0].passed, 2);
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\nruntests\nlisttests\nruntests\nruntests\n");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("MCP answers long tools with a job id and bc_whale_job returns the final result", { timeout: 30000 }, async () => {
  const f = fixture("pass");
  const client = new Client({ name: "job-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dist, "mcp.js")], env: f.env, stderr: "pipe" }));
    const started = await client.callTool({ name: "bc_whale_test", arguments: { repo: f.root, target: "fake", timeoutMs: 15000, waitMs: 1 } });
    assert.ok(Array.isArray(started.content) && started.content[0].type === "text");
    const job = JSON.parse(started.content[0].text);
    assert.equal(job.status, "running");
    assert.equal(started.isError, false);
    const finished = await client.callTool({ name: "bc_whale_job", arguments: { jobId: job.jobId, waitMs: 15000 } });
    assert.ok(Array.isArray(finished.content) && finished.content[0].type === "text");
    const data = JSON.parse(finished.content[0].text);
    assert.equal(finished.isError, false, finished.content[0].text);
    assert.equal(data.jobId, job.jobId);
    assert.equal(data.succeeded, true);
    assert.equal(data.projects[0].passed, 1);
    assert.equal(data.build.diagnostics, undefined, "the test response embeds a build summary, not the full build");
  } finally {
    await client.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("batch app runs every codeunit of a test app in one runtests call", { timeout: 30000 }, async () => {
  const f = fixture("two-codeunits");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--batch", "app", "--timeout-ms", "10000"], {
      env: f.env,
      timeoutMs: 15000,
    });
    assert.equal(result.exitCode, 0, result.output);
    const out = JSON.parse(result.stdout);
    assert.equal(out.projects[0].passed, 2);
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\n");
    const report = JSON.parse(readFileSync(out.projects[0].resultFile, "utf8"));
    assert.deepEqual(
      report.runs.map((r: { codeunits: string }) => r.codeunits),
      ["50100,50101"],
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("refused logins stop the run after three codeunits and report the server's reason", { timeout: 30000 }, async () => {
  const f = fixture("unauthorized");
  try {
    const result = await exec(process.execPath, [join(dist, "cli.js"), "-r", f.root, "test", "-t", "fake", "--timeout-ms", "10000"], {
      env: f.env,
      timeoutMs: 15000,
    });
    assert.equal(result.exitCode, 1, result.output);
    const out = JSON.parse(result.stdout);
    assert.equal(f.audit(), "workspace\nlisttests\nruntests\nruntests\nruntests\n");
    assert.match(out.projects[0].message, /Stopped after 3 codeunits.*401 \(Unauthorized\)/s);
    assert.doesNotMatch(out.projects[0].message, /errorDetails/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
