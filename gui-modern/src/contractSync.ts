import type { TestEnvironmentConfig } from "./types";

/** One system under test, in the shape the Manager's contract API accepts. */
export type ContractEnvironment = {
  id: string;
  host: string;
  port: number;
  wg_endpoint: string;
};

/**
 * Maps the GUI's per-project 测试环境 list onto the Manager's measurement
 * contract.
 *
 * This is what makes the contract follow the project instead of a shipped
 * default: whatever the operator fills in on the 测试环境 page becomes the
 * systems-under-test list, with no file to edit per install.
 *
 * Rows without a controller host are drafts and are skipped.
 */
export function toContractEnvironments(list: TestEnvironmentConfig[] | undefined): ContractEnvironment[] {
  const seen = new Set<string>();
  const result: ContractEnvironment[] = [];
  for (const item of list || []) {
    const host = String(item?.controllerHost || "").trim();
    if (!host) continue;
    const id = String(item?.id || item?.name || host).trim() || host;
    if (seen.has(id)) continue;
    seen.add(id);
    const port = Number(item?.controllerPort) || 60001;
    result.push({ id, host, port, wg_endpoint: `${host}:${port + 1}` });
  }
  return result;
}

/**
 * Pushes the project's environments to the Manager.
 *
 * Retries a few times because the GUI mounts before the Manager is listening:
 * the first attempt after a restart lands on a closed port, and a silent
 * failure there would leave the contract pointing at the previous project.
 */
export async function syncContractEnvironments(
  managerBase: string,
  environments: ContractEnvironment[],
  options: { attempts?: number; retryDelayMs?: number } = {}
): Promise<boolean> {
  if (!environments.length) return false;
  const attempts = Math.max(1, options.attempts ?? 4);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 500);
  const base = managerBase.replace(/\/+$/, "");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/contract/environments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ environments })
      });
      if (response.ok) return true;
    } catch {
      // Manager still starting; retry.
    }
    if (attempt + 1 < attempts && retryDelayMs > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, retryDelayMs * (attempt + 1)));
    }
  }
  return false;
}
