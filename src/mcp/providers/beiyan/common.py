import base64
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

from mcp.common import DEFAULT_ASSET_DIR, safe_path

logger = logging.getLogger(__name__)


def _now_tag() -> str:
    """本地时间戳（精确到毫秒），用于请求链路的实时打印。"""
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def _debug_log(message: str) -> None:
    """MIGU_DEBUG=1 时打印带时间戳的调试信息（logger.info 同时生效）。"""
    line = f"[{_now_tag()}] {message}"
    logger.info(line)
    if os.getenv("MIGU_DEBUG", "").strip().lower() in {"1", "true", "yes"}:
        print(line, flush=True)

# ---------------------------------------------------------------------------
# 咪咕 AIGC 生产管线配置
# ---------------------------------------------------------------------------
MIGU_BASE_URL = os.getenv(
    "MIGU_BASE_URL", "https://36.155.97.7:4433"
).rstrip("/")
MIGU_APP_ID = os.getenv("MIGU_APP_ID", "")
MIGU_APP_SECRET = os.getenv("MIGU_APP_SECRET", "")
# 各接口必填的 uid 字段，业务方可自定义
MIGU_UID = os.getenv("MIGU_UID", "mcp")
MIGU_REQUEST_TIMEOUT_SECONDS = float(
    os.getenv("MOVIE_MCP_MIGU_REQUEST_TIMEOUT_SECONDS", "120")
)
# 生产环境证书不受信时可设为 1 跳过校验（仅限测试/内网）
MIGU_INSECURE_SSL = os.getenv("MIGU_INSECURE_SSL", "").lower() in {
    "1", "true", "yes", "on"
}

TASK_QUERY_PATH = "/portal/api/v1/task/query"

# ---------------------------------------------------------------------------
# HMAC-SHA1 签名（依据文档 2.2 URL请求鉴权 与附录 3.1 签名方法）
# ---------------------------------------------------------------------------
def _percent_encode(value: str) -> str:
    # RFC3986：A-Z a-z 0-9 - _ . ~ 不编码，空格编码为 %20
    return urllib.parse.quote(str(value), safe="")


def _migu_credentials() -> tuple[str, str]:
    app_id = MIGU_APP_ID
    app_secret = MIGU_APP_SECRET
    if not app_id or not app_secret:
        raise RuntimeError(
            "MCP 服务未配置 MIGU_APP_ID / MIGU_APP_SECRET"
        )
    return app_id, app_secret


def _signed_params(path: str, method: str = "POST") -> dict[str, str]:
    """Generate shared Beiyan HMAC-SHA1 authentication parameters."""
    app_id, app_secret = _migu_credentials()
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    params = {
        "AppId": app_id,
        "Timestamp": timestamp,
        "SignatureMethod": "HmacSHA1",
        "SignatureNonce": str(uuid.uuid4()),
        "SignatureVersion": "V1.0",
    }
    # 1. 规范化查询串：按参数名字典序排序后 percentEncode 并用 & 连接
    canonical = "&".join(
        f"{_percent_encode(name)}={_percent_encode(value)}"
        for name, value in sorted(params.items())
    )
    # 2. StringToSign = HTTPMethod\n percentEncode(path)\n SHA256(canonical)
    string_to_sign = (
        f"{method.upper()}\n{_percent_encode(path)}\n"
        f"{hashlib.sha256(canonical.encode('utf-8')).hexdigest()}"
    )
    # 3. HMAC-SHA1，密钥为 "BC_SIGNATURE&" + AppSecret
    signature = hmac.new(
        f"BC_SIGNATURE&{app_secret}".encode("utf-8"),
        string_to_sign.encode("utf-8"),
        hashlib.sha1,
    ).hexdigest()
    params["Signature"] = signature
    return params


def build_signed_url(path: str, method: str = "POST") -> str:
    """按文档 2.2/3.1 生成带签名公共参数的完整请求 URL。"""
    query = urllib.parse.urlencode(_signed_params(path, method))
    return f"{MIGU_BASE_URL}{path}?{query}"


def _ssl_context() -> ssl.SSLContext | None:
    if MIGU_INSECURE_SSL:
        return ssl._create_unverified_context()
    return None


# ---------------------------------------------------------------------------
# HTTP 请求与任务轮询
# ---------------------------------------------------------------------------
def migu_post(path: str, body: dict | None = None) -> dict:
    """向咪咕管线发送带签名的 POST JSON 请求并返回解析后的响应。"""
    url = build_signed_url(path, method="POST")
    request_body = body or {}
    request_body_text = json.dumps(
        request_body, ensure_ascii=False, separators=(",", ":")
    )
    data = request_body_text.encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    is_query = path == TASK_QUERY_PATH
    if not is_query:
        logger.info(
            "asset_provider_request provider=beiyan method=POST path=%s body=%s",
            path,
            request_body_text,
        )
    try:
        with urllib.request.urlopen(
            request,
            timeout=MIGU_REQUEST_TIMEOUT_SECONDS,
            context=_ssl_context(),
        ) as response:
            response_body = response.read().decode(errors="replace")
            result = json.loads(response_body)
            if not is_query:
                logger.info(
                    "asset_provider_response result=success provider=beiyan "
                    "method=POST path=%s status_code=%s body=%s",
                    path,
                    response.status,
                    response_body,
                )
            return result
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")
        logger.error(
            "asset_provider_response result=failed provider=beiyan "
            "method=POST path=%s status_code=%s body=%s",
            path,
            exc.code,
            detail,
        )
        raise RuntimeError(
            f"咪咕管线 HTTP {exc.code} ({path}): {detail}"
        ) from exc
    except TimeoutError as exc:
        logger.exception(
            "asset_provider_response result=failed provider=beiyan "
            "method=POST path=%s error_type=timeout error=%s",
            path,
            exc,
        )
        raise TimeoutError(
            f"等待咪咕管线响应超过 {MIGU_REQUEST_TIMEOUT_SECONDS:g} 秒"
        ) from exc
    except Exception as exc:
        logger.exception(
            "asset_provider_response result=failed provider=beiyan "
            "method=POST path=%s error_type=%s error=%s",
            path,
            type(exc).__name__,
            exc,
        )
        raise


def _create_ok(result: dict, path: str) -> dict:
    code = str(result.get("code", ""))
    if code not in {"SUCCESS", "200"}:
        message = result.get("message") or result.get("massge") or ""
        logger.error(
            "asset_provider_task result=failed provider=beiyan "
            "path=%s code=%s message=%s body=%s",
            path,
            code,
            message,
            json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        )
        raise RuntimeError(
            f"咪咕管线创建任务失败 ({path}): code={code} {message}"
        )
    data = result.get("data") or {}
    task_id = data.get("taskId") if isinstance(data, dict) else None
    if not task_id:
        logger.error(
            "asset_provider_task result=failed provider=beiyan "
            "path=%s error=missing_task_id body=%s",
            path,
            json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        )
        raise RuntimeError(f"咪咕管线响应缺少 taskId ({path}): {result}")
    return data


def migu_query_task(task_id: str) -> dict:
    """调用任务查询接口，返回完整响应。"""
    return migu_post(TASK_QUERY_PATH, {"taskId": task_id})


def migu_request_and_poll(
    path: str,
    body: dict,
    timeout: float = 600,
    poll_interval: float = 2,
) -> dict:
    """创建异步任务并轮询 /task/query，直到 SUCCESS 或失败。

    返回任务成功时的 data 对象（通常包含 files/taskId/taskStatus）。
    """
    if timeout <= 0 or poll_interval <= 0:
        raise ValueError("timeout 和 poll_interval 必须大于 0")
    result = migu_post(path, body)
    data = _create_ok(result, path)
    task_id = data["taskId"]
    _debug_log(f"任务已创建 {path} taskId={task_id}，开始轮询"
               f"（间隔 {poll_interval:g} 秒，超时 {timeout:g} 秒）")
    deadline = time.monotonic() + timeout
    # A newly created Beiyan task can briefly report a parameter error before
    # transitioning to WAITING. Keep the bounded retry used by the known-good
    # reference service without hiding persistent task failures.
    transient_failures = 0
    max_attempts = max(1, int(timeout / poll_interval) + 2)
    for _attempt in range(max_attempts):
        query = migu_query_task(task_id)
        status = query.get("status")
        _debug_log(f"轮询 taskId={task_id} status={status}")
        if status in ("SUCCESS", "FAILURE"):
            logger.info(
                "asset_provider_response result=success provider=beiyan "
                "method=POST path=%s status_code=200 body=%s",
                TASK_QUERY_PATH,
                json.dumps(query, ensure_ascii=False, separators=(",", ":")),
            )
        if status == "SUCCESS":
            return query.get("data") or {}
        if status == "FAILURE":
            raw_data = query.get("data")
            data_obj = raw_data or {}
            if (
                raw_data is None
                and query.get("message") == "请求参数错误"
                and transient_failures < 3
                and time.monotonic() < deadline
            ):
                transient_failures += 1
                _debug_log(
                    "任务查询暂时返回请求参数错误，将重试"
                    f"（{transient_failures}/3）"
                )
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                time.sleep(min(poll_interval, remaining))
                continue
            error = ""
            if isinstance(data_obj, dict):
                error = (
                    data_obj.get("errorMsg")
                    or data_obj.get("message")
                    or data_obj.get("code")
                    or ""
                )
            raise RuntimeError(
                f"咪咕任务 {task_id} 失败: "
                f"{error or query.get('message') or '未知错误'}"
            )
        transient_failures = 0
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        time.sleep(min(poll_interval, remaining))
    raise TimeoutError(
        f"等待咪咕任务 {task_id} 超过 {timeout:g} 秒"
    )


def extract_task_tokens(data: dict) -> dict:
    """Extract token usage from a task query response's data object."""
    if not isinstance(data, dict):
        return {}
    output_tokens = next(
        (
            data[k]
            for k in ("completionTokens", "outputTokens", "completion_tokens")
            if k in data and isinstance(data[k], int) and not isinstance(data[k], bool)
        ),
        0,
    )
    total_tokens = next(
        (
            data[k]
            for k in ("totalTokens", "total_tokens")
            if k in data and isinstance(data[k], int) and not isinstance(data[k], bool)
        ),
        0,
    )
    input_tokens = next(
        (
            data[k]
            for k in ("promptTokens", "inputTokens", "prompt_tokens", "input_tokens")
            if k in data and isinstance(data[k], int) and not isinstance(data[k], bool)
        ),
        max(0, total_tokens - output_tokens) if total_tokens else 0,
    )
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
    }


# ---------------------------------------------------------------------------
# 通用任务请求体构造
# ---------------------------------------------------------------------------
def migu_task_body(service_type: str, params: dict, uid: str | None = None) -> dict:
    return {
        "serviceName": "aigc_gen",
        "serviceType": service_type,
        "requestId": str(uuid.uuid4()),
        "uid": uid or MIGU_UID,
        "params": params,
    }


# ---------------------------------------------------------------------------
# 文件上传（图片上传接口 /portal/api/v1/file/upload）
# ---------------------------------------------------------------------------
def migu_upload_image(local_path: Path, model_id: str = "M18") -> dict:
    """上传本地图片到咪咕管线，返回 data（含 pictureId/pictureURL/sourceId）。"""
    url = build_signed_url("/portal/api/v1/file/upload", method="POST")
    # 手动构造 multipart，避免依赖 requests
    boundary = uuid.uuid4().hex
    fields = {
        "modelId": model_id,
        "requestId": str(uuid.uuid4()),
    }
    parts = []
    for name, value in fields.items():
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'
            f"{value}\r\n".encode()
        )
    mime = mimetypes.guess_type(local_path.name)[0] or "image/png"
    parts.append(
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
            f'filename="{local_path.name}"\r\nContent-Type: {mime}\r\n\r\n'
        ).encode()
        + local_path.read_bytes()
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    body = b"".join(parts)
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    logger.info(
        "asset_provider_request provider=beiyan method=POST "
        "path=/portal/api/v1/file/upload model_id=%s filename=%s bytes=%s",
        model_id,
        local_path.name,
        local_path.stat().st_size,
    )
    try:
        with urllib.request.urlopen(
            request,
            timeout=MIGU_REQUEST_TIMEOUT_SECONDS,
            context=_ssl_context(),
        ) as response:
            response_body = response.read().decode(errors="replace")
            result = json.loads(response_body)
            logger.info(
                "asset_provider_response result=success provider=beiyan "
                "method=POST path=/portal/api/v1/file/upload "
                "status_code=%s body=%s",
                response.status,
                response_body,
            )
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")
        logger.error(
            "asset_provider_response result=failed provider=beiyan "
            "method=POST path=/portal/api/v1/file/upload "
            "status_code=%s body=%s",
            exc.code,
            detail,
        )
        raise RuntimeError(f"咪咕图片上传失败 HTTP {exc.code}: {detail}") from exc
    except Exception as exc:
        logger.exception(
            "asset_provider_response result=failed provider=beiyan "
            "method=POST path=/portal/api/v1/file/upload "
            "error_type=%s error=%s",
            type(exc).__name__,
            exc,
        )
        raise
    code = str(result.get("code", ""))
    if code not in {"SUCCESS", "200"}:
        logger.error(
            "asset_provider_task result=failed provider=beiyan "
            "path=/portal/api/v1/file/upload code=%s message=%s body=%s",
            code,
            result.get("message", ""),
            json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        )
        raise RuntimeError(
            f"咪咕图片上传失败: code={code} {result.get('message', '')}"
        )
    return result.get("data") or {}


# ---------------------------------------------------------------------------
# 文件下载与图片输入（保持原有逻辑）
# ---------------------------------------------------------------------------
def download(url: str, output: Path) -> str:
    _debug_log(f"北研返回 fileURL={url}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(
        url, timeout=180, context=_ssl_context()
    ) as response:
        content = response.read()
        output.write_bytes(content)
        _debug_log(
            "文件下载完成 "
            f"HTTP={response.status} bytes={len(content)} "
            f"fileURL={url}"
        )
    return str(output)


def image_input(workspace: Path, value: str) -> str:
    if value.startswith(("http://", "https://", "data:", "asset:")):
        return value
    path = safe_path(workspace, value, Path(value))
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    encoded = base64.b64encode(path.read_bytes()).decode()
    return f"data:{mime};base64,{encoded}"


def materialize_data_image(workspace: Path, value: str) -> Path:
    """将旧调用方使用的 data URL 落成工作区文件，供北研上传接口使用。

    北研的 Seedream/Seedance 上传接口要求管线图片 ID 或可访问 URL，不能直接
    接收火山格式的 data URL。因此这里保留调用方输入格式，在进入北研请求前
    将其转换为受当前 workspace 约束的本地图片文件。
    """
    if not isinstance(value, str) or not value.startswith("data:"):
        raise ValueError("只有 data:image/... URL 可以被转换为本地图片")
    header, separator, payload = value.partition(",")
    if not separator:
        raise ValueError("无效的 data URL：缺少逗号分隔符")
    metadata = header[5:].split(";")
    media_type = (metadata[0] or "image/png").lower()
    if not media_type.startswith("image/"):
        raise ValueError(f"参考输入必须是图片 data URL，而不是 {media_type}")
    try:
        if "base64" in metadata[1:]:
            raw = base64.b64decode(payload, validate=True)
        else:
            raw = urllib.parse.unquote_to_bytes(payload)
    except (ValueError, base64.binascii.Error) as exc:
        raise ValueError("无效的图片 data URL 编码") from exc
    suffix = mimetypes.guess_extension(media_type) or ".png"
    target_dir = (workspace / ".migu" / "inputs").resolve()
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / f"reference-{uuid.uuid4().hex}{suffix}"
    target.write_bytes(raw)
    return target


def reject_legacy_asset_reference(value: str) -> None:
    """给无法迁移到北研的火山 asset URI 返回明确错误。"""
    if isinstance(value, str) and value.startswith("asset:"):
        raise ValueError(
            "asset: URI 是火山引擎资源引用，北研管线无法直接读取；"
            "请改用本地工作区 本地路径、data URL 或 HTTP(S) URL"
        )


def materialize_image_reference(workspace: Path, value: str) -> Path:
    """将可下载图片引用转换为当前 workspace 内的本地文件。

    该函数只用于需要先调用北研 ``file/upload`` 的流程（例如 Seedance
    ``referenceOptions.images``）。普通 Seedream 图生图仍可直接把 HTTP URL
    传给北研，不必额外下载。
    """
    reject_legacy_asset_reference(value)
    if value.startswith("data:"):
        return materialize_data_image(workspace, value)
    if value.startswith(("http://", "https://")):
        parsed = urllib.parse.urlparse(value)
        suffix = Path(parsed.path).suffix or ".png"
        target_dir = (workspace / ".migu" / "inputs").resolve()
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / f"reference-{uuid.uuid4().hex}{suffix}"
        download(value, target)
        return target
    return safe_path(workspace, value, Path(value))


def md5_of_file(path: Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()
