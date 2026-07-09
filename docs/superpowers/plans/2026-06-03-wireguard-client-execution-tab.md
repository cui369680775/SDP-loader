# WireGuard Client Execution Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split WireGuard client simulation out of the composite scenario area into its own execution-plan tab, making current namespace validation capabilities and limitations explicit.

**Architecture:** The current production UI entry is `gui-modern/src/AppShellJmxV5.tsx`, imported by `gui-modern/src/main.tsx`. Keep the existing left menu unchanged; add a new `RunDomain` tab inside the existing "执行计划" page, alongside control, business, tunnel, and composite. Reuse existing `wireguardClientSim` model fields and Agent `/health` capability fields; do not add backend namespace creation endpoints in this step.

**Tech Stack:** React, TypeScript, Ant Design, existing `AppModel.wireguardClientSim`, existing Agent health fields in `managerClient.ts`.

---

### Task 1: Add WireGuard Client As A First-Class Execution Domain

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] **Step 1: Extend `RunDomain`**

Change the union to include `wireguard`:

```ts
type RunDomain = "control" | "business" | "wireguard" | "tunnel" | "composite";
```

- [x] **Step 2: Add the execution tab**

In the execution-plan `<Tabs>` items, add this item between business and tunnel:

```tsx
{ key: "wireguard", label: "WireGuard客户端" },
```

- [x] **Step 3: Move the existing WireGuard client card**

Change the card condition from:

```tsx
{runDomain === "composite" && (
  <Card size="small" title="WireGuard 客户端模拟">
```

to:

```tsx
{runDomain === "wireguard" && (
  <Card size="small" title="WireGuard 客户端创建与验证">
```

Expected behavior: the WG client configuration no longer appears inside 综合业务场景 and is reachable from its own tab.

### Task 2: Make The Current Capability Boundary Visible

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] **Step 1: Add a capability summary in the WG tab**

Inside the WG card, show:

```tsx
<Alert
  type="warning"
  showIcon
  message="当前版本可完成 Agent namespace 能力验证和 WireGuard 配置预览；尚未自动创建真实 namespace、wg interface、路由或 peer。"
  description="真实多客户端验证需要先用控制层生成 user_contexts.jsonl，再由后续 WireGuard 客户端执行器读取每个用户的 private_key、public_key、vip4、allowIps、endpoint 和 MTU 创建客户端。"
/>
```

- [x] **Step 2: Add Agent readiness table**

Reuse existing `agents` state and show whether each Agent has:

```tsx
namespace_mode
ip_cmd_path
wg_cmd_path
wg_loader
status
```

Expected behavior: user can immediately see which Linux Agent can be used for namespace validation.

- [x] **Step 3: Add current operation guide actions**

Add buttons that route users to current supported operations:

```tsx
<Button onClick={() => setView("agents")}>查看 Agent 能力</Button>
<Button onClick={generateBusinessContextOnce}>生成一次控制层上下文</Button>
<Button onClick={() => setRunDomain("business")}>进入业务层验证</Button>
<Button onClick={() => setRunDomain("tunnel")}>进入隧道链路测试</Button>
```

Expected behavior: the page tells the user how to operate with current capabilities instead of implying hidden functionality.

### Task 3: Keep Composite Scenario Focused

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] **Step 1: Remove the WG client config card from composite**

After moving the card, 综合业务场景 should only contain lifecycle model, control phases, business traffic flags, start/stop, logs.

- [x] **Step 2: Add a short reference note in composite**

### Task 3.5: Install Linux Namespace Dependencies During Agent Setup

**Files:**
- Modify: `cmd/quic-agent-manager/main.go`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `docs/MULTI_WIREGUARD_CLIENT_VALIDATION.md`

- [x] **Step 1: Add install script dependency detection**

The Manager-generated Linux `install.sh` now checks for `ip` and `wg`. If either is missing, it detects `apt-get`, `dnf`, or `yum`, then attempts to install:

```bash
apt-get update && apt-get install -y iproute2 wireguard-tools
dnf install -y iproute wireguard-tools
yum install -y iproute wireguard-tools
```

- [x] **Step 2: Keep Agent install resilient**

Package installation failures do not abort Agent installation. The script logs manual-install guidance and continues installing the Agent binaries and service.

- [x] **Step 3: Surface the behavior in GUI and docs**

Agent 手册 and the WireGuard 客户端 tab now tell users to rerun Agent install/update when 多WG验证 is 未就绪, and the validation doc explains the package behavior.

Keep one concise note near `includeTunnelMetrics`:

```tsx
<Text type="secondary">多 WireGuard 客户端创建请先在“WireGuard客户端”页完成能力验证和上下文准备；综合场景只负责组合控制层与业务层执行。</Text>
```

Expected behavior: composite no longer feels like the place to create clients.

### Task 4: Verify

**Files:**
- Test: `gui-modern/package.json`

- [x] **Step 1: Run the production build**

Run:

```powershell
rtk proxy powershell -NoProfile -Command "npm run build"
```

Expected: TypeScript and Vite build complete without errors.

- [x] **Step 2: Inspect git diff**

Run:

```powershell
rtk proxy powershell -NoProfile -Command "git diff -- gui-modern/src/AppShellJmxV5.tsx docs/superpowers/plans/2026-06-03-wireguard-client-execution-tab.md"
```

Expected: only the execution-plan WG tab and this plan are changed.

### Task 5: Managed Namespace Client Execution

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Create: `cmd/quic-remote-agent/wireguard_clients_test.go`
- Modify: `gui-modern/src/runJob.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `docs/MULTI_WIREGUARD_CLIENT_VALIDATION.md`
- Modify: `docs/WIREGUARD_KEY_STRATEGY.md`

- [x] **Step 1: Add remote Agent API**

Added:

```text
POST /api/wireguard/clients/start
GET  /api/wireguard/clients/{jobId}/status
POST /api/wireguard/clients/{jobId}/stop
POST /api/wireguard/clients/{jobId}/cleanup
```

The start request reads `user_contexts.jsonl` from uploaded content or an Agent-local path, takes the first `client_count` WireGuard contexts, and creates namespace clients.

- [x] **Step 2: Create namespace WireGuard clients**

For each context, the Agent creates:

```bash
ip netns add <namespace>
ip link add <interface> type wireguard
ip link set <interface> netns <namespace>
ip netns exec <namespace> wg set <interface> private-key <key-file> peer <peer> endpoint <endpoint> allowed-ips <allowed-ips> persistent-keepalive 25
ip netns exec <namespace> ip addr add <address> dev <interface>
ip netns exec <namespace> ip link set mtu <mtu> dev <interface>
ip netns exec <namespace> ip link set <interface> up
ip netns exec <namespace> ip route replace <allowed-ip> dev <interface>
```

- [x] **Step 3: Add front-end controls**

The WireGuard 客户端 tab now supports context path selection, start, stop, cleanup, status table, and logs.

- [x] **Step 4: Add tests and docs**

Added helper tests for context parsing and instance planning, and updated docs to clarify the boundary between `quic-loader` context generation and remote Agent namespace creation.
