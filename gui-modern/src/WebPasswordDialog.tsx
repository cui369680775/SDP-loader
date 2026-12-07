import { useState } from "react";
import { Alert, Form, Input, Modal, message } from "antd";
import { changeWebSecret } from "./webAuth";

type PasswordForm = { current: string; next: string; confirm: string };

export function WebPasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form] = Form.useForm<PasswordForm>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => {
    setError("");
    form.resetFields();
    onClose();
  };

  const submit = async () => {
    let values: PasswordForm;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (values.next !== values.confirm) {
      setError("两次输入的新密码不一致");
      return;
    }
    setBusy(true);
    setError("");
    const result = await changeWebSecret(values.current, values.next);
    setBusy(false);
    if (result.ok) {
      message.success("登录密码已修改");
      close();
      return;
    }
    setError(result.error || "修改失败");
  };

  return (
    <Modal
      open={open}
      title="修改登录密码"
      okText="保存"
      cancelText="取消"
      confirmLoading={busy}
      onOk={() => void submit()}
      onCancel={close}
      destroyOnClose
    >
      {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} /> : null}
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="current" label="当前密码" rules={[{ required: true, message: "请输入当前密码" }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="next"
          label="新密码"
          rules={[
            { required: true, message: "请输入新密码" },
            { min: 8, message: "新密码至少 8 位" }
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item name="confirm" label="确认新密码" rules={[{ required: true, message: "请再次输入新密码" }]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
