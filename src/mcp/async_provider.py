import asyncio
import base64
import json
import logging
import os
import shutil
import time
import urllib.parse
from pathlib import Path
from typing import Awaitable, Callable

import httpx

from mcp.temporary_assets import save_image_request
from mcp.usage_tracker import record_usage
from mcp.temporary_assets import safe_path as safe_temporary_path
from mcp import aigc_label
from mcp import common as workspace_common


QueryTask = Callable[[], Awaitable[dict]]
logger = logging.getLogger(__name__)


def _json_log_value(value: object, *, limit: int = 16_000) -> str:
    """Serialize provider payloads without letting large image data flood logs."""
    try:
        rendered = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError):
        rendered = repr(value)
    if len(rendered) <= limit:
        return rendered
    return f"{rendered[:limit]}...[truncated {len(rendered) - limit} chars]"


def _provider_operation(path: str, body: dict | None = None) -> str:
    """Turn provider endpoints into the asset operation visible to operators."""
    service_type = str((body or {}).get("serviceType") or "").lower()
    service_types = {
        "text_to_image": "文生图",
        "image_to_image": "图生图",
        "text_to_video": "文生视频",
        "image_to_video": "图生视频",
    }
    if service_type in service_types:
        return service_types[service_type]
    endpoint_operations = {
        "/t2i/create": "文生图",
        "/i2i/create": "图生图",
        "/t2v/create": "文生视频",
        "/i2v/create": "图生视频",
        "/task/query": "生成任务查询",
        "/file/upload": "图片上传",
    }
    for suffix, operation in endpoint_operations.items():
        if path.endswith(suffix):
            return operation
    return "第三方接口请求"


def _failed_operation(operation: str) -> str:
    return operation if operation.endswith("失败") else f"{operation}失败"


async def poll_task(
    query: QueryTask,
    *,
    success_statuses: set[str],
    failure_statuses: set[str],
    timeout_seconds: float,
    poll_interval_seconds: float,
    task_id: str,
    transient_failure: Callable[[dict, int], bool] | None = None,
) -> dict:
    """Poll without retaining a worker thread between provider requests."""
    if timeout_seconds <= 0:
        raise ValueError("timeout_seconds 必须大于 0")
    if poll_interval_seconds <= 0:
        raise ValueError("poll_interval_seconds 必须大于 0")

    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_seconds
    max_attempts = max(1, int(timeout_seconds / poll_interval_seconds) + 2)
    transient_count = 0

    for _attempt in range(max_attempts):
        result = await query()
        status = str(result.get("status") or "")
        if status in ("SUCCESS", "FAILURE"):
            logger.info(
                "asset_provider_response result=success provider=beiyan "
                "operation=生成任务查询 method=POST path=%s status_code=200 body=%s",
                "/portal/api/v1/task/query",
                _json_log_value(result),
            )
        if status in success_statuses:
            return result
        if status in failure_statuses:
            if transient_failure and transient_failure(result, transient_count):
                transient_count += 1
            else:
                return result
        else:
            transient_count = 0

        remaining = deadline - loop.time()
        if remaining <= 0:
            break
        await asyncio.sleep(min(poll_interval_seconds, remaining))

    raise TimeoutError(f"等待生成任务 {task_id} 超时")


async def ark_request(
    client: httpx.AsyncClient,
    path: str,
    *,
    method: str = "GET",
    body: dict | None = None,
) -> dict:
    api_key = os.getenv("ARK_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("MCP 服务未配置 ARK_API_KEY")
    from mcp.providers.volcengine import common

    url = f"{common.ARK_BASE_URL}{path}"
    operation = _provider_operation(path, body)
    logger.info(
        "asset_provider_request provider=volcengine operation=%s method=%s path=%s body=%s",
        operation,
        method,
        path,
        _json_log_value(body),
    )
    try:
        response = await client.request(
            method,
            url,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=body,
            timeout=common.ARK_REQUEST_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        logger.error(
            "asset_provider_response result=failed provider=volcengine failure_kind=network operation=%s "
            "method=%s path=%s error_type=%s error=%s",
            _failed_operation(operation),
            method,
            path,
            type(exc).__name__,
            exc,
        )
        raise
    response_text = response.text
    if response.is_error:
        logger.error(
            "asset_provider_response result=failed provider=volcengine operation=%s "
            "method=%s path=%s status_code=%s body=%s",
            _failed_operation(operation),
            method,
            path,
            response.status_code,
            _json_log_value(response_text),
        )
        raise RuntimeError(
            f"豆包 API HTTP {response.status_code}: {response_text}"
        )
    try:
        result = response.json()
    except ValueError:
        logger.exception(
            "asset_provider_response result=failed provider=volcengine operation=%s "
            "method=%s path=%s status_code=%s error_type=invalid_json body=%s",
            _failed_operation(operation),
            method,
            path,
            response.status_code,
            _json_log_value(response_text),
        )
        raise
    logger.info(
        "asset_provider_response result=success provider=volcengine operation=%s "
        "method=%s path=%s status_code=%s body=%s",
        operation,
        method,
        path,
        response.status_code,
        _json_log_value(result),
    )
    return result


async def migu_post(
    client: httpx.AsyncClient,
    path: str,
    body: dict | None = None,
) -> dict:
    from mcp.providers.beiyan import common

    url = common.build_signed_url(path, method="POST")
    request_body = body or {}
    operation = _provider_operation(path, request_body)
    is_query = path == common.TASK_QUERY_PATH
    if not is_query:
        logger.info(
            "asset_provider_request provider=beiyan operation=%s method=POST path=%s body=%s",
            operation,
            path,
            _json_log_value(request_body),
        )
    try:
        response = await client.post(
            url,
            headers={"Content-Type": "application/json"},
            json=request_body,
            timeout=common.MIGU_REQUEST_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        logger.error(
            "asset_provider_response result=failed provider=beiyan failure_kind=network operation=%s "
            "method=POST path=%s error_type=%s error=%s",
            _failed_operation(operation),
            path,
            type(exc).__name__,
            exc,
        )
        raise
    response_text = response.text
    if response.is_error:
        logger.error(
            "asset_provider_response result=failed provider=beiyan operation=%s "
            "method=POST path=%s status_code=%s body=%s",
            _failed_operation(operation),
            path,
            response.status_code,
            _json_log_value(response_text),
        )
        raise RuntimeError(
            f"咪咕管线 HTTP {response.status_code} ({path}): {response_text}"
        )
    try:
        result = response.json()
    except ValueError:
        logger.exception(
            "asset_provider_response result=failed provider=beiyan operation=%s "
            "method=POST path=%s status_code=%s error_type=invalid_json body=%s",
            _failed_operation(operation),
            path,
            response.status_code,
            _json_log_value(response_text),
        )
        raise
    if not is_query:
        logger.info(
            "asset_provider_response result=success provider=beiyan operation=%s "
            "method=POST path=%s status_code=%s body=%s",
            operation,
            path,
            response.status_code,
            _json_log_value(result),
        )
    return result


async def download(
    client: httpx.AsyncClient,
    url: str,
    output: Path,
) -> str:
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f".{output.name}.download")
    try:
        async with client.stream("GET", url, timeout=180) as response:
            response.raise_for_status()
            with temporary.open("wb") as stream:
                async for chunk in response.aiter_bytes():
                    stream.write(chunk)
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    return str(output)


async def generate_beiyan_image(
    client: httpx.AsyncClient,
    workspace: Path,
    args: dict,
) -> dict:
    """Generate Beiyan images without holding a thread during task polling."""
    from mcp.providers.beiyan import common, image_generation

    model_alias = args.get("model", "seedream-5.0-pro").lower()
    if model_alias not in image_generation.IMAGE_MODELS:
        raise ValueError(f"不支持的图片模型代号: {model_alias}")
    image_generation.validate_image_request(model_alias, args)
    max_images = image_generation._max_images(args)
    resolution, aspect_ratio, size_adjustment = image_generation._resolve_size(
        model_alias, args
    )
    references = args.get("reference_images") or []
    pic_request = None
    if references:
        pic_request = await asyncio.to_thread(
            image_generation._prepare_references,
            workspace,
            references,
            common.migu_upload_image,
        )
    service_type = "image_to_image" if references else "text_to_image"
    path = f"/portal/api/v1/{'i2i' if references else 't2i'}/create"
    timeout = float(args.get("timeout_seconds", 600))
    poll_interval = float(args.get("poll_interval_seconds", 2))
    temporary_outputs = [
        safe_temporary_path(value)
        for value in args.get("_mcp_tmp_output_paths", [])
    ]
    output_base = (
        temporary_outputs[0]
        if temporary_outputs
        else common.safe_path(
            workspace,
            args.get("output_path"),
            common.DEFAULT_ASSET_DIR / f"image-{int(time.time() * 1000)}.png",
        )
    )
    configured_outputs = (
        []
        if temporary_outputs
        else [
            common.safe_path(workspace, value, Path(value))
            for value in (args.get("output_paths") or [])
        ]
    )
    prompt = args["prompt"]

    images: list[dict] = []
    total_input_tokens = 0
    total_output_tokens = 0
    total_tokens = 0
    for produced in range(0, max_images, image_generation.MIGU_MAX_BATCH_SIZE):
        batch = min(
            image_generation.MIGU_MAX_BATCH_SIZE,
            max_images - produced,
        )
        params = image_generation._migu_image_params(
            model_alias,
            prompt,
            batch,
            resolution,
            aspect_ratio,
            pic_request,
            args.get("seed"),
        )
        body = common.migu_task_body(service_type, params)
        created_result = await migu_post(client, path, body)
        task_data = common._create_ok(created_result, path)
        task_id = str(task_data["taskId"])

        async def query(task_id: str = task_id) -> dict:
            return await migu_post(
                client,
                common.TASK_QUERY_PATH,
                {"taskId": task_id},
            )

        def transient_failure(result: dict, count: int) -> bool:
            return (
                result.get("data") is None
                and result.get("message") == "请求参数错误"
                and count < 3
            )

        result = await poll_task(
            query,
            success_statuses={"SUCCESS"},
            failure_statuses={"FAILURE"},
            timeout_seconds=timeout,
            poll_interval_seconds=poll_interval,
            task_id=task_id,
            transient_failure=transient_failure,
        )
        if result.get("status") == "FAILURE":
            data = result.get("data") or {}
            error = data.get("errorMsg") if isinstance(data, dict) else None
            raise RuntimeError(
                f"咪咕任务 {task_id} 失败: "
                f"{error or result.get('message') or '未知错误'}"
            )
        files = (result.get("data") or {}).get("files") or []
        if not files:
            raise RuntimeError("咪咕任务成功但没有返回图片文件")
        tokens = common.extract_task_tokens(result.get("data") or {})
        total_input_tokens += tokens.get("input_tokens", 0)
        total_output_tokens += tokens.get("output_tokens", 0)
        total_tokens += tokens.get("total_tokens", 0)
        for item in files:
            if temporary_outputs:
                output = temporary_outputs[len(images)]
            elif configured_outputs:
                if len(images) >= len(configured_outputs):
                    raise RuntimeError("咪咕返回图片数量超过 output_paths 数量")
                output = configured_outputs[len(images)]
            else:
                output = image_generation._indexed_path(
                    output_base,
                    len(images),
                    len(configured_outputs) or max(max_images, 1),
                )
            url = item.get("fileURL")
            if not url:
                raise RuntimeError("咪咕返回的图片缺少 fileURL")
            await download(client, url, output)
            await asyncio.to_thread(aigc_label.inject_file, output)
            images.append(
                {
                    "index": len(images) + 1,
                    "download_url": url,
                    "path": str(
                        output if temporary_outputs else output.relative_to(workspace)
                    ),
                }
            )

    record_usage(
        "image",
        model_alias,
        count=len(images),
        input_tokens=total_input_tokens,
        output_tokens=total_output_tokens,
        total_tokens=total_tokens,
    )

    response = {
        "model": model_alias,
        "endpoint_id": image_generation.IMAGE_MODELS[model_alias],
        "path": images[0]["path"],
        "download_url": images[0]["download_url"],
    }
    if size_adjustment:
        response["size_adjustment"] = size_adjustment
        response["parameter_adjustments"] = {"size": size_adjustment}
    if max_images > 1:
        response.update({"count": len(images), "images": images})
    return response


async def generate_beiyan_scene(
    client: httpx.AsyncClient,
    workspace: Path,
    args: dict,
) -> dict:
    from mcp.providers.beiyan import common

    output = common.safe_path(
        workspace,
        args.get("output_path"),
        common.DEFAULT_ASSET_DIR / f"scene-{int(time.time() * 1000)}.jpg",
    )
    configured_outputs = [
        common.safe_path(workspace, value, Path(value))
        for value in (args.get("output_paths") or [])
    ]
    scene_outputs = configured_outputs or [output]
    if any(
        path.suffix.lower() not in {".jpg", ".jpeg", ".png"}
        for path in scene_outputs
    ):
        raise ValueError("scene 的 output_path 必须使用 .jpg 或 .png 扩展名")
    scratch = args.get("_mcp_tmp_dir")
    temporary_outputs = (
        [safe_temporary_path(scratch) / path.name for path in scene_outputs]
        if scratch
        else []
    )
    save_image_request(args)
    generated = await generate_beiyan_image(
        client,
        workspace,
        {
            "prompt": args["prompt"],
            "reference_images": args.get("reference_images"),
            "model": args.get("model", "seedream-5.0-pro"),
            "output_path": (
                str(temporary_outputs[0])
                if temporary_outputs
                else str(output.relative_to(workspace))
            ),
            **(
                {"_mcp_tmp_output_paths": [str(path) for path in temporary_outputs]}
                if temporary_outputs
                else {}
            ),
            **(
                {"output_paths": [str(path) for path in temporary_outputs]}
                if temporary_outputs and configured_outputs
                else {"output_paths": args["output_paths"]}
                if configured_outputs
                else {}
            ),
            "size": args.get("size", "2048x2048"),
            **(
                {"aspect_ratio": args["aspect_ratio"]}
                if args.get("aspect_ratio")
                else {}
            ),
            "max_images": args.get("max_images", 1),
            **({"seed": args["seed"]} if "seed" in args else {}),
            **(
                {"timeout_seconds": args["timeout_seconds"]}
                if args.get("timeout_seconds") is not None
                else {}
            ),
            **(
                {"poll_interval_seconds": args["poll_interval_seconds"]}
                if args.get("poll_interval_seconds") is not None
                else {}
            ),
        },
    )
    if temporary_outputs:
        sources = generated.get("images") or [{"path": generated["path"]}]
        published = []
        for index, source in enumerate(sources):
            source_path = safe_temporary_path(source["path"])
            target = scene_outputs[index]
            target.parent.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(shutil.copy2, source_path, target)
            published.append(
                {**source, "path": str(target.relative_to(workspace))}
            )
        generated = {
            **generated,
            "path": published[0]["path"],
            **({"images": published} if generated.get("images") else {}),
        }
    return {**generated, "background_removed": False, "kind": "scene"}


async def generate_video(
    provider: str,
    client: httpx.AsyncClient,
    workspace: Path,
    args: dict,
) -> dict:
    """Create, asynchronously poll, and download a provider video task."""
    scratch = args.get("_mcp_tmp_dir")
    if provider == "beiyan":
        from mcp.providers.beiyan import common, video_generation

        created = await asyncio.to_thread(
            video_generation.create_video, workspace, args
        )
        task_id = str(created["task_id"])

        async def query() -> dict:
            return await migu_post(
                client,
                common.TASK_QUERY_PATH,
                {"taskId": task_id},
            )

        result = await poll_task(
            query,
            success_statuses={"SUCCESS"},
            failure_statuses={"FAILURE"},
            timeout_seconds=float(args.get("timeout_seconds", 600)),
            poll_interval_seconds=float(args.get("poll_interval_seconds", 5)),
            task_id=task_id,
        )
        if result.get("status") == "FAILURE":
            data = result.get("data") or {}
            error = data.get("errorMsg") if isinstance(data, dict) else None
            raise RuntimeError(
                f"咪咕视频任务 {task_id} 失败: "
                f"{error or result.get('message') or '未知错误'}"
            )
        files = (result.get("data") or {}).get("files") or []
        video_url = next(
            (
                item.get("fileURL")
                for item in files
                if item.get("fileType") == "video" and item.get("fileURL")
            ),
            None,
        )
        if not video_url:
            raise RuntimeError("视频任务成功，但响应中没有 fileType=video 的文件")
        temporary_output = args.get("_mcp_tmp_output_path")
        # ``generate_animation`` deliberately passes its private source.mp4
        # here as an absolute mcp-tmp path.  Resolve that path against mcp-tmp
        # first; it is not a user-facing workspace output path.
        if temporary_output:
            output = safe_temporary_path(temporary_output)
            final_output = None
        else:
            final_output = common.safe_path(
                workspace,
                args.get("output_path"),
                common.DEFAULT_ASSET_DIR / f"video-{task_id}.mp4",
            )
            if scratch:
                temporary_output = str(
                    safe_temporary_path(scratch) / final_output.name
                )
            output = (
                safe_temporary_path(temporary_output)
                if temporary_output
                else final_output
            )
        if output.suffix.lower() != ".mp4":
            raise ValueError("video 的 output_path 必须使用 .mp4 扩展名")
        await download(client, video_url, output)
        await asyncio.to_thread(aigc_label.inject_file, output)
        if scratch and not args.get("_mcp_tmp_output_path"):
            assert final_output is not None
            final_output.parent.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(shutil.copy2, output, final_output)
        tokens = common.extract_task_tokens(result.get("data") or {})
        record_usage(
            "video",
            args.get("model", "seedance-2.0"),
            input_tokens=tokens.get("input_tokens", 0),
            output_tokens=tokens.get("output_tokens", 0),
            total_tokens=tokens.get("total_tokens", 0),
        )
        result["path"] = str(
            final_output.relative_to(workspace)
            if scratch and not args.get("_mcp_tmp_output_path")
            else output if temporary_output else output.relative_to(workspace)
        )
    else:
        from mcp import common
        from mcp.providers.volcengine import video_generation

        created = await asyncio.to_thread(video_generation.create_video, workspace, args)
        task_id = str(created["task_id"])

        async def query() -> dict:
            return await ark_request(
                client,
                "/contents/generations/tasks/"
                + urllib.parse.quote(task_id),
            )

        result = await poll_task(
            query,
            success_statuses={"succeeded"},
            failure_statuses={"failed", "cancelled"},
            timeout_seconds=float(
                args.get("timeout_seconds", video_generation.VIDEO_TIMEOUT_SECONDS)
            ),
            poll_interval_seconds=float(args.get("poll_interval_seconds", 5)),
            task_id=task_id,
        )
        if result.get("status") != "succeeded":
            return {**result, **created}
        video_url = (result.get("content") or {}).get("video_url")
        if not video_url:
            raise RuntimeError("视频任务成功，但响应中没有 video_url")
        temporary_output = args.get("_mcp_tmp_output_path")
        if temporary_output:
            output = safe_temporary_path(temporary_output)
            final_output = None
        else:
            final_output = common.safe_path(
                workspace,
                args.get("output_path"),
                common.DEFAULT_ASSET_DIR / f"video-{task_id}.mp4",
            )
            if scratch:
                temporary_output = str(
                    safe_temporary_path(scratch) / final_output.name
                )
            output = (
                safe_temporary_path(temporary_output)
                if temporary_output
                else final_output
            )
        if output.suffix.lower() != ".mp4":
            raise ValueError("video 的 output_path 必须使用 .mp4 扩展名")
        await download(client, video_url, output)
        await asyncio.to_thread(aigc_label.inject_file, output)
        if scratch and not args.get("_mcp_tmp_output_path"):
            assert final_output is not None
            final_output.parent.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(shutil.copy2, output, final_output)
        result["path"] = str(
            final_output.relative_to(workspace)
            if scratch and not args.get("_mcp_tmp_output_path")
            else output if temporary_output else output.relative_to(workspace)
        )

    return {
        **result,
        "download_url": video_url,
        "task_id": task_id,
        "model": created["model"],
        "endpoint_id": created["endpoint_id"],
        **(
            {"parameter_adjustments": created["parameter_adjustments"]}
            if created.get("parameter_adjustments")
            else {}
        ),
    }


async def generate_animation(
    provider: str,
    client: httpx.AsyncClient,
    workspace: Path,
    args: dict,
) -> dict:
    if provider == "beiyan":
        from mcp.providers.beiyan import animation_generation as animation
        succeeded = {"SUCCESS", "succeeded"}
    else:
        from mcp import animation_generation as animation
        succeeded = {"succeeded"}

    requested_output = animation.safe_path(
        workspace,
        args.get("output_path"),
        animation.DEFAULT_ASSET_DIR / f"animation-{int(time.time() * 1000)}.webp",
    )
    output, spritesheet_output, grid_info_output = workspace_common.animation_output_paths(
        requested_output
    )

    scratch = args.get("_mcp_tmp_dir")
    working_dir = (
        safe_temporary_path(scratch)
        if scratch
        else output.parent / ".sources" / output.stem
    )
    video_path = working_dir / "source.mp4"
    video_args = animation._animation_video_args(args)
    video_args, parameter_adjustments = animation.normalize_video_parameters(
        video_args["model"].lower(), video_args
    )
    requested_resolution = str(
        args.get("resolution", animation.ANIMATION_MIN_RESOLUTION)
    ).lower()
    if requested_resolution != video_args["resolution"]:
        parameter_adjustments["resolution"] = {
            "requested": requested_resolution,
            "used": video_args["resolution"],
            "reason": "minimum_animation_resolution",
        }

    reference_report = None
    if args.get("reference_image"):
        reference_report = await asyncio.to_thread(
            animation.prepare_animation_reference,
            workspace,
            args["reference_image"],
            working_dir / "reference-first-frame.png",
            ratio=video_args["ratio"],
            background_color=args.get("background_color", "#FF00FF"),
        )
        video_args["reference_image"] = reference_report["path"]
        if scratch:
            video_args["_mcp_tmp_reference_image"] = reference_report["path"]
            if provider == "beiyan":
                reference_bytes = safe_temporary_path(
                    reference_report["path"]
                ).read_bytes()
                video_args["reference_image"] = (
                    "data:image/png;base64,"
                    + base64.b64encode(reference_bytes).decode("ascii")
                )

    video = await generate_video(
        provider,
        client,
        workspace,
        {
            **video_args,
            "output_path": (
                str(video_path) if scratch else str(video_path.relative_to(workspace))
            ),
            **({"_mcp_tmp_output_path": str(video_path)} if scratch else {}),
            "timeout_seconds": args.get(
                "timeout_seconds", animation.VIDEO_TIMEOUT_SECONDS
            ),
        },
    )
    if video.get("status") not in succeeded:
        return video

    processed = await asyncio.to_thread(
        animation.process_video_to_animation,
        workspace,
        {
            "input_path": video["path"],
            "output_dir": (
                str(working_dir) if scratch else str(working_dir.relative_to(workspace))
            ),
            **({"_mcp_tmp_input_path": video["path"], "_mcp_tmp_output_dir": str(working_dir)} if scratch else {}),
            "frames": args.get("frames"),
            "fps": max(15, args.get("fps", 18)),
            "cell_size": args.get("cell_size", "auto"),
            "padding": args.get("padding", 8),
            "alpha_threshold": args.get("alpha_threshold", 16),
            "start": args.get("start", 0),
            "background_color": args.get("background_color") or "#FF00FF",
            "components": args.get("components", "largest"),
            "anchor": args.get("anchor", "bottom"),
            **({"columns": args["columns"]} if args.get("columns") else {}),
            **({"end": args["end"]} if args.get("end") is not None else {}),
            "tolerance": args.get("tolerance") or 30,
        },
    )
    generated_webp = (
        safe_temporary_path(processed["webp"])
        if scratch
        else animation.safe_path(workspace, processed["webp"], Path(processed["webp"]))
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    if generated_webp != output:
        await asyncio.to_thread(shutil.copy2, generated_webp, output)
    generated_spritesheet = (
        safe_temporary_path(processed["spritesheet"])
        if scratch
        else animation.safe_path(
            workspace, processed["spritesheet"], Path(processed["spritesheet"])
        )
    )
    if generated_spritesheet != spritesheet_output:
        await asyncio.to_thread(shutil.copy2, generated_spritesheet, spritesheet_output)
    await asyncio.to_thread(
        workspace_common.write_animation_grid_metadata, grid_info_output, processed
    )
    processing_metadata = {
        key: processed[key]
        for key in (
            "status", "frame_count", "grid", "cell_size", "warnings",
        )
        if key in processed
    }
    combined_adjustments = {
        **parameter_adjustments,
        **(video.get("parameter_adjustments") or {}),
    }
    return {
        **processing_metadata,
        "path": str(output.relative_to(workspace)),
        "format": "webp",
        "spritesheet": str(spritesheet_output.relative_to(workspace)),
        "grid_info": str(grid_info_output.relative_to(workspace)),
        "task_id": video["task_id"],
        "model": video["model"],
        "endpoint_id": video["endpoint_id"],
        **(
            {"parameter_adjustments": combined_adjustments}
            if combined_adjustments
            else {}
        ),
        **(
            {"reference_preparation": reference_report}
            if reference_report
            else {}
        ),
    }
