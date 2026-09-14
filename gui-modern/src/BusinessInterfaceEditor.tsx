import { Button, Card, Checkbox, Input, Modal, Select, Space, Table, Typography } from "antd";
import type { BusinessInterface } from "./types";

const { Text } = Typography;

type BusinessInterfaceEditorProps = {
  editingBusinessInterface: BusinessInterface | null;
  businessInterfaceModalOpen: boolean;
  setEditingBusinessInterface: (value: BusinessInterface) => void;
  onClose: () => void;
  onSave: () => void;
  addBusinessExtractor: () => void;
  updateBusinessExtractor: (index: number, patch: Record<string, unknown>) => void;
  parseObjectText: (text: string, fieldName: string) => unknown;
};

export function BusinessInterfaceEditor({
  editingBusinessInterface,
  businessInterfaceModalOpen,
  setEditingBusinessInterface,
  onClose,
  onSave,
  addBusinessExtractor,
  updateBusinessExtractor,
  parseObjectText
}: BusinessInterfaceEditorProps) {
  return (
      <Modal
        title="业务接口编辑"
        open={businessInterfaceModalOpen}
        onCancel={onClose}
        onOk={onSave}
        width={900}
        okText="保存"
        cancelText="取消"
      >
        {editingBusinessInterface && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Input addonBefore="接口ID" value={editingBusinessInterface.id} style={{ width: 260 }} disabled />
              <Input addonBefore="名称" value={editingBusinessInterface.name} style={{ width: 300 }} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, name: e.target.value })} />
              <Select
                value={editingBusinessInterface.kind}
                style={{ width: 130 }}
                options={[{ label: "HTTP", value: "http" }, { label: "下载", value: "download" }, { label: "上传", value: "upload" }]}
                onChange={(v) => setEditingBusinessInterface({ ...editingBusinessInterface, kind: v })}
              />
              <Select
                value={editingBusinessInterface.method}
                style={{ width: 110 }}
                options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))}
                onChange={(v) => setEditingBusinessInterface({ ...editingBusinessInterface, method: v })}
              />
            </Space>
            <Input addonBefore="业务URL" value={editingBusinessInterface.url} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, url: e.target.value })} />
            <Space wrap>
              <Text strong>请求 Content-Type</Text>
              <Select
                style={{ width: 230 }}
                value={editingBusinessInterface.content_type || "auto"}
                options={[
                  { label: "自动（有 Body 时 JSON）", value: "auto" },
                  { label: "application/json", value: "json" },
                  { label: "application/x-www-form-urlencoded", value: "form-urlencoded" },
                  { label: "text/plain", value: "text" },
                  { label: "不自动设置", value: "none" }
                ]}
                onChange={(value) => setEditingBusinessInterface({ ...editingBusinessInterface, content_type: value === "auto" ? undefined : value as NonNullable<BusinessInterface["content_type"]> })}
              />
            </Space>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Card size="small" title="Headers(JSON对象)">
                <Input.TextArea
                  rows={7}
                  value={JSON.stringify(editingBusinessInterface.headers || {}, null, 2)}
                  onChange={(e) => {
                    try {
                      setEditingBusinessInterface({ ...editingBusinessInterface, headers: parseObjectText(e.target.value, "Headers") as Record<string, string> });
                    } catch {
                      setEditingBusinessInterface({ ...editingBusinessInterface, headers: editingBusinessInterface.headers || {} });
                    }
                  }}
                />
              </Card>
              <Card size="small" title="Cookies(JSON对象)">
                <Input.TextArea
                  rows={7}
                  value={JSON.stringify(editingBusinessInterface.cookies || {}, null, 2)}
                  onChange={(e) => {
                    try {
                      setEditingBusinessInterface({ ...editingBusinessInterface, cookies: parseObjectText(e.target.value, "Cookies") as Record<string, string> });
                    } catch {
                      setEditingBusinessInterface({ ...editingBusinessInterface, cookies: editingBusinessInterface.cookies || {} });
                    }
                  }}
                />
              </Card>
            </div>
            <Card size="small" title="请求 Body 模板">
              <Input.TextArea rows={8} value={editingBusinessInterface.body || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, body: e.target.value })} />
            </Card>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Card size="small" title="断言规则">
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Input
                    addonBefore="HTTP状态码"
                    value={(editingBusinessInterface.validation?.status_codes || [200]).join(",")}
                    onChange={(e) => setEditingBusinessInterface({
                      ...editingBusinessInterface,
                      validation: {
                        ...(editingBusinessInterface.validation || {}),
                        status_codes: e.target.value.split(",").map((item) => Number(item.trim())).filter(Boolean)
                      }
                    })}
                  />
                  <Input.TextArea
                    rows={4}
                    placeholder="响应必须包含的文本，每行一条"
                    value={(editingBusinessInterface.validation?.contains || []).join("\n")}
                    onChange={(e) => setEditingBusinessInterface({
                      ...editingBusinessInterface,
                      validation: {
                        ...(editingBusinessInterface.validation || {}),
                        contains: e.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
                      }
                    })}
                  />
                  <Input.TextArea
                    rows={4}
                    placeholder='JSON 等值断言，例如 {"$.code":"0"}'
                    value={JSON.stringify(editingBusinessInterface.validation?.json_equals || {}, null, 2)}
                    onChange={(e) => {
                      try {
                        setEditingBusinessInterface({
                          ...editingBusinessInterface,
                          validation: {
                            ...(editingBusinessInterface.validation || {}),
                            json_equals: parseObjectText(e.target.value, "JSON 等值断言") as Record<string, string>
                          }
                        });
                      } catch {
                        setEditingBusinessInterface({ ...editingBusinessInterface });
                      }
                    }}
                  />
                </Space>
              </Card>
              <Card size="small" title="上传/下载配置">
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Input addonBefore="上传字段" value={editingBusinessInterface.upload?.field_name || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), field_name: e.target.value } })} />
                  <Input addonBefore="文件路径" value={editingBusinessInterface.upload?.file_path || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), file_path: e.target.value } })} />
                  <Input addonBefore="文件名" value={editingBusinessInterface.upload?.file_name || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), file_name: e.target.value } })} />
                  <Checkbox checked={Boolean(editingBusinessInterface.download?.save_body)} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, download: { ...(editingBusinessInterface.download || {}), save_body: e.target.checked } })}>保存下载响应体统计</Checkbox>
                </Space>
              </Card>
            </div>
            <Card size="small" title="响应提取变量" extra={<Button size="small" onClick={addBusinessExtractor}>添加变量</Button>}>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                pagination={false}
                dataSource={editingBusinessInterface.extractors || []}
                locale={{ emptyText: "暂无提取变量" }}
                columns={[
                  { title: "变量名", width: 180, render: (_, row, index) => <Input value={row.name} onChange={(e) => updateBusinessExtractor(index, { name: e.target.value })} /> },
                  {
                    title: "来源",
                    width: 130,
                    render: (_, row, index) => (
                      <Select
                        value={row.from || "json"}
                        style={{ width: 110 }}
                        options={[{ label: "JSON", value: "json" }, { label: "Header", value: "header" }, { label: "Body", value: "body" }]}
                        onChange={(v) => updateBusinessExtractor(index, { from: v })}
                      />
                    )
                  },
                  { title: "路径/规则", render: (_, row, index) => <Input value={row.path} placeholder="$.data.token / Set-Cookie / contains:OK" onChange={(e) => updateBusinessExtractor(index, { path: e.target.value })} /> },
                  {
                    title: "操作",
                    width: 90,
                    render: (_, row, index) => <Button danger size="small" onClick={() => setEditingBusinessInterface({ ...editingBusinessInterface, extractors: (editingBusinessInterface.extractors || []).filter((_, i) => i !== index) })}>删除</Button>
                  }
                ]}
              />
            </Card>
          </Space>
        )}
      </Modal>
  );
}
