// Builds the Windows installer (npm run tauri:installer) and names it
// ShiftHappens_<version>_x64-setup.exe, with the version from package.json.
// Tauri 2.12 names it after productName ("Shift Happens_<version>_x64-setup.exe")
// and has no setting for it, so the build renames it here, in its bundle folder.
// This is the one place that defines the name: scripts/release-windows.ps1
// builds through this script and reads the name back with --print-name, as does
// the release workflow.
//
// Arguments are passed to `tauri build --bundles nsis` unchanged (the release
// script adds --target, signing options and Cargo runner arguments after --).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (...path) =>
  JSON.parse(readFileSync(join(root, ...path), "utf8"));
const { version } = readJson("package.json");
const { productName } = readJson("src-tauri", "tauri.conf.json");
const tauriName = `${productName}_${version}_x64-setup.exe`;
const installerName = `ShiftHappens_${version}_x64-setup.exe`;

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--print-name") {
  console.log(installerName);
  process.exit(0);
}

const fail = (message) => {
  console.error(`Installer build stopped: ${message}`);
  process.exit(1);
};

// Tauri's output folder: <Cargo target dir>[/<--target triple>]/<release|debug>.
// Arguments after a bare -- belong to Cargo, not to Tauri.
const tauriArgs = args.includes("--")
  ? args.slice(0, args.indexOf("--"))
  : args;
let triple;
tauriArgs.forEach((arg, index) => {
  if (arg === "--target" || arg === "-t") triple = tauriArgs[index + 1];
  else if (arg.startsWith("--target=")) triple = arg.slice("--target=".length);
});
const profile =
  tauriArgs.includes("--debug") || tauriArgs.includes("-d")
    ? "debug"
    : "release";
// Ask Cargo for its target directory, as Tauri does (CARGO_TARGET_DIR and
// Cargo configuration can move it).
const metadata = spawnSync(
  "cargo",
  [
    "metadata",
    "--no-deps",
    "--format-version",
    "1",
    "--manifest-path",
    join(root, "src-tauri", "Cargo.toml"),
  ],
  { cwd: root, encoding: "utf8" },
);
if (metadata.error || metadata.status !== 0) {
  fail(`cargo metadata failed. ${metadata.error?.message ?? metadata.stderr}`);
}
const targetDirectory = JSON.parse(metadata.stdout).target_directory;
const bundle = join(
  targetDirectory,
  ...(triple ? [triple] : []),
  profile,
  "bundle",
  "nsis",
);

const startedAt = Date.now();
const build = spawnSync(
  process.execPath,
  [
    join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"),
    "build",
    "--bundles",
    "nsis",
    ...args,
  ],
  { cwd: root, stdio: "inherit" },
);
if (build.error) fail(build.error.message);
if (build.status !== 0) process.exit(build.status ?? 1);

const built = join(bundle, tauriName);
const renamed = join(bundle, installerName);
if (!existsSync(built)) fail(`Tauri did not produce ${built}`);
// A copy left by an earlier build must not pass for this build's installer.
if (statSync(built).mtimeMs < startedAt - 2000) {
  fail(`${built} is older than this build`);
}
if (built !== renamed) {
  // Re-running replaces only a previous copy of the exact release name.
  if (existsSync(renamed)) rmSync(renamed);
  renameSync(built, renamed);
}
console.log(`Installer: ${renamed}`);
