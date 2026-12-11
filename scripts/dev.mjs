import { spawn } from "node:child_process";
import { release } from "node:os";

// `npm run dev` opens the desktop dev app, which uses its own disposable
// database and reloads on edits. From WSL it cross-compiles with cargo-xwin and
// launches the Windows build; on Windows it runs `tauri dev` directly.
const wsl = process.platform === "linux" && /microsoft/i.test(release());
const script = wsl ? "tauri:dev:wsl" : "tauri:dev";

const child =
  process.platform === "win32"
    ? spawn(`npm run ${script}`, { stdio: "inherit", shell: true })
    : spawn("npm", ["run", script], { stdio: "inherit" });

// Ctrl+C already reaches the child through the terminal, so wait for it to
// close the app; other stop signals are passed on.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
