import logging
import math
import re
import time
from pathlib import Path
from typing import Callable

from mcp.common import prepare_static_reference_image
from mcp.usage_tracker import record_usage

try:
    from .common import (
        DEFAULT_ASSET_DIR,
        download,
        extract_task_tokens,
        materialize_image_reference,
        md5_of_file,
        migu_post,
        migu_query_task,
        migu_task_body,
        migu_upload_image,
        reject_legacy_asset_reference,
        safe_path,
    )
except ImportError:
    from common import (
        DEFAULT_ASSET_DIR,
        download,
        extract_task_tokens,
        materialize_image_reference,
        md5_of_file,
        migu_post,
        migu_query_task,
        migu_task_body,
        migu_upload_image,
        reject_legacy_asset_reference,
        safe_path,
    )


logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 咪咕管线模型映射（附录 3.3）：
# 文生视频 即梦AI（Seedance 2.0） -> M53；图生视频 -> M54
# ---------------------------------------------------------------------------
VIDEO_MODELS = {
    "seedance-2.0": "M53",
    "seedance-2.0-fast": "M53",
    "seedance-2.0-mini": "M53",
}
# 文生视频/图生视频对应的即梦子模型：7=seedance 2.0，8=seedance 2.0 fast
VIDEO_SUB_MODEL_IDS = {
    "seedance-2.0": "7",
    "seedance-2.0-fast": "8",
    "seedance-2.0-mini": "8",
}
IMAGE_TO_VIDEO_MODE = "M54"
VIDEO_MODEL_RESOLUTIONS = {
    "seedance-2.0": {"480p", "720p"},
    "seedance-2.0-fast": {"480p", "720p"},
    "seedance-2.0-mini": {"480p", "720p"},
}
VIDEO_RATIOS = {"21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"}
VIDEO_MIN_DURATION = 4
VIDEO_MAX_DURATION = 15
VIDEO_SMART_DURATION = -1
VIDEO_TIMEOUT_SECONDS = 600
VIDEO_RESOLUTION_HEIGHTS = {"480p": 480, "720p": 720}

Download = Callable[[str, Path], str]
CreateVideo = Callable[[Path, dict], dict]
FetchVideo = Callable[[Path, dict], dict]


def _adjustment(requested: object, used: object, reason: str) -> dict:
    return {"requested": requested, "used": used, "reason": reason}


def _nearest_ratio(value: str) -> str:
    parts = value.split(":")
    if len(parts) != 2:
        raise ValueError("Seedance ratio 必须是 adaptive 或 WIDTH:HEIGHT，例如 16:9")
    try:
        width, height = (float(part) for part in parts)
    except ValueError as exc:
        raise ValueError(
            "Seedance ratio 必须是 adaptive 或 WIDTH:HEIGHT，例如 16:9"
        ) from exc
    if width <= 0 or height <= 0:
        raise ValueError("Seedance ratio 的宽和高必须大于 0")
    requested = width / height
    return min(
        VIDEO_RATIOS - {"adaptive"},
        key=lambda ratio: abs(
            math.log(requested)
            - math.log(
                int(ratio.split(":")[0]) / int(ratio.split(":")[1])
            )
        ),
    )


def _nearest_video_ratio(value: str) -> str:
    """Compatibility alias retained from the original provider adapter."""
    return _nearest_ratio(value)


def _resolution_height(value: str) -> int:
    normalized = value.lower()
    if normalized in VIDEO_RESOLUTION_HEIGHTS:
        return VIDEO_RESOLUTION_HEIGHTS[normalized]
    match = re.fullmatch(r"(\d+)p", normalized)
    if match:
        return int(match.group(1))
    match = re.fullmatch(r"(\d+(?:\.\d+)?)k", normalized)
    if match:
        return round(float(match.group(1)) * 540)
    raise ValueError(
        "Seedance resolution 必须是 480p/720p/1080p/4k 等分辨率档位"
    )


def normalize_video_parameters(model_alias: str, args: dict) -> tuple[dict, dict]:
    if model_alias not in VIDEO_MODELS:
        raise ValueError(f"不支持的视频模型代号: {model_alias}")
    normalized = dict(args)
    adjustments: dict = {}
    ratio = str(args.get("ratio", "1:1")).lower()
    if ratio not in VIDEO_RATIOS:
        used = _nearest_ratio(ratio)
        adjustments["ratio"] = _adjustment(
            args.get("ratio"), used, "nearest_supported_ratio"
        )
        ratio = used
    normalized["ratio"] = ratio
    duration = args.get("duration", 5)
    if isinstance(duration, bool) or not isinstance(duration, (int, float)):
        raise ValueError("Seedance duration 必须是 4–15 秒或 -1")
    if not math.isfinite(duration):
        raise ValueError("Seedance duration 必须是有限数值")
    used_duration = (
        VIDEO_MAX_DURATION
        if duration == VIDEO_SMART_DURATION
        else min(
            VIDEO_MAX_DURATION,
            max(VIDEO_MIN_DURATION, math.floor(duration + 0.5)),
        )
    )
    if duration != used_duration:
        adjustments["duration"] = _adjustment(
            duration,
            used_duration,
            (
                "unsupported_smart_duration"
                if duration == VIDEO_SMART_DURATION
                else "nearest_supported_duration"
            ),
        )
    normalized["duration"] = used_duration
    if args.get("watermark"):
        adjustments["watermark"] = _adjustment(
            True, False, "unsupported_by_migu_seedance"
        )
    if args.get("return_last_frame"):
        adjustments["return_last_frame"] = _adjustment(
            True, False, "unsupported_by_migu_seedance"
        )
    resolution = str(args.get("resolution", "720p")).lower()
    supported = VIDEO_MODEL_RESOLUTIONS[model_alias]
    if resolution not in supported:
        requested_height = _resolution_height(resolution)
        used_resolution = min(
            supported,
            key=lambda item: (
                abs(VIDEO_RESOLUTION_HEIGHTS[item] - requested_height),
                VIDEO_RESOLUTION_HEIGHTS[item],
            ),
        )
        adjustments["resolution"] = _adjustment(
            args.get("resolution"),
            used_resolution,
            "nearest_supported_resolution",
        )
        resolution = used_resolution
    normalized["resolution"] = resolution
    return normalized, adjustments


def validate_video_request(model_alias: str, args: dict) -> None:
    normalize_video_parameters(model_alias, args)


def _map_ratio(ratio: str) -> str:
    # 咪咕即梦 Seedance 支持 auto（根据输入自动选择比例）
    return "auto" if ratio == "adaptive" else ratio


def _reference_image_refs(
    workspace: Path, value: str
) -> tuple[list[dict], dict, dict]:
    """把首帧参考图准备成 commonRefs 与 jiMeng.pic 引用。

    - http(s) URL：直接以 url 引用，refId 取 URL 的 MD5；
    - workspace 内本地文件：先上传管线，再使用管线返回的 path 与 sourceId。
    """
    value = prepare_static_reference_image(workspace, value)
    reject_legacy_asset_reference(value)
    if value.startswith("data:") or value.startswith(("http://", "https://")):
        if value.startswith("data:"):
            local = materialize_image_reference(workspace, value)
            uploaded = migu_upload_image(local, model_id=IMAGE_TO_VIDEO_MODE)
            picture_id = uploaded.get("pictureId") or uploaded.get("picId") or ""
            if not picture_id:
                raise RuntimeError("data URL 上传管线后未返回 pictureId")
            picture_path = uploaded.get("picturePath") or uploaded.get("picPath") or ""
            picture_url = uploaded.get("pictureURL") or uploaded.get("picUrl") or ""
            source_id = uploaded.get("sourceId") or md5_of_file(local)
            ref = {"type": "image", "refId": str(source_id)}
            if picture_path:
                ref["path"] = picture_path
            elif picture_url:
                ref["url"] = picture_url
            else:
                raise RuntimeError("data URL 上传管线后未返回可用路径")
            return [ref], {"picId": str(picture_id)}, {
                # 旧 MCP 语义是“首帧图”；北研 referenceOptions 的 normal
                # 模式正好限制为一张图片。多图参考模式仍由北研原生接口保留，
                # 但不改变现有 reference_image 调用方的首帧含义。
                "type": "normal", "images": [str(picture_id)]
            }
        ref = {"url": value, "type": "image", "refId": md5_of_url(value)}
        # Seedance referenceOptions 需要管线资源 ID；公网 URL 先下载并上传。
        local = materialize_image_reference(workspace, value)
        uploaded = migu_upload_image(local, model_id=IMAGE_TO_VIDEO_MODE)
        picture_id = uploaded.get("pictureId") or uploaded.get("picId") or ""
        if not picture_id:
            raise RuntimeError("公网首帧上传管线后未返回 pictureId")
        source_id = uploaded.get("sourceId") or md5_of_file(local)
        ref["refId"] = str(source_id)
        picture_path = uploaded.get("picturePath") or uploaded.get("picPath") or ""
        picture_url = uploaded.get("pictureURL") or uploaded.get("picUrl") or value
        if picture_path:
            ref["path"] = picture_path
            ref.pop("url", None)
        else:
            ref["url"] = picture_url
        return [ref], {"picId": str(picture_id)}, {
            "type": "normal", "images": [str(picture_id)]
        }

    local = safe_path(workspace, value, Path(value))
    uploaded = migu_upload_image(local, model_id=IMAGE_TO_VIDEO_MODE)
    picture_path = uploaded.get("picturePath") or ""
    picture_url = uploaded.get("pictureURL") or ""
    source_id = uploaded.get("sourceId") or md5_of_file(local)
    ref: dict = {"type": "image", "refId": str(source_id)}
    if picture_path:
        ref["path"] = picture_path
    elif picture_url:
        ref["url"] = picture_url
    else:
        raise RuntimeError("参考图上传管线后未返回可用路径")
    picture_id = uploaded.get("pictureId") or uploaded.get("picId") or ""
    if not picture_id:
        raise RuntimeError("参考图上传管线后未返回 pictureId")
    return [ref], {"picId": str(picture_id)}, {
        "type": "normal", "images": [str(picture_id)]
    }


def md5_of_url(value: str) -> str:
    import hashlib

    return hashlib.md5(value.encode("utf-8")).hexdigest()


def create_video(workspace: Path, args: dict) -> dict:
    model_alias = args.get("model", "seedance-2.0").lower()
    mode = VIDEO_MODELS.get(model_alias)
    if mode is None:
        raise ValueError(f"不支持的视频模型代号: {model_alias}")
    normalized_args, parameter_adjustments = normalize_video_parameters(model_alias, args)
    args = normalized_args

    duration = args.get("duration", 5)
    generate_audio = bool(args.get("generate_audio", True))
    sub_model_id = VIDEO_SUB_MODEL_IDS[model_alias]
    reference_image = args.get("reference_image")

    if reference_image:
        # 图生视频：M54 + commonRefs 首帧图
        common_refs, pic_extra, reference_options = _reference_image_refs(
            workspace, reference_image
        )
        ji_meng_pic = {
            "subModelId": sub_model_id,
            "duration": duration,
            "isSound": generate_audio,
            **pic_extra,
        }
        params = {
            "mode": IMAGE_TO_VIDEO_MODE,
            "prompt": args["prompt"],
            "aspectRatio": _map_ratio(args.get("ratio", "1:1")),
            "duration": str(duration),
            "resolution": str(args.get("resolution", "720p")).lower(),
            "commonRefs": common_refs,
            "jiMeng": {"type": 2, "pic": ji_meng_pic},
        }
        # 文档规定 Seedance 图生视频必须在 jiMeng.pic 下携带
        # referenceOptions；去掉 None，避免改变已有调用方的普通请求体。
        params["jiMeng"]["pic"]["referenceOptions"] = reference_options
        if "seed" in args:
            parameter_adjustments["seed"] = _adjustment(
                args["seed"], None, "unsupported_by_migu_seedance_i2v"
            )
        body = migu_task_body("image_to_video", params, uid=args.get("uid"))
        create_path = "/portal/api/v1/i2v/create"
        used_mode = IMAGE_TO_VIDEO_MODE
    else:
        # 文生视频：M53 + jiMeng.txt
        params = {
            "mode": mode,
            "prompt": args["prompt"],
            "aspectRatio": _map_ratio(args.get("ratio", "1:1")),
            "duration": str(duration),
            "resolution": str(args.get("resolution", "720p")).lower(),
            "jiMeng": {
                "type": 1,
                "txt": {
                    "subModelId": sub_model_id,
                    "duration": duration,
                    "isSound": generate_audio,
                },
            },
        }
        if "seed" in args:
            parameter_adjustments["seed"] = _adjustment(
                args["seed"], None, "unsupported_by_migu_seedance_t2v"
            )
        body = migu_task_body("text_to_video", params, uid=args.get("uid"))
        create_path = "/portal/api/v1/t2v/create"
        used_mode = mode

    result = migu_post(create_path, body)
    code = str(result.get("code", ""))
    if code not in {"SUCCESS", "200"}:
        message = result.get("message") or result.get("massge") or ""
        raise RuntimeError(
            f"咪咕视频任务创建失败 ({create_path}): code={code} {message}"
        )
    task_id = (result.get("data") or {}).get("taskId")
    if not task_id:
        raise RuntimeError(f"咪咕视频任务响应缺少 taskId: {result}")
    return {
        "task_id": task_id,
        "status": "queued",
        "model": model_alias,
        "endpoint_id": used_mode,
        **({"parameter_adjustments": parameter_adjustments} if parameter_adjustments else {}),
    }


def get_video(
    workspace: Path,
    args: dict,
    *,
    download_file: Download = download,
) -> dict:
    timeout_seconds = float(args.get("timeout_seconds", 600))
    poll_interval = float(args.get("poll_interval_seconds", 5))
    if timeout_seconds <= 0 or poll_interval <= 0:
        raise ValueError("timeout_seconds 和 poll_interval_seconds 必须大于 0")
    deadline = time.monotonic() + timeout_seconds
    task_id = str(args["task_id"])
    result: dict = {}
    max_attempts = max(1, int(timeout_seconds / poll_interval) + 2)
    for _attempt in range(max_attempts):
        query = migu_query_task(task_id)
        status = query.get("status")
        if not args.get("wait", True) or status in {"SUCCESS", "FAILURE"}:
            result = query
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"等待咪咕视频任务 {args['task_id']} 超时")
        time.sleep(min(poll_interval, remaining))
    else:
        raise TimeoutError(f"等待咪咕视频任务 {args['task_id']} 超时")

    if result.get("status") != "SUCCESS":
        # 保持原来的结构：未成功时直接返回原始响应
        data = result.get("data") or {}
        error = data.get("errorMsg") if isinstance(data, dict) else None
        if result.get("status") == "FAILURE":
            raise RuntimeError(
                f"咪咕视频任务 {args['task_id']} 失败: "
                f"{error or result.get('message') or '未知错误'}"
            )
        return result

    data = result.get("data") or {}
    files = data.get("files") or []
    video_url = next(
        (
            item.get("fileURL")
            for item in files
            if item.get("fileType") == "video" and item.get("fileURL")
        ),
        None,
    )
    if not video_url:
        raise RuntimeError("视频任务成功，但响应中没有 fileType=video 的可下载文件")
    output = safe_path(
        workspace,
        args.get("output_path"),
        DEFAULT_ASSET_DIR / f"video-{args['task_id']}.mp4",
    )
    if output.suffix.lower() != ".mp4":
        raise ValueError("video 的 output_path 必须使用 .mp4 扩展名")
    download_file(video_url, output)
    tokens = extract_task_tokens(data)
    model = args.get("model", "seedance-2.0")
    record_usage(
        "video",
        model,
        input_tokens=tokens.get("input_tokens", 0),
        output_tokens=tokens.get("output_tokens", 0),
        total_tokens=tokens.get("total_tokens", 0),
    )
    result["path"] = str(output.relative_to(workspace))
    return result


def generate_video(
    workspace: Path,
    args: dict,
    *,
    create: CreateVideo = create_video,
    fetch: FetchVideo = get_video,
) -> dict:
    created = create(workspace, args)
    completed = fetch(
        workspace,
        {
            "task_id": created["task_id"],
            "wait": True,
            "timeout_seconds": args.get(
                "timeout_seconds", VIDEO_TIMEOUT_SECONDS
            ),
            **(
                {"output_path": args["output_path"]}
                if args.get("output_path")
                else {}
            ),
        },
    )
    return {
        **completed,
        "task_id": created["task_id"],
        "model": created["model"],
        "endpoint_id": created["endpoint_id"],
        **({"parameter_adjustments": created["parameter_adjustments"]} if created.get("parameter_adjustments") else {}),
    }
