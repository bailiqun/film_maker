import json
import logging
import os
import urllib.error
import urllib.request


# Preserve the established operational log channel while the implementation
# lives under providers.volcengine.
logger = logging.getLogger("mcp.common")

ARK_BASE_URL = os.getenv(
    "ARK_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3"
).rstrip("/")
ARK_REQUEST_TIMEOUT_SECONDS = float(
    os.getenv("MOVIE_MCP_ARK_REQUEST_TIMEOUT_SECONDS", "600")
)


def ark_request(
    path: str, *, method: str = "GET", body: dict | None = None
) -> dict:
    api_key = os.getenv("ARK_API_KEY")
    if not api_key:
        raise RuntimeError("MCP 服务未配置 ARK_API_KEY")
    request_body = (
        json.dumps(body, ensure_ascii=False) if body is not None else None
    )
    data = request_body.encode() if request_body is not None else None
    url = f"{ARK_BASE_URL}{path}"
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
    )
    log_body = request_body
    if body and isinstance(body.get("content"), list) and any(
        isinstance(item, dict) and item.get("type") == "audio_url"
        for item in body["content"]
    ):
        log_body = "[multimodal reference payload omitted]"
    logger.info(
        "ark_api_request method=%s url=%s body=%s",
        method,
        url,
        log_body,
    )
    response_body = None
    status_code = None
    try:
        with urllib.request.urlopen(
            request, timeout=ARK_REQUEST_TIMEOUT_SECONDS
        ) as response:
            response_body = response.read().decode(errors="replace")
            status_code = getattr(response, "status", 200)
            result = json.loads(response_body)
            logger.info(
                "ark_api_response result=success method=%s url=%s "
                "status_code=%s body=%s",
                method,
                url,
                status_code,
                response_body,
            )
            return result
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")
        logger.info(
            "ark_api_response result=failed method=%s url=%s "
            "status_code=%s body=%s",
            method,
            url,
            exc.code,
            detail,
        )
        raise RuntimeError(f"豆包 API HTTP {exc.code}: {detail}") from exc
    except TimeoutError as exc:
        logger.info(
            "ark_api_response result=failed method=%s url=%s "
            "error_type=timeout error=%s",
            method,
            url,
            exc,
        )
        raise TimeoutError(
            f"等待豆包 API 响应超过 {ARK_REQUEST_TIMEOUT_SECONDS:g} 秒"
        ) from exc
    except Exception as exc:
        logger.info(
            "ark_api_response result=failed method=%s url=%s "
            "status_code=%s body=%s error_type=%s error=%s",
            method,
            url,
            status_code,
            response_body,
            type(exc).__name__,
            exc,
        )
        raise
