import { describe, expect, it } from "vitest";
import { checkIperfServerRbac, checkTargetRbac, isIpInCidr, parseTargetHostPort, splitAllowedIps } from "./rbacCheck";

describe("rbacCheck", () => {
  describe("isIpInCidr", () => {
    it("matches single IP /32", () => {
      expect(isIpInCidr("10.255.255.10", "10.255.255.10/32")).toBe(true);
      expect(isIpInCidr("10.255.255.10", "10.255.255.10")).toBe(true);
      expect(isIpInCidr("10.255.255.11", "10.255.255.10/32")).toBe(false);
    });

    it("matches subnet CIDRs", () => {
      expect(isIpInCidr("10.255.255.10", "10.255.255.0/24")).toBe(true);
      expect(isIpInCidr("10.255.254.10", "10.255.255.0/24")).toBe(false);
      expect(isIpInCidr("192.168.1.50", "192.168.0.0/16")).toBe(true);
      expect(isIpInCidr("10.0.5.1", "10.0.0.0/8")).toBe(true);
      expect(isIpInCidr("172.16.5.1", "10.0.0.0/8")).toBe(false);
    });

    it("matches wildcard 0.0.0.0/0", () => {
      expect(isIpInCidr("192.168.1.1", "0.0.0.0/0")).toBe(true);
      expect(isIpInCidr("10.255.255.10", "0.0.0.0/0")).toBe(true);
    });

    it("handles invalid IP strings safely", () => {
      expect(isIpInCidr("", "10.0.0.0/8")).toBe(false);
      expect(isIpInCidr("invalid", "10.0.0.0/8")).toBe(false);
      expect(isIpInCidr("10.0.0.1", "invalid")).toBe(false);
    });
  });

  describe("splitAllowedIps", () => {
    it("splits comma, semicolon, newline, and spaces", () => {
      const raw = "10.255.255.1/32, 192.168.1.0/24;\n172.16.0.0/16";
      expect(splitAllowedIps(raw)).toEqual([
        "10.255.255.1/32",
        "192.168.1.0/24",
        "172.16.0.0/16"
      ]);
    });

    it("handles arrays", () => {
      expect(splitAllowedIps(["10.0.0.1/32", "192.168.0.0/16"])).toEqual([
        "10.0.0.1/32",
        "192.168.0.0/16"
      ]);
    });
  });

  describe("checkIperfServerRbac", () => {
    it("returns ok: true when server IP is in AllowedIPs", () => {
      const res = checkIperfServerRbac({
        serverIp: "10.255.255.10",
        serverPort: 5201,
        allowedIps: "10.255.255.0/24, 192.168.1.0/24",
        username: "user_test_01"
      });
      expect(res.ok).toBe(true);
      expect(res.serverIp).toBe("10.255.255.10");
      expect(res.serverPort).toBe(5201);
    });

    it("returns ok: false when server IP is not in AllowedIPs", () => {
      const res = checkIperfServerRbac({
        serverIp: "172.16.10.5",
        serverPort: 5201,
        allowedIps: "10.255.255.0/24, 192.168.1.0/24",
        username: "user_test_01"
      });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("user_test_01");
      expect(res.reason).toContain("172.16.10.5:5201");
      expect(res.reason).toContain("AllowedIPs");
    });

    it("returns ok: false when AllowedIPs is empty", () => {
      const res = checkIperfServerRbac({
        serverIp: "10.255.255.10",
        serverPort: 5201,
        allowedIps: "",
        username: "user_test_01"
      });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("未获取到任何 AllowedIPs 业务路由");
    });
  });

  describe("parseTargetHostPort", () => {
    it("parses full URL with custom port", () => {
      expect(parseTargetHostPort("http://10.255.255.10:8080/api/test")).toEqual({
        host: "10.255.255.10",
        port: 8080
      });
    });

    it("parses HTTPS URL with default 443", () => {
      expect(parseTargetHostPort("https://10.255.255.10/api/test")).toEqual({
        host: "10.255.255.10",
        port: 443
      });
    });

    it("parses host:port", () => {
      expect(parseTargetHostPort("10.255.255.10:9000")).toEqual({
        host: "10.255.255.10",
        port: 9000
      });
    });

    it("parses raw host with custom fallback defaultPort", () => {
      expect(parseTargetHostPort("10.255.255.10", 3000)).toEqual({
        host: "10.255.255.10",
        port: 3000
      });
    });
  });

  describe("checkTargetRbac", () => {
    it("checks target URL directly", () => {
      const res = checkTargetRbac({
        target: "http://10.255.255.10:8080/api/test",
        allowedIps: "10.255.255.0/24",
        username: "user_test_01",
        targetName: "业务服务"
      });
      expect(res.ok).toBe(true);
      expect(res.serverIp).toBe("10.255.255.10");
      expect(res.serverPort).toBe(8080);
      expect(res.targetName).toBe("业务服务");
    });

    it("blocks unauthorized target URL and includes targetName in reason", () => {
      const res = checkTargetRbac({
        target: "http://192.168.99.1:8080/api/test",
        allowedIps: "10.255.255.0/24",
        username: "user_test_01",
        targetName: "业务服务"
      });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("业务服务（192.168.99.1:8080）");
    });
  });
});

