import { Alert, Button, Card, Divider, Modal, Space, Tag, Typography } from "antd";
import { ExclamationCircleOutlined, SafetyCertificateOutlined, SettingOutlined } from "@ant-design/icons";

const { Text, Paragraph } = Typography;

export interface RbacBlockModalProps {
  open: boolean;
  onClose: () => void;
  serverIp: string;
  serverPort: number;
  username: string;
  allowedIps: string[];
  controllerHost?: string;
  controllerPort?: number;
  onGoToAuthSettings?: () => void;
}

export function RbacBlockModal({
  open,
  onClose,
  serverIp,
  serverPort,
  username,
  allowedIps,
  controllerHost,
  controllerPort,
  onGoToAuthSettings
}: RbacBlockModalProps) {
  const targetText = `${serverIp || "未配置"}:${serverPort || 5201}`;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={680}
      title={
        <Space>
          <ExclamationCircleOutlined style={{ color: "#ff4d4f", fontSize: 20 }} />
          <Text strong style={{ fontSize: 16 }}>SDP RBAC 权限拦截：未授权访问 iperf server</Text>
        </Space>
      }
      footer={[
        onGoToAuthSettings ? (
          <Button key="settings" icon={<SettingOutlined />} onClick={() => { onClose(); onGoToAuthSettings(); }}>
            修改测试账号/控制器
          </Button>
        ) : null,
        <Button key="close" type="primary" danger onClick={onClose}>
          我知道了
        </Button>
      ]}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={16}>
        <Alert
          type="error"
          showIcon
          message="流量未被 SDP 隧道授权，已前置拦截执行"
          description={
            <span>
              检测到目标 iperf3 服务端地址 <strong>{targetText}</strong> 不在当前测试账号 <strong>{username}</strong> 的 SDP 策略授权范围内（未下发对应 AllowedIPs 业务路由）。若强行打流，流量将在客户端或 SDP 网关处被完全阻断。
            </span>
          }
        />

        <Card size="small" style={{ backgroundColor: "#fafafa" }}>
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <div>
              <Text type="secondary" style={{ width: 140, display: "inline-block" }}>目标服务：</Text>
              <Text strong copyable>{targetText}</Text>
            </div>
            <div>
              <Text type="secondary" style={{ width: 140, display: "inline-block" }}>当前测试账号：</Text>
              <Tag color="blue">{username}</Tag>
            </div>
            {controllerHost ? (
              <div>
                <Text type="secondary" style={{ width: 140, display: "inline-block" }}>认证控制器：</Text>
                <Text>{controllerHost}{controllerPort ? `:${controllerPort}` : ""}</Text>
              </div>
            ) : null}
            <div>
              <Text type="secondary" style={{ width: 140, display: "inline-block" }}>已下发 AllowedIPs：</Text>
              {allowedIps.length ? (
                <Space wrap size={[4, 4]}>
                  {allowedIps.map((cidr) => (
                    <Tag key={cidr} color="default">{cidr}</Tag>
                  ))}
                </Space>
              ) : (
                <Text type="danger">未获取到任何业务网段路由</Text>
              )}
            </div>
          </Space>
        </Card>

        <Divider style={{ margin: "4px 0" }} />

        <div>
          <Space align="center" style={{ marginBottom: 8 }}>
            <SafetyCertificateOutlined style={{ color: "#1677ff" }} />
            <Text strong>如何解决此问题（SDP 管理平台配置指引）：</Text>
          </Space>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            <ol style={{ paddingLeft: 20, margin: 0, lineHeight: 1.8 }}>
              <li>
                登录 SDP 管理控制台{controllerHost ? `（例如 http://${controllerHost}）` : ""}；
              </li>
              <li>
                进入 <strong>【应用管理】</strong>，新增或修改名为 <strong>iperf server</strong> 的应用：
                <ul>
                  <li>协议类型：勾选 <strong>UDP</strong> 与 <strong>TCP</strong>；</li>
                  <li>应用地址/IP：配置为 <strong>{serverIp || "iperf3 服务端 IP"}</strong>；</li>
                  <li>应用端口：配置为 <strong>{serverPort || 5201}</strong>；</li>
                </ul>
              </li>
              <li>
                进入 <strong>【策略管理】</strong> 或 <strong>【访问授权】</strong>，将该应用授权给账号 <strong>{username}</strong> 所在的用户组；
              </li>
              <li>
                发布策略后，在下方展开 <strong>【控制器与认证账号设置】</strong> 重新认证或刷新上下文，再发起验收。
              </li>
            </ol>
          </Paragraph>
        </div>
      </Space>
    </Modal>
  );
}
