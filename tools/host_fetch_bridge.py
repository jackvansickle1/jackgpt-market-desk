from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1] / "host-bridge"
REQUESTS = ROOT / "requests"
RESPONSES = ROOT / "responses"
LOG = ROOT / "bridge.log"
ALLOWED_HOSTS = {
    "stooq.com",
    "query1.finance.yahoo.com",
    "www.sec.gov",
    "data.sec.gov",
    "feeds.finance.yahoo.com",
    "html.duckduckgo.com",
}
MAX_BODY_BYTES = 6 * 1024 * 1024


def log(message: str) -> None:
    timestamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(f"{timestamp} {message}\n")


def atomic_json(path: Path, payload: dict) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(path)


def allowed_url(url: str) -> bool:
    parsed = urllib.parse.urlparse(url)
    return parsed.scheme == "https" and (parsed.hostname or "").lower() in ALLOWED_HOSTS


def handle_request(path: Path) -> None:
    response_path = RESPONSES / path.name
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        request_id = payload.get("id")
        url = str(payload.get("url") or "")
        method = str(payload.get("method") or "GET").upper()
        timeout = max(1.0, min(float(payload.get("timeout") or 8.0), 30.0))
        headers = payload.get("headers") if isinstance(payload.get("headers"), dict) else {}

        if not request_id or path.name != f"{request_id}.json":
            raise ValueError("request id mismatch")
        if method != "GET":
            raise ValueError("only GET requests are supported")
        if not allowed_url(url):
            raise ValueError("url is not on the finance allowlist")

        request = urllib.request.Request(
            url,
            headers={
                key: str(value)
                for key, value in headers.items()
                if key.lower() in {"user-agent", "accept"}
            },
            method="GET",
        )

        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read(MAX_BODY_BYTES + 1)
                status = response.status
                response_headers = dict(response.headers.items())
        except urllib.error.HTTPError as error:
            body = error.read(MAX_BODY_BYTES + 1)
            status = error.code
            response_headers = dict(error.headers.items())

        if len(body) > MAX_BODY_BYTES:
            raise ValueError("response body exceeded bridge size limit")

        atomic_json(
            response_path,
            {
                "status_code": status,
                "headers": response_headers,
                "body_b64": base64.b64encode(body).decode("ascii"),
            },
        )
        log(f"fetched {url} status={status}")
    except Exception as error:
        atomic_json(response_path, {"error": f"{type(error).__name__}: {error}"})
        log(f"error {path.name}: {type(error).__name__}: {error}")
    finally:
        try:
            path.unlink()
        except FileNotFoundError:
            pass


def main() -> None:
    REQUESTS.mkdir(parents=True, exist_ok=True)
    RESPONSES.mkdir(parents=True, exist_ok=True)
    log("host fetch bridge started")
    while True:
        for request_path in sorted(REQUESTS.glob("*.json"), key=lambda item: item.stat().st_mtime):
            handle_request(request_path)
        time.sleep(0.05)


if __name__ == "__main__":
    main()
