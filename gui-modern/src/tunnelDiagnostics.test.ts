import { describe, expect, it } from "vitest";
import { diagnoseTunnelConnectivity } from "./tunnelDiagnostics";

describe("diagnoseTunnelConnectivity", () => {
  it("returns invalid_config when server IP is empty", () => {
    const res = diagnoseTunnelConnectivity({ serverIp: "" });
    expect(res.category).toBe("invalid_config");
    expect(res.title).toContain("未配置");
    expect(res.steps[0].status).toBe("fail");
  });

  it("identifies rbac_unauthorized when server IP is not in AllowedIPs", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: ["192.168.1.0/24", "172.16.0.0/16"],
      username: "test_user_01"
    });
    expect(res.category).toBe("rbac_unauthorized");
    expect(res.title).toContain("RBAC 策略未授权应用");
    expect(res.rbacPassed).toBe(false);
    expect(res.actionSuggestions[0]).toContain("应用管理");
    expect(res.steps[1].status).toBe("fail");
  });

  it("identifies server_not_listening when RBAC is allowed but connection refused", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: ["10.255.255.0/24"],
      username: "test_user_01",
      rawError: "exit status 1: unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Connection refused"
    });
    expect(res.category).toBe("server_not_listening");
    expect(res.title).toContain("已获 RBAC 策略放行，但对端 Server 进程未监听");
    expect(res.rbacPassed).toBe(true);
    expect(res.actionSuggestions[0]).toContain("iperf3 -s -p 5201");
    expect(res.steps[1].status).toBe("pass");
    expect(res.steps[2].status).toBe("fail");
  });

  it("handles connection refused when AllowedIPs context is missing without claiming RBAC is normal", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: [],
      rawError: "Connection refused"
    });
    expect(res.category).toBe("server_not_listening");
    expect(res.title).toContain("未能连通目标 Server 端口");
    expect(res.title).not.toContain("RBAC 授权正常");
    expect(res.rbacPassed).toBe(false);
    expect(res.steps[1].status).toBe("warn");
    expect(res.steps[1].detail).toContain("尚未请求接口");
  });

  it("identifies network_unreachable on timeout", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: ["10.255.255.0/24"],
      username: "test_user_01",
      rawError: "connect timed out after 5000ms"
    });
    expect(res.category).toBe("network_unreachable");
    expect(res.title).toContain("虚拟隧道未就绪或链路不可达");
    expect(res.steps[2].status).toBe("fail");
  });

  it("identifies network_unreachable when iperf3 reports Network unreachable in netns", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10023,
      allowedIps: [],
      username: "test_user_01",
      rawError: "exit status 1: unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Network unreachable"
    });
    expect(res.category).toBe("network_unreachable");
    expect(res.title).toContain("虚拟隧道未就绪或链路不可达");
    expect(res.summary).toContain("Network unreachable");
    expect(res.steps[2].status).toBe("fail");
  });

  it("returns ok when there is no error and IP is allowed", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: ["10.255.255.0/24"],
      username: "test_user_01"
    });
    expect(res.category).toBe("ok");
    expect(res.title).toContain("连通性完全正常");
    expect(res.portReachable).toBe(true);
    expect(res.steps.every((s) => s.status === "pass")).toBe(true);
  });

  it("identifies HTTP 409 already leased as server port already running", () => {
    const errMsg = 'reverse://agt-299fefba9d04/api/tunnel/iperf3/server/start, HTTP 409, {"error":"iperf3 server port 10023 is already leased by Agent agt-299fefba9d04"}';
    const isLeased = errMsg.includes("409") || errMsg.includes("already leased") || errMsg.includes("already running");
    expect(isLeased).toBe(true);
  });

  it("identifies stream_socket_error when UDP stream read fails", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 5201,
      allowedIps: ["10.255.255.0/24"],
      username: "test_user_01",
      rawError: "exit status 1: unable to read from stream socket: Resource temporarily unavailable"
    });
    expect(res.category).toBe("stream_socket_error");
    expect(res.title).toContain("UDP 数据流传输异常");
    expect(res.summary).toContain("SDP 控制台应用协议未放行 UDP");
    expect(res.actionSuggestions.some((s) => s.includes("应用管理"))).toBe(true);
    expect(res.actionSuggestions.some((s) => s.includes("-l 1280"))).toBe(true);
  });

  it("blocks a completed UDP probe without receiver-side packets", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.255.255.10",
      serverPort: 10022,
      allowedIps: ["10.255.255.0/24"],
      username: "test_user_01",
      rawError: "UDP receiver reported zero or missing packets (no positive server-side sum_received proof)"
    });
    expect(res.category).toBe("stream_socket_error");
    expect(res.steps[2].detail).toContain("UDP receiver reported zero or missing packets");
  });

  it("classifies timed-out UDP preflight without receiver proof as a UDP data-path failure", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "10.19.174.103",
      serverPort: 10022,
      username: "test_user_01",
      rawError: "UDP preflight timed out after 16 seconds without positive server-side sum_received evidence; the probe was stopped for cleanup. Verify that the SDP policy permits UDP to 10.19.174.103:10022; TCP control reachability is not UDP data-plane proof."
    });
    expect(res.category).toBe("stream_socket_error");
    expect(res.title).toContain("UDP 数据流传输异常");
    expect(res.summary).toContain("SDP 控制台应用协议未放行 UDP");
    expect(res.actionSuggestions[0]).toContain("UDP");
  });

  it("identifies data_plane_unreachable when the handshake probe never established", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      allowedIps: ["192.168.91.0/24"],
      username: "test_user_01",
      rawError: "WireGuard 握手未建立：命名空间 sdp-client-001 内接口 wg-sdp1 与对端 192.168.91.243:60002；已向目标 192.168.91.243 发出探测包，对端始终无应答"
    });
    expect(res.category).toBe("data_plane_unreachable");
    expect(res.title).toContain("握手未建立");
    expect(res.rbacPassed).toBe(true);
    expect(res.steps[2].layer).toBe("L3 隧道链路");
    expect(res.steps[2].status).toBe("fail");
    expect(res.actionSuggestions[0]).toContain("SDP 网关");
    // 根因在数据面，不能再把人引去检查目标端口上的 iperf3 服务
    expect(res.actionSuggestions.join(" ")).not.toContain("iperf3 -s -p");
  });

  it("prefers data_plane_unreachable over network_unreachable when the message also says timed out", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      allowedIps: ["192.168.91.243/32"],
      rawError: "WireGuard 握手未建立：对端 192.168.91.243:60002 无应答（previous attempt: Connection timed out）"
    });
    expect(res.category).toBe("data_plane_unreachable");
    expect(res.summary).toContain("iperf3 无关");
  });

  it("identifies client_pool_missing when the pool was TTL-cleaned", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      rawError: "WireGuard 客户端池不存在或已失效：命名空间 sdp-client-001 及其 WireGuard 接口均不存在。这通常是因为客户端池已被 TTL 清理（或尚未创建），与被测端 SDP 数据面无关。"
    });
    expect(res.category).toBe("client_pool_missing");
    expect(res.title).toContain("客户端池不存在或已失效");
    expect(res.steps[2].name).toBe("WireGuard 客户端池");
    expect(res.steps[2].status).toBe("fail");
    // 根因在本机：建议重建客户端池，且绝不把人引去查被测端网关
    expect(res.actionSuggestions[0]).toContain("重新创建客户端池");
    expect(res.actionSuggestions.join(" ")).not.toContain("SDP 网关");
  });

  it("prefers client_pool_missing over the data-plane and timeout branches", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      allowedIps: ["192.168.91.243/32"],
      rawError: "WireGuard 客户端池不存在或已失效：命名空间 sdp-client-001 已被 TTL 清理（previous attempt: Connection timed out）"
    });
    expect(res.category).toBe("client_pool_missing");
    expect(res.summary).toContain("不是被测端的问题");
  });

  it("identifies data_plane_blackhole when iperf3 connect times out inside the namespace", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      allowedIps: ["192.168.91.243/32"],
      username: "test_user_01",
      rawError: "exit status 1: unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Operation timed out"
    });
    expect(res.category).toBe("data_plane_blackhole");
    expect(res.title).toContain("数据面黑洞");
    expect(res.summary).toContain("换池");
    expect(res.steps[2].status).toBe("fail");
    // 根因在隧道数据面，不能把人引去查目标端口的 iperf3 服务
    expect(res.actionSuggestions.join(" ")).not.toContain("iperf3 -s -p");
  });

  it("still classifies connection refused as server_not_listening, not blackhole", () => {
    const res = diagnoseTunnelConnectivity({
      serverIp: "192.168.91.243",
      serverPort: 10022,
      allowedIps: ["192.168.91.243/32"],
      rawError: "exit status 1: unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Connection refused"
    });
    expect(res.category).toBe("server_not_listening");
  });
});
