export type BusinessErrorHint = {
  code: string;
  title: string;
  advice: string;
};

const KNOWN_HINTS: Record<string, BusinessErrorHint> = {
  "1112B0103": {
    code: "1112B0103",
    title: "请求参数校验失败",
    advice: "优先核对 accessPolicy 请求体里的 token、pubkey、riskData.devInfo、ipController、userId，以及是否使用了当前登录链路生成的 token。"
  },
  "1112B0201": {
    code: "1112B0201",
    title: "请求参数校验失败",
    advice: "通常是请求体字段缺失或类型不符合后端校验，建议对比 JMX 原始报文与工具实际请求报文。"
  }
};

export function splitBusinessCodes(text: string): string[] {
  const codes = new Set<string>();
  String(text || "").replace(/\b(\d{4}[A-Z]\d{4})\b/g, (_, code: string) => {
    codes.add(code);
    return code;
  });
  return [...codes];
}

export function explainBusinessError(text: string): BusinessErrorHint[] {
  return splitBusinessCodes(text).map((code) => (
    KNOWN_HINTS[code] || {
      code,
      title: "未内置含义的后端业务码",
      advice: "工具已保留后端原始错误信息。需要结合后端错误码表确认含义；排查时先查看失败上下文里的请求模板、实际接口、变量绑定和后端 message/data。"
    }
  ));
}
