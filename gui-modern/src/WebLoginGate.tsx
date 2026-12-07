import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Form, Input, Spin, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { fetchWebSession, loginWeb, setWebLoginRequired } from "./webAuth";
import { installWebSessionGuard, WEB_AUTH_LOST_EVENT } from "./webSessionGuard";
import { isWebMode } from "./webMode";

type GateState = "checking" | "login" | "ready";

/**
 * Web 模式的登录闸门。桌面模式直接放行。
 *
 * 许可证检查与配置加载放在下一层 WebLicenseGate：没有许可证时 /api/web/model
 * 会返回 503，必须先完成授权再 hydrate。
 */
export function WebLoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>(() => (isWebMode() ? "checking" : "ready"));
  const [defaultUser, setDefaultUser] = useState("admin");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const startedRef = useRef(false);

  useEffect(() => {
    if (state !== "checking" || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      const session = await fetchWebSession();
      setWebLoginRequired(session.required);
      if (session.user) setDefaultUser(session.user);
      setState(session.required && !session.authenticated ? "login" : "ready");
    })();
  }, [state]);

  // 会话过期或服务端密码变更后，把操作者带回登录页，而不是让页面继续报 401。
  useEffect(() => {
    if (!isWebMode()) return;
    installWebSessionGuard();
    const onLost = () => {
      setError("会话已过期，请重新登录");
      setState("login");
    };
    window.addEventListener(WEB_AUTH_LOST_EVENT, onLost);
    return () => window.removeEventListener(WEB_AUTH_LOST_EVENT, onLost);
  }, []);

  const submit = useCallback(async (values: { user: string; secret: string }) => {
    setBusy(true);
    setError("");
    const result = await loginWeb(values.user.trim(), values.secret);
    if (result.ok) {
      setState("ready");
    } else {
      setError(result.error || "登录失败");
    }
    setBusy(false);
  }, []);

  if (state === "ready") return <>{children}</>;
  if (state === "checking") {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f5f7fa"
      }}
    >
      <Card style={{ width: 380 }}>
        <Typography.Title level={4} style={{ marginBottom: 4 }}>
          SDP 性能测试平台
        </Typography.Title>
        <Typography.Paragraph type="secondary">
          请使用管理账号登录。密码可在登录后从右上角菜单修改。
        </Typography.Paragraph>
        {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} /> : null}
        <Form layout="vertical" onFinish={submit} initialValues={{ user: defaultUser }}>
          <Form.Item name="user" label="账号" rules={[{ required: true, message: "请输入账号" }]}>
            <Input prefix={<UserOutlined />} autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="secret" label="密码" rules={[{ required: true, message: "请输入密码" }]}>
            <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={busy}>
            登录
          </Button>
        </Form>
      </Card>
    </div>
  );
}
