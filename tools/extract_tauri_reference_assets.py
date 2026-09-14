#!/usr/bin/env python3
"""Save the frontend assets served by a Tauri WebView DevTools endpoint.

The script is intentionally read-only with respect to the target application. It
uses Runtime.evaluate only to fetch assets already loaded by the page, then
writes a local evidence copy for comparison with source builds.
"""

from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen

import websocket


def evaluate(connection: websocket.WebSocket, expression: str, message_id: int) -> str:
    connection.send(
        json.dumps(
            {
                "id": message_id,
                "method": "Runtime.evaluate",
                "params": {"expression": expression, "awaitPromise": True, "returnByValue": True},
            }
        )
    )
    while True:
        response = json.loads(connection.recv())
        if response.get("id") != message_id:
            continue
        if "error" in response:
            raise RuntimeError(response["error"])
        result = response.get("result", {}).get("result", {})
        if "exceptionDetails" in response.get("result", {}):
            raise RuntimeError(response["result"]["exceptionDetails"])
        return result.get("value", "")


def safe_asset_name(url: str) -> str:
    path = urlparse(url).path.strip("/") or "index.html"
    return path.replace("/", "__")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()

    with urlopen(f"http://127.0.0.1:{args.port}/json", timeout=10) as response:
        pages = json.load(response)
    page = next((item for item in pages if item.get("type") == "page"), None)
    if not page:
        raise RuntimeError("No debuggable page was found")

    connection = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=30)
    try:
        raw_urls = evaluate(
            connection,
            "JSON.stringify([...new Set([location.href, ...performance.getEntriesByType('resource').map((entry) => entry.name)])])",
            1,
        )
        urls = json.loads(raw_urls)
        asset_urls = [url for url in urls if urlparse(url).hostname == "tauri.localhost"]
        args.output_dir.mkdir(parents=True, exist_ok=True)
        manifest: list[dict[str, str | int]] = []
        for index, url in enumerate(asset_urls, start=2):
            raw_asset = evaluate(
                connection,
                """(async () => {
                    const response = await fetch(%s);
                    const bytes = new Uint8Array(await response.arrayBuffer());
                    let binary = '';
                    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
                    }
                    return JSON.stringify({
                        status: response.status,
                        contentType: response.headers.get('content-type'),
                        base64: btoa(binary),
                    });
                })()"""
                % json.dumps(url),
                index,
            )
            asset = json.loads(raw_asset)
            content = base64.b64decode(asset["base64"])
            name = safe_asset_name(url)
            (args.output_dir / name).write_bytes(content)
            manifest.append(
                {
                    "url": url,
                    "path": name,
                    "status": asset["status"],
                    "contentType": asset["contentType"] or "",
                    "bytes": len(content),
                }
            )
        (args.output_dir / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    finally:
        connection.close()


if __name__ == "__main__":
    main()
