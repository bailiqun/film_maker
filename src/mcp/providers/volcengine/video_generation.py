import base64
import math
import mimetypes
import re
import time
import urllib.parse
from pathlib import Path
from typing import Callable

from mcp.common import (
    DEFAULT_ASSET_DIR,
    download,
    image_input,
    prepare_static_reference_image,
    safe_path,
)
from mcp.providers.volcengine.common import ark_request
from mcp.temporary_assets import safe_path as safe_temporary_path


VIDEO_MODELS = {
    "seedance-2.0": "ep-20260527155438-x5rkq",
    #"seedance-2.0-fast": "doubao-seedance-2-0-fast-260128",
}
VIDEO_MODEL_RESOLUTIONS = {
    "seedance-2.0": {"480p", "720p", "1080p", "4k"},
    #"seedance-2.0-fast": {"480p", "720p"},
}
VIDEO_RATIOS = {"21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"}
VIDEO_MIN_DURATION = 4
VIDEO_MAX_DURATION = 15
VIDEO_SMART_DURATION = -1
VIDEO_TIMEOUT_SECONDS = 600
VIDEO_RESOLUTION_HEIGHTS = {
    "480p": 480,
    "720p": 720,
    "1080p": 1080,
    "4k": 2160,
}

ArkRequest = Callable[..., dict]
Download = Callable[[str, Path], str]
ImageInput = Callable[[Path, str], str]
CreateVideo = Callable[[Path, dict], dict]
FetchVideo = Callable[[Path, dict], dict]


def _adjustment(requested: object, used: object, reason: str) -> dict:
    return {"requested": requested, "used": used, "reason": reason}


def _nearest_video_ratio(value: str) -> str:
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

    requested_ratio = width / height
    fixed_ratios = VIDEO_RATIOS - {"adaptive"}
    return min(
        fixed_ratios,
        key=lambda ratio: abs(
            math.log(requested_ratio)
            - math.log(int(ratio.split(":")[0]) / int(ratio.split(":")[1]))
        ),
    )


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


def normalize_video_parameters(
    model_alias: str, args: dict
) -> tuple[dict, dict]:
    if model_alias not in VIDEO_MODELS:
        raise ValueError(f"不支持的视频模型代号: {model_alias}")

    normalized = dict(args)
    adjustments: dict[str, dict] = {}

    ratio = str(args.get("ratio", "1:1")).lower()
    if ratio not in VIDEO_RATIOS:
        nearest = _nearest_video_ratio(ratio)
        adjustments["ratio"] = _adjustment(
            args.get("ratio"), nearest, "nearest_supported_ratio"
        )
        ratio = nearest
    normalized["ratio"] = ratio

    duration = args.get("duration", 5)
    if isinstance(duration, bool) or not isinstance(duration, (int, float)):
        raise ValueError("Seedance duration 必须是 -1 或数值秒数")
    if not math.isfinite(duration):
        raise ValueError("Seedance duration 必须是有限数值")
    if duration == VIDEO_SMART_DURATION:
        normalized_duration = VIDEO_SMART_DURATION
    else:
        normalized_duration = min(
            VIDEO_MAX_DURATION,
            max(VIDEO_MIN_DURATION, math.floor(duration + 0.5)),
        )
    if duration != normalized_duration:
        adjustments["duration"] = _adjustment(
            duration, normalized_duration, "nearest_supported_duration"
        )
    normalized["duration"] = normalized_duration

    resolution = str(args.get("resolution", "720p")).lower()
    supported = VIDEO_MODEL_RESOLUTIONS[model_alias]
    if resolution not in supported:
        requested_height = _resolution_height(resolution)
        nearest = min(
            supported,
            key=lambda candidate: (
                abs(VIDEO_RESOLUTION_HEIGHTS[candidate] - requested_height),
                VIDEO_RESOLUTION_HEIGHTS[candidate],
            ),
        )
        adjustments["resolution"] = _adjustment(
            args.get("resolution"), nearest, "nearest_supported_resolution"
        )
        resolution = nearest
    normalized["resolution"] = resolution
    return normalized, adjustments


def validate_video_request(model_alias: str, args: dict) -> None:
    normalize_video_parameters(model_alias, args)


def _audio_reference_input(workspace: Path, value: str) -> str:
    if value.startswith(("https://", "http://", "asset://")):
        return value
    if value.startswith("data:"):
        if value.startswith(("data:audio/mp3;base64,", "data:audio/mpeg;base64,", "data:audio/wav;base64,")):
            return value.replace("data:audio/mpeg;", "data:audio/mp3;", 1)
        raise ValueError("参考音频 data URL 必须使用 MP3 或 WAV")
    path = safe_path(workspace, value, Path(value))
    audio_format = path.suffix.lower().removeprefix(".")
    if audio_format not in {"mp3", "wav"} or not path.is_file():
        raise ValueError("参考音频必须是 workspace 内存在的 MP3 或 WAV 文件")
    if not 0 < path.stat().st_size <= 15_000_000:
        raise ValueError("参考音频文件大小必须大于 0 且不超过 15 MB")
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:audio/{audio_format};base64,{encoded}"


def create_video(
    workspace: Path,
    args: dict,
    *,
    ark: ArkRequest = ark_request,
    encode_image: ImageInput = image_input,
) -> dict:
    model_alias = args.get("model", "seedance-2.0").lower()
    model = VIDEO_MODELS.get(model_alias)
    if model is None:
        raise ValueError(f"不支持的视频模型代号: {model_alias}")
    normalized_args, parameter_adjustments = normalize_video_parameters(
        model_alias, args
    )
    audio_references = args.get("reference_audios")
    if audio_references is not None:
        if (
            not isinstance(audio_references, list)
            or not 1 <= len(audio_references) <= 3
            or not all(isinstance(item, str) and item.strip() for item in audio_references)
        ):
            raise ValueError("reference_audios 必须包含 1–3 个音频文件或链接")
        if not args.get("reference_image"):
            raise ValueError("Seedance 2.0 的 reference_audios 必须配合 reference_image")
        if not args.get("generate_audio", True):
            raise ValueError("使用参考音频时必须开启 generate_audio")
    reference_audio_urls = [
        _audio_reference_input(workspace, item) for item in audio_references or ()
    ]
    content: list[dict] = [{"type": "text", "text": args["prompt"]}]
    if args.get("reference_image"):
        temporary_reference = args.get("_mcp_tmp_reference_image")
        if temporary_reference:
            reference_path = safe_temporary_path(temporary_reference)
            reference_image = (
                "data:"
                + (mimetypes.guess_type(reference_path.name)[0] or "image/png")
                + ";base64,"
                + base64.b64encode(reference_path.read_bytes()).decode("ascii")
            )
        else:
            reference_image = prepare_static_reference_image(
                workspace, args["reference_image"]
            )
        content.append(
            {
                "type": "image_url",
                "image_url": {
                    "url": (
                        reference_image
                        if temporary_reference
                        else encode_image(workspace, reference_image)
                    )
                },
                "role": "reference_image" if reference_audio_urls else "first_frame",
            }
        )
    content.extend(
        {"type": "audio_url", "audio_url": {"url": url}, "role": "reference_audio"}
        for url in reference_audio_urls
    )
    payload = {
        "model": model,
        "content": content,
        "ratio": normalized_args["ratio"],
        "duration": normalized_args["duration"],
        "resolution": normalized_args["resolution"],
        "watermark": args.get("watermark", False),
        "generate_audio": args.get("generate_audio", True),
        "return_last_frame": args.get("return_last_frame", False),
    }
    if "seed" in args:
        payload["seed"] = args["seed"]
    result = ark(
        "/contents/generations/tasks",
        method="POST",
        body=payload,
    )
    return {
        "task_id": result["id"],
        "status": "queued",
        "model": model_alias,
        "endpoint_id": model,
        **(
            {"parameter_adjustments": parameter_adjustments}
            if parameter_adjustments
            else {}
        ),
    }


def get_video(
    workspace: Path,
    args: dict,
    *,
    ark: ArkRequest = ark_request,
    download_file: Download = download,
) -> dict:
    timeout_seconds = float(
        args.get("timeout_seconds", VIDEO_TIMEOUT_SECONDS)
    )
    poll_interval = float(args.get("poll_interval_seconds", 5))
    if timeout_seconds <= 0 or poll_interval <= 0:
        raise ValueError("timeout_seconds 和 poll_interval_seconds 必须大于 0")
    deadline = time.monotonic() + timeout_seconds
    max_attempts = max(1, int(timeout_seconds / poll_interval) + 2)
    for _attempt in range(max_attempts):
        result = ark(
            f"/contents/generations/tasks/{urllib.parse.quote(args['task_id'])}"
        )
        if (
            not args.get("wait", True)
            or result.get("status") in {"succeeded", "failed", "cancelled"}
        ):
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"等待视频任务 {args['task_id']} 超时")
        time.sleep(min(poll_interval, remaining))
    else:
        raise TimeoutError(f"等待视频任务 {args['task_id']} 超时")
    if result.get("status") != "succeeded":
        return result
    video_url = result.get("content", {}).get("video_url")
    if not video_url:
        raise RuntimeError("视频任务成功，但响应中没有 video_url")
    output = safe_path(
        workspace,
        args.get("output_path"),
        DEFAULT_ASSET_DIR / f"video-{args['task_id']}.mp4",
    )
    if output.suffix.lower() != ".mp4":
        raise ValueError("video 的 output_path 必须使用 .mp4 扩展名")
    download_file(video_url, output)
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
        **(
            {"parameter_adjustments": created["parameter_adjustments"]}
            if created.get("parameter_adjustments")
            else {}
        ),
    }
