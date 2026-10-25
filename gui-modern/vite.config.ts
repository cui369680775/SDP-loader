import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// 本轮踩过的坑：源码里的端口迁移早就修好了，单测也过了，但页面跑的是 10/19 的
// 旧 dist，于是页面上仍然显示 10022。代码正确 ≠ 运行正确。这里把"这份产物是什么
// 时候构建的"注入进去，运行期与源码 mtime 比对，过期就明示，避免静默跑旧逻辑。
const bundleBuiltAt = new Date().toISOString();

function latestSourceMtime(directory: string): string {
  let latest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, Date.parse(latestSourceMtime(path)));
      continue;
    }
    if (!/\.(ts|tsx|css)$/.test(entry.name) || entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) {
      continue;
    }
    latest = Math.max(latest, statSync(path).mtimeMs);
  }
  return new Date(latest || 0).toISOString();
}


// build-info.json 曾经只由 scripts/build_desktop.ps1 生成，于是直接跑
// `npm run build`（横幅自己推荐的修法）不会刷新它：横幅继续报"旧构建"，
// 而按提示重建之后依然报——一个自我维持的误报。改成由构建本身产出，
// generated_at 与注入的 __SDP_GUI_BUILT_AT__ 同源，判定不再有偏差。
function emitBuildInfo(): Plugin {
  return {
    name: "sdp-emit-build-info",
    apply: "build",
    writeBundle(options) {
      const outDir = options.dir || join(__dirname, "dist");
      const sourceDir = join(__dirname, "src");
      const hash = createHash("sha256");
      const walk = (dir: string) => {
        const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(path);
            continue;
          }
          if (!/\.(ts|tsx|css)$/.test(entry.name)) continue;
          hash.update(entry.name);
          hash.update(readFileSync(path));
        }
      };
      walk(sourceDir);
      const sourceHash = hash.digest("hex");
      let gitCommit = "";
      try {
        gitCommit = execSync("git rev-parse --short HEAD", { cwd: join(__dirname, ".."), encoding: "utf8" }).trim();
      } catch {
        gitCommit = "";
      }
      writeFileSync(
        join(outDir, "build-info.json"),
        JSON.stringify(
          {
            generated_at: bundleBuiltAt,
            git_commit: gitCommit,
            source_hash: sourceHash,
            build_id: sourceHash.slice(0, 8)
          },
          null,
          2
        )
      );
    }
  };
}

export default defineConfig({
  plugins: [react(), emitBuildInfo()],
  define: {
    __SDP_GUI_BUILT_AT__: JSON.stringify(bundleBuiltAt),
    __SDP_GUI_SOURCE_MODIFIED_AT__: JSON.stringify(latestSourceMtime(join(__dirname, "src")))
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          antd: ["antd", "@ant-design/icons"],
          charts: ["echarts", "echarts-for-react"],
          tauri: ["@tauri-apps/api"]
        }
      }
    }
  },
  server: {
    port: 5178,
    strictPort: true
  }
});
