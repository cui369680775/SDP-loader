import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Empty, message, Modal, Space, Spin, Table, Tag, Typography } from "antd";
import { FileProtectOutlined, ReloadOutlined, UploadOutlined } from "@ant-design/icons";
import { Field, FieldGrid, Section, Stack } from "./ui/Layout";
import {
  evaluateLicense,
  isLicenseBlocking,
  listLicenseRecords,
  type LicenseRecord,
  type LicenseState
} from "./licenseStatus";
import {
  importLicenseFromText,
  isDesktopShell,
  readLicenseFile,
  readLicenseStartupFailure,
  restartLocalServices
} from "./licenseBridge";
import { WebLicensePanel } from "./WebLicensePanel";
import { isWebMode } from "./webMode";

const { Text, Paragraph } = Typography;

const STATE_META: Record<LicenseState, { color: string; label: string }> = {
  valid: { color: "success", label: "已授权" },
  missing: { color: "error", label: "未授权" },
  malformed: { color: "error", label: "许可证无效" },
  expired: { color: "error", label: "已过期" },
  not_yet_valid: { color: "warning", label: "未生效" },
  invalid_signature: { color: "error", label: "签名不匹配" },
  rejected: { color: "error", label: "服务拒绝启动" }
};

const RECORD_COLUMNS = [
  { title: "导入时间", dataIndex: "at", key: "at", width: 210 },
  { title: "许可证 ID", dataIndex: "license_id", key: "license_id", width: 190 },
  { title: "客户", dataIndex: "customer", key: "customer" },
  { title: "到期日期", dataIndex: "not_after", key: "not_after", width: 130 },
  {
    title: "文件路径",
    dataIndex: "path",
    key: "path",
    ellipsis: true,
    render: (value: string) => <Text type="secondary">{value}</Text>
  }
];

// Web 模式下授权是服务端文件 + 页面导入，不能走 Tauri 的文件对话框；
// 桌面壳仍使用原来的本地许可证页。
export function LicenseView() {
  if (isWebMode()) return <WebLicensePanel />;
  return <DesktopLicenseView />;
}

function DesktopLicenseView() {
  const [path, setPath] = useState("");
  const [content, setContent] = useState<string | null>(null);
  const [startupFailure, setStartupFailure] = useState("");
  const [records, setRecords] = useState<LicenseRecord[]>(() => listLicenseRecords());
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const desktop = isDesktopShell();

  const refresh = useCallback(async () => {
    const file = await readLicenseFile();
    setPath(file?.path ?? "");
    setContent(file ? file.content : null);
    setStartupFailure(await readLicenseStartupFailure());
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const evaluation = evaluateLicense(content, new Date(), startupFailure);
  const meta = STATE_META[evaluation.state];
  const payload = evaluation.payload;

  const restartServices = useCallback(async () => {
    setRestarting(true);
    const attemptedAt = Date.now();
    try {
      await restartLocalServices();
      message.success("本地服务已重启，许可证已生效");
    } catch (error) {
      const raw = (error as Error).message || String(error);
      // The bare "start failed on 18081" hides why: the Manager's own fatal
      // line (bad signature, backwards clock) is only in manager.log.
      const failure = await readLicenseStartupFailure(attemptedAt - 15000);
      const evaluation = failure ? evaluateLicense(content, new Date(), failure) : null;
      const reason = evaluation && evaluation.state !== "valid" ? evaluation.reason : "";
      message.error(`本地服务重启失败：${reason || raw}`);
    } finally {
      setRestarting(false);
      await refresh();
    }
  }, [content, refresh]);

  const handlePick = async (file?: File) => {
    if (!file) return;
    const raw = await file.text();
    setImporting(true);
    try {
      const outcome = await importLicenseFromText(raw);
      if (!outcome.ok) {
        message.error(outcome.error || "许可证导入失败");
        return;
      }
      if (outcome.warning) message.warning(outcome.warning);
      setRecords(listLicenseRecords());
      await refresh();
      message.success(
        isLicenseBlocking(outcome.incoming.state) ? "许可证已导入，重启本地服务后生效" : "许可证已导入"
      );
      Modal.confirm({
        title: "是否立即重启本地服务？",
        content: "重启后 Manager 与 Agent 会按新许可证重新校验。",
        okText: "立即重启",
        cancelText: "稍后",
        onOk: restartServices
      });
    } catch (error) {
      message.error(`导入失败：${(error as Error).message || String(error)}`);
    } finally {
      setImporting(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="license-page">
      <Card bordered={false} title={<Space><FileProtectOutlined />许可证授权</Space>}>
        <Stack>
          <Alert
            type={evaluation.state === "valid" ? "success" : evaluation.state === "not_yet_valid" ? "warning" : "error"}
            showIcon
            message={
              <Space>
                <Tag color={meta.color}>{meta.label}</Tag>
                {evaluation.state === "valid"
                  ? `许可证有效，剩余 ${evaluation.daysRemaining} 天`
                  : evaluation.reason}
              </Space>
            }
          />

          {!desktop && (
            <Alert
              type="info"
              showIcon
              message="当前以浏览器方式访问"
              description="读取与导入许可证文件需要以桌面版（sdp_perfload）运行。"
            />
          )}

          {loading ? (
            <Spin />
          ) : (
            <Section title="授权信息">
              <FieldGrid>
                <Field label="激活日期"><Text>{payload?.issued_at || "-"}</Text></Field>
                <Field label="生效日期"><Text>{evaluation.validFrom || "-"}</Text></Field>
                <Field label="到期日期"><Text>{evaluation.validUntil || "-"}</Text></Field>
                <Field label="剩余天数">
                  <Text>{evaluation.state === "valid" ? `${evaluation.daysRemaining} 天` : "-"}</Text>
                </Field>
                <Field label="客户名称"><Text>{payload?.customer || "-"}</Text></Field>
                <Field label="许可证 ID"><Text copyable>{payload?.license_id || "-"}</Text></Field>
              </FieldGrid>
              <Paragraph type="secondary" style={{ marginBottom: 0, marginTop: 12 }}>
                许可证文件：{path || "（未找到）"}
                {startupFailure ? `；最近一次服务拒绝启动原因：${startupFailure}` : ""}
              </Paragraph>
            </Section>
          )}

          <Space>
            <Button
              type="primary"
              icon={<UploadOutlined />}
              disabled={!desktop}
              loading={importing}
              onClick={() => inputRef.current?.click()}
            >
              导入许可证
            </Button>
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void refresh()}>
              刷新状态
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={restarting}
              disabled={!desktop}
              onClick={() => void restartServices()}
            >
              重启本地服务
            </Button>
          </Space>
          <input
            ref={inputRef}
            type="file"
            accept=".dat,application/json,text/plain"
            style={{ display: "none" }}
            onChange={(event) => void handlePick(event.target.files?.[0])}
          />

          <Section title="授权记录">
            {records.length === 0 ? (
              <Empty description="暂无导入记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <Table
                rowKey={(row) => `${row.at}-${row.license_id}`}
                size="small"
                pagination={false}
                columns={RECORD_COLUMNS}
                dataSource={records}
              />
            )}
          </Section>

          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            授权方式：离线时间授权。Manager 与 Agent 启动时校验签名与有效期，许可证缺失、过期、签名不符或系统时间回拨都会拒绝启动。
          </Paragraph>
        </Stack>
      </Card>
    </div>
  );
}
