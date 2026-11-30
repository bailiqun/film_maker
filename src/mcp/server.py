import asyncio
import json
import logging
import os
import sqlite3
import uuid
import socket
import ssl
import time
import urllib.error
from contextlib import asynccontextmanager, closing, suppress
from contextvars import copy_context
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
import httpx

from mcp import async_provider, common, image_compress, speech
from mcp import temporary_assets, usage_tracker
from mcp.provider import ACTIVE_ASSET_PROVIDER
from mcp.provider_config import (
    ASR_PROVIDER_CONFIG,
    AUDIO_PROVIDER_CONFIG,
    IMAGE_PROVIDER_CONFIG,
    TTS_PROVIDER_CONFIG,
    TOOL_PROVIDER_CONFIGS,
    VIDEO_PROVIDER_CONFIG,
)
from mcp.tool_schemas import TOOLS
from logging.handlers import TimedRotatingFileHandler

logger = logging.getLogger(__name__)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


async def _cleanup_mcp_tmp_daily() -> None:
    """Clean expired MCP scratch requests once per local calendar day."""
    while True:
        await asyncio.sleep(temporary_assets.seconds_until_next_cleanup())
        try:
            removed = temporary_assets.cleanup_expired()
            logger.info("mcp_tmp_scheduled_cleanup removed_request_directories=%s", len(removed))
        except Exception:
            logger.exception("mcp_tmp_scheduled_cleanup_failed")


def configure_logging() -> Path:
    runtime = common.workspace_directory().parent
    directory = Path(os.getenv("MOVIE_MCP_LOG_DIR", runtime / "logs")).expanduser()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "mcp.log"
    handler = TimedRotatingFileHandler(path, when="midnight", backupCount=7, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    service_logger = logging.getLogger(__package__)
    service_logger.setLevel(logging.INFO)
    service_logger.addHandler(handler)
    return path


@asynccontextmanager
async def _lifespan(app: FastAPI):
    log_path = configure_logging()
    logger.info("mcpserver_starting log_path=%s", log_path)
    cleanup_task = asyncio.create_task(_cleanup_mcp_tmp_daily())
    insecure_beiyan = os.getenv("MIGU_INSECURE_SSL", "").lower() in {"1", "true", "yes", "on"}
    async with (
        httpx.AsyncClient(follow_redirects=True) as volcengine,
        httpx.AsyncClient(follow_redirects=True, verify=not insecure_beiyan) as beiyan,
    ):
        app.state.provider_clients = {"volcengine": volcengine, "beiyan": beiyan}
        try:
            yield
        finally:
            cleanup_task.cancel()
            with suppress(asyncio.CancelledError):
                await cleanup_task
    logger.info("mcpserver_stopped")


app = FastAPI(title="Movie Maker Assets MCP", lifespan=_lifespan)

MCP_PROGRESS_INTERVAL_SECONDS = 20.0
MCP_TOOL_ERROR_LOG_CHARS = 16_000
ProgressReporter = Callable[[str], None]

# 服务只依赖统一 Provider 接口，不直接导入任何引擎实现。
provider_common = ACTIVE_ASSET_PROVIDER.common
image_generation = ACTIVE_ASSET_PROVIDER.image_generation

DEFAULT_ASSET_DIR = common.DEFAULT_ASSET_DIR

# gen_spritesheet 与 gen_video 耗时较长，走 SSE 流式返回并定时上报进度。
STREAMING_TOOLS = {"gen_spritesheet": "动画", "gen_video": "视频", "gen_audio": "音频"}
SCRATCH_TOOLS = {"gen_image", "gen_spritesheet", "gen_video"}


def _http_client(provider: str) -> httpx.AsyncClient:
    return app.state.provider_clients[provider]


def _with_request_scratch(args: dict) -> dict:
    return {**args, "_mcp_tmp_dir": str(temporary_assets.request_directory())}


def _item_scratch(args: dict) -> dict:
    if not args.get("_mcp_tmp_dir"):
        return {}
    parent = temporary_assets.safe_path(args["_mcp_tmp_dir"])
    return {"_mcp_tmp_dir": str(temporary_assets.request_directory(parent))}


def _ark(path: str, *, method: str = "GET", body: dict | None = None) -> dict:
    request = getattr(provider_common, "ark_request", None)
    if request is None:
        raise RuntimeError(f"Provider {ACTIVE_ASSET_PROVIDER.name} 不支持 Ark 请求")
    return request(path, method=method, body=body)


def _generate_image(workspace: Path, args: dict) -> dict:
    return image_generation.generate_image(
        workspace,
        args,
        ark=_ark,
        download_file=common.download,
        encode_image=common.image_input,
    )


def _gen_scene(workspace: Path, args: dict) -> dict:
    return image_generation.generate_scene(workspace, args, generate=_generate_image)


def _require_output_path(name: str, args: dict) -> None:
    def require_relative(value: object) -> None:
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{name} 必须指定 output_path 文件名（workspace 相对路径）")
        if Path(value).is_absolute():
            raise ValueError(f"{name} 的生成路径必须是 工作区相对路径")

    if name == "gen_image" and args.get("max_images", 1) > 1:
        output_paths = args.get("output_paths")
        if not output_paths:
            raise ValueError(f"{name} 组图必须指定 output_paths 文件名列表")
        for value in output_paths:
            require_relative(value)
        return
    require_relative(args.get("output_path"))


def _batch_status(succeeded: int, failed: int) -> str:
    if not failed:
        return "succeeded"
    return "failed" if not succeeded else "partial_failed"


# ---------------------------------------------------------------- gen_image

def _prepare_image_tasks(workspace: Path, args: dict) -> tuple[list[dict], int]:
    """Validate all independent tasks before starting any provider requests."""
    items = args.get("images")
    if not isinstance(items, list) or not 1 <= len(items) <= 8:
        raise ValueError("gen_image.images 必须包含 1–8 个独立图片任务")
    mixed_fields = set(args) - {"images", "max_concurrency", "_mcp_tmp_dir"}
    if mixed_fields:
        raise ValueError(
            "gen_image 批量模式不能与顶层单图参数混用: "
            + ", ".join(sorted(mixed_fields))
        )
    concurrency = args.get("max_concurrency", 3)
    if (
        isinstance(concurrency, bool)
        or not isinstance(concurrency, int)
        or not 1 <= concurrency <= 5
    ):
        raise ValueError("gen_image.max_concurrency 必须是 1–5 之间的整数")
    normalized = []
    outputs: set[Path] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"gen_image.images[{index}] 必须是对象")
        if not isinstance(item.get("prompt"), str) or not item["prompt"].strip():
            raise ValueError(f"gen_image.images[{index}] 必须指定 prompt")
        if "max_images" in item or "output_paths" in item or "images" in item:
            raise ValueError(f"gen_image.images[{index}] 必须是独立单图任务，不能包含组图参数")
        _require_output_path("gen_image", item)
        output = common.safe_path(
            workspace, item["output_path"], Path(item["output_path"])
        )
        if output.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            raise ValueError(f"gen_image.images[{index}] 的 output_path 必须使用 .jpg 或 .png 扩展名")
        if output in outputs:
            raise ValueError("gen_image 批量模式的 output_path 不能重复")
        outputs.add(output)
        normalized.append({**item, **_item_scratch(args)})
    return normalized, min(concurrency, len(normalized))


def _image_batch_result(results: list[dict], workers: int) -> dict:
    succeeded = sum(item["status"] == "succeeded" for item in results)
    failed = len(results) - succeeded
    return {
        "status": _batch_status(succeeded, failed),
        "count": len(results),
        "succeeded": succeeded,
        "failed": failed,
        "max_concurrency": workers,
        "images": results,
    }


def _gen_images_sync(workspace: Path, args: dict) -> dict:
    if "images" not in args:
        _require_single("gen_image", args)
        return _gen_scene(workspace, args)
    items, workers = _prepare_image_tasks(workspace, args)

    def run_item(index: int, item: dict) -> dict:
        try:
            value = _gen_scene(workspace, item)
            return {**value, "index": index, "status": "succeeded"}
        except Exception as exc:
            logger.exception("image_batch_item_failed index=%s", index)
            return {
                "index": index, "status": "failed",
                "output_path": item["output_path"], "error": str(exc),
            }

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="image-batch") as executor:
        futures = [
            executor.submit(copy_context().run, run_item, index, item)
            for index, item in enumerate(items)
        ]
        results = [future.result() for future in futures]
    return _image_batch_result(results, workers)


async def _gen_images_beiyan(workspace: Path, args: dict) -> dict:
    client = _http_client("beiyan")
    if "images" not in args:
        _require_single("gen_image", args)
        return await async_provider.generate_beiyan_scene(client, workspace, args)
    items, workers = _prepare_image_tasks(workspace, args)
    semaphore = asyncio.Semaphore(workers)

    async def run_item(index: int, item: dict) -> dict:
        async with semaphore:
            try:
                value = await async_provider.generate_beiyan_scene(client, workspace, item)
                return {**value, "index": index, "status": "succeeded"}
            except Exception as exc:
                logger.exception("image_batch_item_failed index=%s", index)
                return {
                    "index": index, "status": "failed",
                    "output_path": item["output_path"], "error": str(exc),
                }

    results = await asyncio.gather(*(run_item(i, item) for i, item in enumerate(items)))
    return _image_batch_result(results, workers)


async def _gen_image(workspace: Path, args: dict) -> dict:
    if IMAGE_PROVIDER_CONFIG.name == "beiyan":
        return await _gen_images_beiyan(workspace, args)
    return await asyncio.to_thread(_gen_images_sync, workspace, args)


def _require_single(name: str, args: dict) -> None:
    if not isinstance(args.get("prompt"), str) or not args["prompt"].strip():
        raise ValueError(f"{name} 必须指定 prompt，或提供批量任务数组")
    _require_output_path(name, args)


# ---------------------------------------------------------------- gen_video


async def _gen_video(workspace: Path, args: dict) -> dict:
    _require_output_path("gen_video", args)
    provider_name = VIDEO_PROVIDER_CONFIG.name
    if provider_name == "beiyan" and "reference_audios" in args:
        raise ValueError(
            "gen_video 当前的北研实现不支持参考音频；"
            "可移除 reference_audios，或设置 MOVIE_MCP_VIDEO_PROVIDER=volcengine 后重启 MCP"
        )
    value = await async_provider.generate_video(
        provider_name, _http_client(provider_name), workspace, args
    )
    return {"provider": provider_name, **value}


# ---------------------------------------------------------- gen_spritesheet


async def _gen_spritesheet(
    workspace: Path,
    args: dict,
    progress: ProgressReporter | None = None,
) -> dict:
    provider = VIDEO_PROVIDER_CONFIG.name
    client = _http_client(provider)

    items = args.get("animations")
    if items is None:
        _require_single("gen_spritesheet", args)
        if progress:
            progress("正在生成动画")
        result = await async_provider.generate_animation(
            provider, client, workspace, args
        )
        if progress:
            progress("动画处理完成")
        return result

    if not isinstance(items, list) or not 2 <= len(items) <= 4:
        raise ValueError("gen_spritesheet.animations 必须包含 2–4 个动画任务")
    mixed_fields = set(args) - {"animations", "max_concurrency", "_mcp_tmp_dir"}
    if mixed_fields:
        raise ValueError(
            "gen_spritesheet 批量模式不能与顶层单动画参数混用: "
            + ", ".join(sorted(mixed_fields))
        )
    concurrency = args.get("max_concurrency", 2)
    if (
        isinstance(concurrency, bool)
        or not isinstance(concurrency, int)
        or not 1 <= concurrency <= 3
    ):
        raise ValueError("gen_spritesheet.max_concurrency 必须是 1–3 之间的整数")

    output_paths: set[Path] = set()
    normalized_items: list[dict] = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"gen_spritesheet.animations[{index}] 必须是对象")
        if not isinstance(item.get("prompt"), str) or not item["prompt"].strip():
            raise ValueError(f"gen_spritesheet.animations[{index}] 必须指定 prompt")
        _require_output_path("gen_spritesheet", item)
        output = common.safe_path(
            workspace,
            item["output_path"],
            DEFAULT_ASSET_DIR / f"animation-{index}.webp",
        )
        output, _, _ = common.animation_output_paths(output)
        if output in output_paths:
            raise ValueError("gen_spritesheet 批量模式的 output_path 不能重复")
        output_paths.add(output)
        normalized_items.append({**item, **_item_scratch(args)})

    effective_concurrency = min(concurrency, len(normalized_items))
    semaphore = asyncio.Semaphore(effective_concurrency)

    async def run_item(index: int, item: dict) -> dict:
        async with semaphore:
            if progress:
                progress(f"正在生成第 {index + 1}/{len(normalized_items)} 个动画")
            try:
                result = await async_provider.generate_animation(
                    provider, client, workspace, item
                )
                return {
                    **result,
                    "provider_status": result.get("status"),
                    "index": index,
                    "status": "succeeded",
                }
            except Exception as exc:
                logger.exception("animation_batch_item_failed index=%s", index)
                return {
                    "index": index,
                    "status": "failed",
                    "output_path": item["output_path"],
                    "error": str(exc),
                }
            finally:
                if progress:
                    progress(f"已完成第 {index + 1}/{len(normalized_items)} 个动画")

    results = await asyncio.gather(
        *(run_item(index, item) for index, item in enumerate(normalized_items))
    )
    succeeded = sum(result["status"] == "succeeded" for result in results)
    failed = len(results) - succeeded
    return {
        "status": _batch_status(succeeded, failed),
        "count": len(results),
        "succeeded": succeeded,
        "failed": failed,
        "max_concurrency": effective_concurrency,
        "animations": results,
    }


# ----------------------------------------------------------------- dispatch


async def _dispatch(
    workspace: Path,
    name: str,
    args: dict,
    progress: ProgressReporter | None = None,
) -> dict:
    if name == "gen_image":
        IMAGE_PROVIDER_CONFIG.validate_credentials()
        return {"provider": IMAGE_PROVIDER_CONFIG.name, **await _gen_image(workspace, args)}
    if name in {"gen_video", "gen_spritesheet"}:
        VIDEO_PROVIDER_CONFIG.validate_credentials()
        if name == "gen_video":
            return await _gen_video(workspace, args)
        value = await _gen_spritesheet(workspace, args, progress)
        return {"provider": VIDEO_PROVIDER_CONFIG.name, **value}

    speech_tools = {
        "gen_audio": (AUDIO_PROVIDER_CONFIG, speech.generate_audio),
        "gen_tts": (TTS_PROVIDER_CONFIG, speech.text_to_speech),
        "asr": (ASR_PROVIDER_CONFIG, speech.recognize_speech),
    }
    if name in speech_tools:
        config, call = speech_tools[name]
        if config.name != "volcengine":
            raise ValueError(
                f"{name} 当前未实现北研接口；设置 {config.variable}=volcengine 后重启 MCP"
            )
        config.validate_credentials()
        value = await call(_http_client(config.name), workspace, args)
        return {"provider": config.name, **value}
    raise ValueError(f"未知工具: {name}")


async def _call_tool_async(
    workspace: Path,
    name: str,
    args: dict,
    progress: ProgressReporter | None = None,
) -> dict:
    """Run one tool with local usage and compression reporting."""
    usage_token = usage_tracker.set_usage_dir(workspace.parent)
    compress_token = image_compress.set_scope(workspace)
    try:
        result = await _dispatch(workspace, name, args, progress)
    finally:
        image_compress.reset_scope(compress_token)
        usage_tracker.reset_usage_dir(usage_token)
    image_compress.write_report(workspace)
    return result


def _sse_message(message: dict) -> str:
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    return f"event: message\ndata: {payload}\n\n"


def _download_registry(workspace: Path):
    db = sqlite3.connect(workspace.parent / "downloads.sqlite3")
    db.execute("CREATE TABLE IF NOT EXISTS downloads (path TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL)")
    return db


def _asset_url(request: Request, relative_path: str) -> str:
    workspace = common.workspace_directory()
    path = common.safe_path(workspace, relative_path, Path(relative_path))
    key = str(path.relative_to(workspace))
    with closing(_download_registry(workspace)) as db, db:
        db.execute("INSERT OR IGNORE INTO downloads VALUES (?, ?)", (key, uuid.uuid4().hex))
        token, = db.execute("SELECT token FROM downloads WHERE path = ?", (key,)).fetchone()
    return str(request.url_for("download_asset", token=token))


@app.get("/downloads/{token}")
def download_asset(token: str):
    workspace = common.workspace_directory()
    with closing(_download_registry(workspace)) as db:
        row = db.execute("SELECT path FROM downloads WHERE token = ?", (token,)).fetchone()
    if row:
        try:
            path = common.safe_path(workspace, row[0], Path(row[0]))
            if path.is_file():
                return FileResponse(path, filename=path.name)
        except ValueError:
            pass
    raise HTTPException(404, "素材不存在")


def _add_download_urls(request: Request, value: dict) -> None:
    for field in ("images", "animations"):
        for item in value.get(field, []):
            _add_download_urls(request, item)
    for field, link in (("path", "download_url"), ("spritesheet", "spritesheet_download_url"),
                        ("grid_info", "grid_info_download_url")):
        if value.get(field) and not value.get(link):
            value[link] = _asset_url(request, value[field])


def _tool_result(value: dict, request: Request, name: str) -> dict:
    if name.startswith("gen_"):
        _add_download_urls(request, value)
    return {
        **({"isError": True} if value.get("status") in {"failed", "partial_failed"} else {}),
        "content": [
            {
                "type": "text",
                "text": json.dumps(value, ensure_ascii=False, indent=2),
            }
        ]
    }


def _tool_duration(started_at: float) -> float:
    return max(0.0, time.monotonic() - started_at)


def _tool_provider_name(name: str) -> str:
    config = TOOL_PROVIDER_CONFIGS.get(name)
    return config.name if config else "unknown"


def _log_tool_completion(name: str, value: dict, started_at: float) -> None:
    logger.info(
        "mcp_tool_complete provider=%s tool=%s status=%s duration=%.3fs",
        _tool_provider_name(name),
        name,
        value.get("status", "succeeded"),
        _tool_duration(started_at),
    )


def _log_tool_failure(
    name: str,
    exc: Exception,
    started_at: float,
) -> None:
    """Persist provider responses when MCP turns a tool exception into JSON-RPC."""
    response = str(exc)
    if len(response) > MCP_TOOL_ERROR_LOG_CHARS:
        response = (
            f"{response[:MCP_TOOL_ERROR_LOG_CHARS]}"
            f"...[truncated {len(response) - MCP_TOOL_ERROR_LOG_CHARS} chars]"
        )
    failure_kind = _external_failure_kind(exc)
    if failure_kind is not None:
        logger.error(
            "mcp_tool_failed failure_kind=%s provider=%s tool=%s "
            "error_type=%s duration=%.3fs response=%s",
            failure_kind,
            _tool_provider_name(name),
            name,
            type(exc).__name__,
            _tool_duration(started_at),
            response,
        )
        return
    logger.exception(
        "mcp_tool_failed failure_kind=application provider=%s tool=%s "
        "error_type=%s duration=%.3fs response=%s",
        _tool_provider_name(name),
        name,
        type(exc).__name__,
        _tool_duration(started_at),
        response,
    )


def _external_failure_kind(exc: BaseException) -> str | None:
    """Classify chained transport failures without mistaking them for code bugs."""
    current: BaseException | None = exc
    visited: set[int] = set()
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        if isinstance(current, (ssl.SSLError,)):
            return "network_tls"
        if isinstance(current, (socket.timeout, TimeoutError)):
            return "network_timeout"
        if isinstance(current, urllib.error.URLError):
            if isinstance(current.reason, ssl.SSLError):
                return "network_tls"
            return "network"
        if isinstance(current, httpx.HTTPError):
            return "network"
        current = current.__cause__ or current.__context__
    return None


async def _stream_tool_call(
    request_id: object,
    workspace: Path,
    name: str,
    arguments: dict,
    progress_token: str | int | None,
    request: Request,
):
    queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue()
    loop = asyncio.get_running_loop()
    started_at = time.monotonic()
    progress_value = 0

    def report(message: str) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, ("progress", message))

    async def execute() -> None:
        try:
            value = await _call_tool_async(
                workspace, name, arguments, report
            )
            _log_tool_completion(name, value, started_at)
            await queue.put(("result", value))
        except Exception as exc:
            _log_tool_failure(name, exc, started_at)
            await queue.put(("error", str(exc)))

    worker = asyncio.create_task(execute())
    try:
        while True:
            try:
                kind, value = await asyncio.wait_for(
                    queue.get(), timeout=MCP_PROGRESS_INTERVAL_SECONDS
                )
            except asyncio.TimeoutError:
                kind = "progress"
                elapsed = round(time.monotonic() - started_at)
                asset_label = STREAMING_TOOLS.get(name, "素材")
                value = f"{asset_label}仍在生成，已等待 {elapsed} 秒"

            # Always send a transport heartbeat. It is ignored by the MCP
            # client but prevents HTTP intermediaries from treating the
            # response as idle when no progress token was supplied.
            yield ": keep-alive\n\n"

            if kind == "progress":
                if progress_token is not None:
                    progress_value += 1
                    yield _sse_message(
                        {
                            "jsonrpc": "2.0",
                            "method": "notifications/progress",
                            "params": {
                                "progressToken": progress_token,
                                "progress": progress_value,
                                "message": value,
                            },
                        }
                    )
                continue

            if kind == "result":
                response = {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": _tool_result(value, request, name),
                }
            else:
                response = {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": value}],
                    },
                }
            yield _sse_message(response)
            break
    finally:
        if not worker.done():
            worker.cancel()
            with suppress(asyncio.CancelledError):
                await worker


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ok",
        "service": "movie-mcp",
        "provider": IMAGE_PROVIDER_CONFIG.name,
        "image_provider": IMAGE_PROVIDER_CONFIG.name,
        "video_provider": VIDEO_PROVIDER_CONFIG.name,
        "audio_provider": AUDIO_PROVIDER_CONFIG.name,
        "tts_provider": TTS_PROVIDER_CONFIG.name,
        "asr_provider": ASR_PROVIDER_CONFIG.name,
    }


def _jsonrpc(request_id: object, result: dict) -> JSONResponse:
    return JSONResponse({"jsonrpc": "2.0", "id": request_id, "result": result})


def _jsonrpc_error(request_id: object, code: int, message: str) -> JSONResponse:
    return JSONResponse(
        {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}
    )


@app.post("/mcp")
async def mcp(
    request: Request,
) -> Response:
    message = await request.json()
    method = message.get("method")
    request_id = message.get("id")
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    arguments = params.get("arguments")
    if isinstance(arguments, dict) and "reference_audios" in arguments:
        logger.info("Received MCP tool call with audio references: id=%s", request_id)
    else:
        logger.info("Received message: %s", message)
    if method == "notifications/initialized" or request_id is None:
        return Response(status_code=202)

    try:
        if method == "initialize":
            return _jsonrpc(request_id, {
                "protocolVersion": params.get("protocolVersion", "2025-06-18"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "movie-mcp", "version": "0.9.0"},
            })
        if method == "tools/list":
            return _jsonrpc(request_id, {"tools": TOOLS})
        if method != "tools/call":
            return _jsonrpc_error(request_id, -32601, f"Method not found: {method}")

        workspace = common.workspace_directory()
        name = params.get("name", "")
        arguments = params.get("arguments") or {}
        if name in SCRATCH_TOOLS:
            arguments = _with_request_scratch(arguments)

        if name in STREAMING_TOOLS:
            progress_token = (params.get("_meta") or {}).get("progressToken")
            return StreamingResponse(
                _stream_tool_call(
                    request_id, workspace, name, arguments,
                    progress_token, request,
                ),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
            )

        started_at = time.monotonic()
        try:
            value = await _call_tool_async(
                workspace, name, arguments
            )
            _log_tool_completion(name, value, started_at)
            result = _tool_result(value, request, name)
        except Exception as exc:
            _log_tool_failure(name, exc, started_at)
            result = {"isError": True, "content": [{"type": "text", "text": str(exc)}]}
        return _jsonrpc(request_id, result)
    except Exception as exc:
        logger.exception(
            "mcp_request_failed method=%s error_type=%s error=%s",
            method, type(exc).__name__, exc,
        )
        return _jsonrpc_error(request_id, -32602, str(exc))
