// Cross-platform beforeBuildCommand for `tauri build`.
//
// The desktop release script (scripts/build_desktop.ps1) already builds the
// frontend and exports SDP_FRONTEND_PREBUILT=1, so Tauri must NOT repeat the
// exact same Vite build a second time. A standalone `npm run tauri build`
// (dev / ad-hoc) leaves the variable unset and still gets a full build.
//
// This keeps a single source of truth for the frontend input hash: the one in
// build_desktop.ps1. Re-implementing that hash here would be fragile.
import { spawnSync } from "node:child_process";

if (process.env.SDP_FRONTEND_PREBUILT === "1") {
  console.log("[prebuild] frontend already built by build_desktop.ps1, skipping vite build.");
  process.exit(0);
}

const result = spawnSync("npm run build", { stdio: "inherit", shell: true });
if (result.error) {
  console.error("[prebuild] failed to run frontend build:", result.error);
}
process.exit(result.status ?? 1);
