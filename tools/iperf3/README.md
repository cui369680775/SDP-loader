# Bundled iperf3

Place iperf3 binaries here before building release bundles.

Expected paths:

- `tools/iperf3/linux-amd64/iperf3`
- `tools/iperf3/windows-amd64/iperf3.exe`

The Windows build may require runtime DLLs beside `iperf3.exe`. Keep those
DLLs in `tools/iperf3/windows-amd64`; release verification copies the whole
directory into `dist/windows-amd64`.

Build scripts will copy these files into:

- Linux Agent bundle: `dist/quic-remote-bundle-linux-amd64/iperf3`
- Windows local runtime: `dist/windows-amd64/iperf3.exe` and any sibling DLLs

If the file is absent, the Agent falls back to system `PATH`.
