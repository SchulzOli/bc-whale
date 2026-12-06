// Resolves a release tag (<plugin>-v<version>) to its package and changelog section.
// Usage: node scripts/release-notes.mjs <tag> [notes-file]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = fileURLToPath(new URL("../", import.meta.url));

export function releaseNotes(tag, root = repository) {
  const match = /^(whale|bc-whale)-v(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)$/.exec(tag);
  if (!match) throw new Error(`tag ${tag} is not <whale|bc-whale>-v<version>`);
  const [, plugin, version] = match;
  const directory = join(root, "packages", plugin);
  const manifest = JSON.parse(readFileSync(join(directory, "plugin.json"), "utf8"));
  if (manifest.version !== version) throw new Error(`tag ${tag} does not match ${plugin} plugin version ${manifest.version}`);
  const lines = readFileSync(join(directory, "CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n").split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) throw new Error(`${plugin} CHANGELOG.md has no section for ${version}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  const notes = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
  if (!notes) throw new Error(`${plugin} CHANGELOG.md section ${version} is empty`);
  return { plugin, version, prerelease: version.includes("-"), notes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const release = releaseNotes(process.argv[2] ?? "");
    if (process.argv[3]) writeFileSync(process.argv[3], `${release.notes}\n`);
    process.stdout.write(`${JSON.stringify(release, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
