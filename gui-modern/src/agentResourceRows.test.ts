import { describe, expect, it } from "vitest";
import { agentKernelText, agentOSText, agentResourceRows, agentTaskSummary } from "./AppShellJmxV5Shared";

// 终端管理「资源」列曾把 CPU/内存/容量建议挤在一行里，磁盘信息与 CPU 型号/内存
// 类型完全看不到；这里锁定三行结构与兜底文案（拿不到就写"未识别"，不许猜）。
describe("agentResourceRows", () => {
  it("shows arch, cores and model for cpu; size and type for memory; total and media for disks", () => {
    const rows = agentResourceRows({
      arch: "amd64",
      cpu_num: 8,
      host_metrics: {
        cpu_count: 8,
        cpu_model: "Intel(R) Xeon(R) Gold 6230R CPU @ 2.10GHz",
        os_name: "Kylin Linux Advanced Server",
        os_version: "V10 (Halberd)",
        os_pretty_name: "Kylin Linux Advanced Server V10 (Halberd)",
        kernel_release: "4.19.90-89.26.v2401.ky10.x86_64",
        memory_total_bytes: 15423668224,
        memory_available_bytes: 6825955328,
        memory_type: "DDR4",
        memory_speed_mhz: 2933,
        disk_total_bytes: 322122547200,
        disk_devices: [
          { name: "sda", size_bytes: 107374182400, rotational: false },
          { name: "sdb", size_bytes: 214748364800, rotational: false },
        ],
      },
    } as never);
    expect(rows.os).toBe("Kylin Linux Advanced Server V10 (Halberd)");
    expect(rows.cpu).toContain("x86_64");
    expect(rows.cpu).toContain("8核");
    expect(rows.cpu).toContain("6230R");
    expect(rows.memory).toContain("14.4GB");
    expect(rows.memory).toContain("DDR4 2933MHz");
    expect(rows.disk).toContain("300GB");
    expect(rows.disk).toContain("2 块 · SSD");
  });

  it("marks mixed ssd+mechanical disks", () => {
    const rows = agentResourceRows({
      host_metrics: {
        cpu_count: 4,
        disk_devices: [
          { name: "sda", size_bytes: 1024 ** 4, rotational: false },
          { name: "sdb", size_bytes: 1024 ** 4, rotational: true },
        ],
      },
    } as never);
    expect(rows.disk).toContain("SSD+机械");
  });


  // QEMU/VMware 等虚拟盘的 rotational 由 hypervisor 声明（QEMU 默认 1），
  // 与宿主机真实介质无关。这类盘必须显示「介质未识别」，不能误报成机械。
  it("does not report virtual disks as mechanical even when rotational is 1", () => {
    const rows = agentResourceRows({
      host_metrics: {
        cpu_count: 16,
        disk_devices: [
          { name: "sda", size_bytes: 536870912000, rotational: true, model: "QEMU HARDDISK", media_type: "unknown" },
          { name: "sdb", size_bytes: 53687091200, rotational: true, model: "QEMU HARDDISK", media_type: "unknown" },
        ],
      },
    } as never);
    expect(rows.disk).toContain("2 块");
    expect(rows.disk).toContain("介质未识别");
    expect(rows.disk).not.toContain("机械");
  });

  it("still reports real SSD and HDD from media_type", () => {
    const rows = agentResourceRows({
      host_metrics: {
        cpu_count: 8,
        disk_devices: [
          { name: "nvme0n1", size_bytes: 1024 ** 4, rotational: false, model: "SAMSUNG MZQL", media_type: "ssd" },
          { name: "sda", size_bytes: 1024 ** 4, rotational: true, model: "ST4000NM", media_type: "hdd" },
        ],
      },
    } as never);
    expect(rows.disk).toContain("SSD+机械");
  });

  it("falls back to rotational only for older agents without media_type", () => {
    const rows = agentResourceRows({
      host_metrics: {
        cpu_count: 4,
        disk_devices: [{ name: "sda", size_bytes: 1024 ** 4, rotational: false }],
      },
    } as never);
    expect(rows.disk).toContain("SSD");
  });

  it("falls back to 未识别 instead of guessing when metrics are missing", () => {
    const rows = agentResourceRows({ host_metrics: { cpu_count: 2 } } as never);
    expect(rows.os).toBe("未识别");
    expect(rows.cpu).toContain("2核");
    expect(rows.memory).toBe("未识别");
    expect(rows.disk).toBe("未识别");
  });

  it("does not require memory type to report size and availability", () => {
    const rows = agentResourceRows({
      host_metrics: { cpu_count: 8, memory_total_bytes: 15423668224, memory_available_bytes: 6825955328 },
    } as never);
    expect(rows.memory).toContain("14.4GB");
    expect(rows.memory).toContain("可用");
    expect(rows.memory).not.toContain("undefined");
  });
});

// 「任务」列要把正在执行与已下发执行完成分开，历史任务不能在 Agent 重启后归零。
describe("agentTaskSummary", () => {
  it("splits running and finished jobs", () => {
    expect(agentTaskSummary({ jobs_running: 2, jobs_total: 7 } as never)).toEqual({ running: 2, finished: 5, total: 7 });
  });

  it("never reports negative finished jobs", () => {
    expect(agentTaskSummary({ jobs_running: 3, jobs_total: 1 } as never).finished).toBe(0);
  });

  it("treats missing counters as zero", () => {
    expect(agentTaskSummary({} as never)).toEqual({ running: 0, finished: 0, total: 0 });
  });
});

// os-release 不是所有系统都有；只有 os_name/os_version 或两者全空时，页面应
// 依次退到 NAME+VERSION、"未识别"，绝不把 GOOS=linux 当系统名展示。
describe("agentOSText", () => {
  it("prefers pretty name, then name+version", () => {
    expect(agentOSText({ host_metrics: { os_pretty_name: "CentOS Linux 8 (Core)", os_name: "CentOS Linux", os_version: "8" } } as never)).toBe("CentOS Linux 8 (Core)");
    expect(agentOSText({ host_metrics: { os_name: "CentOS Linux", os_version: "8 (Core)" } } as never)).toBe("CentOS Linux 8 (Core)");
  });

  it("falls back to 非 linux 的 os 字段, 最后才是未识别", () => {
    expect(agentOSText({ os: "windows", host_metrics: {} } as never)).toBe("windows");
    expect(agentOSText({ os: "linux", host_metrics: {} } as never)).toBe("未识别");
    expect(agentOSText({ host_metrics: {} } as never)).toBe("未识别");
  });
});

describe("agentKernelText", () => {
  it("returns kernel release or empty string", () => {
    expect(agentKernelText({ host_metrics: { kernel_release: "4.19.90" } } as never)).toBe("4.19.90");
    expect(agentKernelText({ host_metrics: {} } as never)).toBe("");
  });
});
