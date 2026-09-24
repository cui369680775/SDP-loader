const fs = require('fs');

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function testUI() {
  console.log('=== 连接桌面 UI 并测试交互 ===');
  const targets = await (await fetch('http://127.0.0.1:9233/json')).json();
  const page = targets.find(p => p.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);

  let reqId = 1;
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++reqId;
      const handler = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.id === id) {
            ws.removeEventListener('message', handler);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch (e) {
          reject(e);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalExpr(expr) {
    const res = await send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error(JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value;
  }

  async function takeScreenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const path = `d:/性能脚本优化/quic-loader/${name}`;
    fs.writeFileSync(path, Buffer.from(shot.data, 'base64'));
    console.log(`[截图保存] ${path}`);
    return path;
  }

  console.log('1. 点击“100 用户”预设按钮...');
  const click100Result = await evalExpr(`
    (() => {
      const btns = Array.from(document.querySelectorAll("button, span"));
      const btn = btns.find(b => b.innerText && b.innerText.trim() === "100 用户");
      if (btn) {
        btn.click();
        return "Clicked 100 用户";
      }
      return "Button not found";
    })()
  `);
  console.log('点击结果:', click100Result);
  await sleep(800);

  console.log('2. 读取分摊提示文本...');
  const splitText = await evalExpr(`
    (() => {
      const elements = Array.from(document.querySelectorAll("*"));
      const el = elements.find(e => e.innerText && e.innerText.includes("每个 Agent 平均分摊约"));
      return el ? el.innerText.trim() : "未找到分摊提示";
    })()
  `);
  console.log('当前分摊提示:', splitText);

  console.log('3. 点击“立即刷新”按钮...');
  const refreshResult = await evalExpr(`
    (() => {
      const btns = Array.from(document.querySelectorAll("button"));
      const btn = btns.find(b => b.innerText && b.innerText.includes("立即刷新"));
      if (btn) {
        btn.click();
        return "Clicked 立即刷新";
      }
      return "Button not found";
    })()
  `);
  console.log('刷新按钮点击结果:', refreshResult);
  await sleep(1000);

  console.log('4. 检查是否有 Ant Design message 提示出现...');
  const messageText = await evalExpr(`
    (() => {
      const msgs = Array.from(document.querySelectorAll(".ant-message-notice-content"));
      return msgs.map(m => m.innerText.trim());
    })()
  `);
  console.log('页面提示信息:', messageText);

  await takeScreenshot('real_op_3_ui_interacted.png');
  ws.close();
  console.log('=== 交互测试完成 ===');
}

testUI().catch(console.error);
