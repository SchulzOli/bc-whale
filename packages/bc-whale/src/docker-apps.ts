import { docker, invokeInContainer } from "./docker-containers.js";
import { type Logger, silentLogger } from "./exec.js";

export const TEST_TOOLKIT_APPS = [
  "Permissions Mock",
  "Test Runner",
  "Any",
  "Library Assert",
  "Library Variable Storage",
  "System Application Test Library",
  "Business Foundation Test Libraries",
  "Application Test Library",
  "Tests-TestLibraries",
];

/**
 * Publish, sync and install Microsoft apps that ship with the artifact (e.g. test toolkit or any
 * Microsoft dependency) by app name. Already installed apps are skipped. Retries until no more
 * progress so dependency order does not matter.
 */
export async function installArtifactApps(name: string, appNames: string[], log: Logger = silentLogger) {
  const script = `
$names = '${JSON.stringify(appNames).replace(/'/g, "''")}' | ConvertFrom-Json
$installed = @(Get-NAVAppInfo -ServerInstance BC -Tenant default -TenantSpecificProperties | Where-Object { $_.IsInstalled } | ForEach-Object { $_.Name })
$files = Get-ChildItem 'C:\\Applications*' -Recurse -Filter '*.app' -ErrorAction SilentlyContinue
$todo = @()
foreach ($n in $names) {
  if ($installed -contains $n) { Write-Host "already installed: $n"; continue }
  $f = $files | Where-Object { $_.Name -ieq ("Microsoft_" + $n + ".app") } | Sort-Object { $_.FullName -like 'C:\\Applications.*' } -Descending | Select-Object -First 1
  if (-not $f) { Write-Host "not found in artifact: $n"; continue }
  $todo += $f
}
$result = @{ installed = @(); failed = @(); skipped = @($installed | Where-Object { $names -contains $_ }) }
for ($round = 0; $round -lt 6 -and $todo.Count -gt 0; $round++) {
  $next = @()
  foreach ($f in $todo) {
    try {
      $info = Get-NAVAppInfo -Path $f.FullName
      $pub = Get-NAVAppInfo -ServerInstance BC -Name $info.Name -Publisher $info.Publisher -Version $info.Version -ErrorAction SilentlyContinue
      if (-not $pub) { Publish-NAVApp -ServerInstance BC -Path $f.FullName -SkipVerification | Out-Null }
      Sync-NAVApp -ServerInstance BC -Name $info.Name -Publisher $info.Publisher -Version $info.Version -Tenant default | Out-Null
      Install-NAVApp -ServerInstance BC -Name $info.Name -Publisher $info.Publisher -Version $info.Version -Tenant default | Out-Null
      Write-Host "installed: $($info.Name) $($info.Version)"
      $result.installed += "$($info.Name) $($info.Version)"
    } catch { $next += $f; $lastErr = $_.Exception.Message }
  }
  if ($next.Count -eq $todo.Count) { break }
  $todo = $next
}
foreach ($f in $todo) { $result.failed += $f.Name; Write-Host "FAILED: $($f.Name) $lastErr" }
Write-Output ('##RESULT##' + ($result | ConvertTo-Json -Compress))
`;
  const out = await invokeInContainer(name, script, log);
  const line = out.split(/\r?\n/).find((l) => l.startsWith("##RESULT##"));
  return line ? JSON.parse(line.slice(10)) : { raw: out };
}

export interface ContainerApp {
  Name: string;
  Publisher: string;
  Version: string;
  IsInstalled: boolean;
  AppId: string;
}

export function filterContainerApps<T extends Pick<ContainerApp, "Name" | "AppId" | "IsInstalled">>(
  apps: T[],
  filters: { appId?: string; appName?: string; installed?: boolean },
): T[] {
  return apps.filter(
    (app) =>
      (filters.appId === undefined || app.AppId.toLowerCase() === filters.appId.toLowerCase()) &&
      (filters.appName === undefined || app.Name.toLowerCase() === filters.appName.toLowerCase()) &&
      (filters.installed === undefined || app.IsInstalled === filters.installed),
  );
}

export async function listInstalledApps(name: string, filters: { appId?: string; appName?: string; installed?: boolean } = {}) {
  const out = await invokeInContainer(
    name,
    "Write-Output ('##RESULT##' + (@(Get-NAVAppInfo -ServerInstance BC -Tenant default -TenantSpecificProperties | Select-Object Name,Publisher,@{n='Version';e={\"$($_.Version)\"}},IsInstalled,@{n='AppId';e={\"$($_.AppId)\"}}) | ConvertTo-Json -Compress))",
  );
  const line = out.split(/\r?\n/).find((l) => l.startsWith("##RESULT##"));
  if (!line) throw new Error(`Container ${name} returned no app inventory result.`);
  const parsed = JSON.parse(line.slice(10));
  const apps: ContainerApp[] = Array.isArray(parsed) ? parsed : [parsed];
  return filterContainerApps(apps, filters);
}

export async function importLicense(name: string, licenseFile: string, log: Logger = silentLogger) {
  const target = `c:\\run\\${licenseFile.split(/[\\/]/).pop()}`;
  await docker(["cp", licenseFile, `${name}:${target}`]);
  await invokeInContainer(
    name,
    `Import-NAVServerLicense -ServerInstance BC -LicenseFile '${target}' -Database NavDatabase; Restart-NAVServerInstance -ServerInstance BC | Out-Null; Write-Host 'License imported'`,
    log,
  );
  return { name, license: licenseFile, imported: true };
}
