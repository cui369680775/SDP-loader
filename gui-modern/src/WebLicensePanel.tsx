import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Descriptions, Input, Space, Tag, Typography, Upload, message } from "antd";
import { InboxOutlined } from "@ant-design/icons";
import { fetchWebLicense, uploadWebLicense, type WebLicenseStatus } from "./webLicense";

/**
 * Web 模式的 License 面板：展示当前授权并在页面导入/替换 license.dat。
 * 同时被启动闸门（WebLicenseGate）和“License授权”页面复用。
 */
export function WebLicensePanel({ onActivated }: { onActivated?: () => void }) {
  const [status, setStatus] = useState<WebLicenseStatus | null>(null);
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setStatus(await fetchWebLicense());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const submit = useCallback(async () => {
    const raw = content.trim();
    if (!raw) {
      setError("请先选择或粘贴 license.dat 内容");
      return;
    }
    setBusy(true);
    setError("");
    const result = await uploadWebLicense(raw);
    setBusy(false);
    if (result.ok) {
      message.success("许可证导入成功");
      setContent("");
      setStatus(result.status || (await fetchWebLicense()));
      onActivated?.();
    } else {
      setError(result.error || "导入失败");
    }
  }, [content, onActivated]);

  return (
    <Card
      title="License 授权"
      extra={
        status ? (
          <Tag color={status.valid ? "green" : "red"}>{status.valid ? "已授权" : "未授权"}</Tag>
        ) : null
      }
    >
      <Space direction="vertical" size={16} style={{ width: "100%" }}>
        {status?.valid ? (
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="许可证 ID">{status.license_id || "-"}</Descriptions.Item>
            <Descriptions.Item label="客户">{status.customer || "-"}</Descriptions.Item>
            <Descriptions.Item label="到期日期">{status.not_after || "-"}</Descriptions.Item>
            <Descriptions.Item label="剩余天数">
              {typeof status.days_remaining === "number" ? `${status.days_remaining} 天` : "-"}
            </Descriptions.Item>
          </Descriptions>
        ) : (
          <Alert
            type="warning"
            showIcon
            message="当前没有可用的许可证"
            description={status?.error || "导入 license.dat 后即可使用全部功能。"}
          />
        )}

        <Upload.Dragger
          accept=".dat,.txt,.json"
          showUploadList={false}
          beforeUpload={(file) => {
            void file
              .text()
              .then((text) => {
                setContent(text);
                setError("");
              })
              .catch(() => setError("读取文件失败"));
            return false;
          }}
        >
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p className="ant-upload-text">点击或拖拽 license.dat 到此处</p>
          <p className="ant-upload-hint">文件只会在本机浏览器中读取，校验通过后写入 Manager 的 work-dir。</p>
        </Upload.Dragger>

        <Input.TextArea
          rows={5}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder="也可以直接粘贴 license.dat 内容"
        />

        {error ? <Alert type="error" showIcon message={error} /> : null}

        <Space>
          <Button type="primary" loading={busy} onClick={submit}>
            导入许可证
          </Button>
          <Button onClick={() => void reload()}>刷新状态</Button>
        </Space>

        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          许可证与安装包分离：换机器、续期都只需在这里重新导入，不需要重新安装服务。
        </Typography.Paragraph>
      </Space>
    </Card>
  );
}
