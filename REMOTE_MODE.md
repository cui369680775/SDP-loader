# Remote Mode (Linux Agent)

## 1) Build Linux binaries on Windows

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\build-linux-bundle.ps1
```

Output directory:

`D:\性能脚本优化\quic-loader\dist\quic-remote-bundle-linux-amd64`

Contains:
- `quic-loader`
- `quic-remote-agent`
- `run-agent.sh`

## 2) Deploy on Linux load host

Copy the whole `quic-remote-bundle-linux-amd64` folder to Linux, then:

```bash
cd quic-remote-bundle-linux-amd64
chmod +x quic-loader quic-remote-agent run-agent.sh
./run-agent.sh
```

Default listen address:
- `:18080`

Health check:

```bash
curl http://127.0.0.1:18080/health
```

## 3) GUI remote execution

In `quic-loader-gui-v6.ps1`:
- Enable `远程模式`
- Set `远程地址` (example: `http://192.168.91.249:18080`)
- Set polling frequency (`5s` / `10s`)
- Click `开始压测`

GUI will:
- send CSV + scenario content to remote agent
- remote-start the job
- poll `/api/run/{job_id}/status` and show live metrics

## 4) API (for automation)

- `POST /api/run/start`
- `GET /api/run/{job_id}/status`
- `POST /api/run/{job_id}/stop`
- `GET /api/run/list`
- `GET /health`

`status` response contains:
- `status` (`running` / `done` / `failed`)
- `logs`
- `summary` (prefers `live_summary.json`, falls back to `summary.json`)

## 5) Agent manager (optional, recommended for team usage)

For multi-agent team usage, start `quic-agent-manager` on an operator machine:

Windows:

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\run-agent-manager.ps1
```

Linux (from bundle directory):

```bash
./run-manager.sh
```

Manager default address:

- `http://127.0.0.1:18081`

Manager APIs:

- `GET /health`
- `POST /api/agent/deploy` (deploy quic-remote-agent by SSH account/password)
- `GET /api/agent/list`
- `POST /api/agent/refresh`
- `POST /api/local-agent/ensure` (auto-start local quic-remote-agent for Web local run)

In GUI V6:

1. Open `Agent管理`
2. Fill manager address
3. Fill Linux host + SSH account/password + agent port
4. Click `保存并部署`
5. In `执行计划` select agents and choose split mode
