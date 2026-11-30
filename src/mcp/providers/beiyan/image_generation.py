import logging
import math
import time
from pathlib import Path
from typing import Any, Callable

from mcp.temporary_assets import save_image_request
from mcp.common import prepare_static_reference_image
from mcp.usage_tracker import record_usage

try:
    from .common import (
        DEFAULT_ASSET_DIR,
        download,
        extract_task_tokens,
        materialize_data_image,
        migu_request_and_poll,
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
        materialize_data_image,
        migu_request_and_poll,
        migu_task_body,
        migu_upload_image,
        reject_legacy_asset_reference,
        safe_path,
    )


logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 咪咕管线模型映射：即梦 Seedream（附录 3.3：文生图/图生图 modelId = M18）
# 保留原有别名，统一映射到咪咕 mode；version 按附录 3.4 取值。
# ---------------------------------------------------------------------------
IMAGE_MODELS = {
    "seedream-5.0-pro": "M18",
    "seedream-5.0-lite": "M18",
    "seedream-4.0": "M18",
}
IMAGE_MODEL_VERSIONS = {
    "seedream-5.0-pro": "common_v5.0_pro",
    "seedream-5.0-lite": "common_v5.0",
    "seedream-4.0": "common_v4.5",
}
# common_v5.0 支持 2k/3k/4k；common_v4.5 支持 2k/4k（1K 自动升档为 2K）
IMAGE_MODEL_SIZE_TIERS = {
    "seedream-5.0-pro": {"2K", "3K", "4K"},
    "seedream-5.0-lite": {"2K", "3K", "4K"},
    "seedream-4.0": {"2K", "4K"},
}
IMAGE_MODEL_SIZE_LIMITS = {
    "seedream-5.0-pro": {"min_pixels": 1280 * 720, "max_pixels": 4_624_220},
    "seedream-5.0-lite": {"min_pixels": 2560 * 1440, "max_pixels": 4096 * 4096},
    "seedream-4.0": {"min_pixels": 1280 * 720, "max_pixels": 4096 * 4096},
}
# Public compatibility constants retained from the original provider adapter.
SEEDREAM_5_PRO_MIN_PIXELS = IMAGE_MODEL_SIZE_LIMITS["seedream-5.0-pro"][
    "min_pixels"
]
SEEDREAM_5_PRO_MAX_PIXELS = IMAGE_MODEL_SIZE_LIMITS["seedream-5.0-pro"][
    "max_pixels"
]
SEEDREAM_5_PRO_MIN_RATIO = 1 / 16
SEEDREAM_5_PRO_MAX_RATIO = 16
# 咪咕 Seedream 支持的宽高比
IMAGE_ASPECT_RATIOS = [
    "21:9", "16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16",
]
# 咪咕 Seedream 单次任务最大生成张数（batchSize [1,4]）
MIGU_MAX_BATCH_SIZE = 4

IMAGE_MODEL_DESCRIPTION = (
    "即梦 Seedream（咪咕管线 M18）。seedream-5.0-pro/lite 使用 common_v5.0，"
    "支持 2K/3K/4K；seedream-4.0 使用 common_v4.5，支持 2K/4K。"
)
IMAGE_SIZE_DESCRIPTION = (
    "输出规格。可传 2K/3K/4K 档位，或 WIDTHxHEIGHT（例如 2048x1024，"
    "将映射为最接近的支持宽高比）；也可另传 aspect_ratio 直接指定宽高比。"
)

Poll = Callable[..., dict]
Download = Callable[[str, Path], str]
UploadImage = Callable[[Path], dict]
GenerateImage = Callable[[Path, dict], dict]


def _max_images(args: dict) -> int:
    value = args.get("max_images", 1)
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or not 1 <= value <= 15
    ):
        raise ValueError("max_images 必须是 1–15 之间的整数")
    return value


def _indexed_path(path: Path, index: int, count: int) -> Path:
    if count == 1:
        return path
    return path.with_name(f"{path.stem}-{index + 1:02d}{path.suffix}")


def _nearest_size_tier(model_alias: str, requested: str) -> str:
    supported = IMAGE_MODEL_SIZE_TIERS[model_alias]
    try:
        requested_value = int(requested[:-1])
    except ValueError as exc:
        raise ValueError(
            "Seedream size 必须是 2K/3K/4K 等档位或 WIDTHxHEIGHT"
        ) from exc
    return min(
        supported,
        key=lambda tier: (
            abs(int(tier[:-1]) - requested_value),
            int(tier[:-1]),
        ),
    )


def _nearest_aspect_ratio(width: int, height: int) -> str:
    target = math.log(width / height)
    best, best_distance = IMAGE_ASPECT_RATIOS[0], float("inf")
    for ratio in IMAGE_ASPECT_RATIOS:
        ratio_width, ratio_height = (int(part) for part in ratio.split(":"))
        distance = abs(math.log(ratio_width / ratio_height) - target)
        if distance < best_distance:
            best, best_distance = ratio, distance
    return best


def _resolve_size(model_alias: str, args: dict) -> tuple[str, str, dict | None]:
    """把 size/aspect_ratio 参数映射为咪咕的 resolution 与 aspectRatio。"""
    aspect = args.get("aspect_ratio")
    if aspect is not None and aspect not in IMAGE_ASPECT_RATIOS:
        choices = "、".join(IMAGE_ASPECT_RATIOS)
        raise ValueError(f"不支持的 aspect_ratio={aspect}；可用值：{choices}")

    size = args.get("size")
    if size is None:
        return "2K", aspect or "1:1", None
    if not isinstance(size, str):
        raise ValueError("size 必须是 2K/4K 等档位或 WIDTHxHEIGHT")

    normalized_tier = size.upper()
    if normalized_tier.endswith("K"):
        requested_tier = normalized_tier
        if normalized_tier == "1K":
            # 咪咕 Seedream 最低 2K，自动升档
            normalized_tier = "2K"
        supported = IMAGE_MODEL_SIZE_TIERS[model_alias]
        if normalized_tier not in supported:
            normalized_tier = min(
                supported,
                key=lambda tier: (
                    abs(int(tier[:-1]) - int(normalized_tier[:-1])),
                    int(tier[:-1]),
                ),
            )
        adjustment = (
            {"requested": size, "used": normalized_tier, "reason": "unsupported_resolution_tier"}
            if requested_tier != normalized_tier
            else None
        )
        return normalized_tier, aspect or "1:1", adjustment

    parts = size.lower().split("x")
    if len(parts) != 2 or not all(part.isdigit() for part in parts):
        raise ValueError(
            "size 不能直接写 9:16 等比例；请使用 2K/4K 等档位并另传 "
            "aspect_ratio，或传 WIDTHxHEIGHT（例如 2048x1024）"
        )
    width, height = (int(part) for part in parts)
    if width <= 0 or height <= 0:
        raise ValueError("自定义尺寸的宽和高必须大于 0")
    # Pixel dimensions specify the reference geometry/aspect, not a tier upgrade.
    return "2K", aspect or _nearest_aspect_ratio(width, height), None


def normalize_image_size(
    model_alias: str, size: object
) -> tuple[str | None, dict | None]:
    """保留原版公开辅助函数，同时按北研 Seedream 规格归一化。

    旧版火山调用方可能直接导入这个函数。候选服务内部改用
    ``_resolve_size``，但保留该入口可以避免外部测试/集成代码导入失败。
    对 ``WIDTHxHEIGHT`` 输入返回北研可接受的分辨率档位，并把比例调整
    记录在 adjustment 中；实际请求会由 ``_resolve_size`` 同时发送比例。
    """
    if size is None:
        return None, None
    if model_alias not in IMAGE_MODELS:
        raise ValueError(f"不支持的图片模型代号: {model_alias}")
    if not isinstance(size, str):
        raise ValueError("Seedream size 必须是 2K/3K/4K 等档位或 WIDTHxHEIGHT")
    normalized = size.upper()
    if normalized.endswith("K"):
        requested = normalized
        if requested == "1K":
            normalized = "2K"
        supported = IMAGE_MODEL_SIZE_TIERS[model_alias]
        if normalized not in supported:
            normalized = min(
                supported,
                key=lambda tier: (
                    abs(int(tier[:-1]) - int(normalized[:-1])),
                    int(tier[:-1]),
                ),
            )
        return normalized, (
            {"requested": size, "used": normalized, "reason": "unsupported_resolution_tier"}
            if requested != normalized
            else None
        )
    parts = size.lower().split("x")
    if len(parts) != 2 or not all(part.isdigit() for part in parts):
        raise ValueError("Seedream size 必须是 2K/3K/4K 等档位或 WIDTHxHEIGHT")
    width, height = (int(part) for part in parts)
    if width <= 0 or height <= 0:
        raise ValueError("Seedream 自定义尺寸的宽和高必须大于 0")
    limits = IMAGE_MODEL_SIZE_LIMITS[model_alias]
    ratio = width / height
    if not 1 / 16 <= ratio <= 16:
        raise ValueError(f"{model_alias} 自定义尺寸宽高比必须在 1/16–16 之间")
    pixels = width * height
    if limits["min_pixels"] <= pixels <= limits["max_pixels"]:
        return f"{width}x{height}", None
    target_pixels = limits["min_pixels"] if pixels < limits["min_pixels"] else limits["max_pixels"]
    scale = math.sqrt(target_pixels / pixels)
    rounding = math.ceil if pixels < limits["min_pixels"] else math.floor
    adjusted = f"{max(1, rounding(width * scale))}x{max(1, rounding(height * scale))}"
    return adjusted, {
        "requested": size,
        "used": adjusted,
        "reason": "below_minimum_pixels" if pixels < limits["min_pixels"] else "above_maximum_pixels",
    }


def validate_image_request(
    model_alias: str, args: dict
) -> tuple[str | None, dict | None]:
    if model_alias not in IMAGE_MODELS:
        raise ValueError(f"不支持的图片模型代号: {model_alias}")
    references = args.get("reference_images") or []
    max_images = _max_images(args)
    largest_batch = min(MIGU_MAX_BATCH_SIZE, max_images)
    max_references = 15 - largest_batch
    if len(references) > max_references:
        raise ValueError(
            f"当前单批生成 {largest_batch} 张时最多支持 {max_references} 张参考图"
        )
    output_paths = args.get("output_paths")
    if max_images > 1 and output_paths is None:
        raise ValueError(
            "组图必须提供 output_paths，按提示词顺序为每张图指定独立路径"
        )
    if output_paths is not None:
        if not isinstance(output_paths, list) or not all(
            isinstance(value, str) and value for value in output_paths
        ):
            raise ValueError("output_paths 必须是非空路径字符串数组")
        if len(output_paths) != max_images:
            raise ValueError("output_paths 数量必须与 max_images 相同")
    _resolve_size(model_alias, args)
    return normalize_image_size(model_alias, args.get("size"))


def _prepare_references(
    workspace: Path,
    references: list[str],
    upload_image: UploadImage,
) -> dict:
    """把参考图准备成 jiMengPicReq：本地文件先上传管线，URL 直接引用。

    文档要求 picPath/picUrl 必填其一：已上传管线的填管线返回的 path，
    未上传的填公网 URL；refPicId 同步携带。
    """
    ref_pic_ids: list[str] = []
    pic_paths: list[str] = []
    pic_urls: list[str] = []
    for value in references:
        value = prepare_static_reference_image(workspace, value)
        reject_legacy_asset_reference(value)
        if value.startswith("data:"):
            value = str(materialize_data_image(workspace, value))
        if value.startswith(("http://", "https://")):
            pic_urls.append(value)
            continue
        local = safe_path(workspace, value, Path(value))
        uploaded = upload_image(local)
        picture_id = (
            uploaded.get("pictureId") or uploaded.get("picId") or ""
        )
        if not picture_id:
            raise RuntimeError(f"参考图上传管线后未返回 pictureId: {value}")
        ref_pic_ids.append(str(picture_id))
        picture_path = (
            uploaded.get("picturePath") or uploaded.get("picPath") or ""
        )
        if picture_path:
            pic_paths.append(str(picture_path))
            continue
        picture_url = (
            uploaded.get("pictureURL") or uploaded.get("picUrl") or ""
        )
        if picture_url:
            pic_urls.append(str(picture_url))
            continue
        raise RuntimeError(f"参考图上传管线后未返回可用路径: {value}")
    pic_request: dict[str, Any] = {}
    if ref_pic_ids:
        pic_request["refPicId"] = ref_pic_ids
    if pic_paths:
        pic_request["picPath"] = pic_paths
    if pic_urls:
        pic_request["picUrl"] = pic_urls
    return pic_request


def _migu_image_params(
    model_alias: str,
    prompt: str,
    batch: int,
    resolution: str,
    aspect_ratio: str,
    pic_request: dict | None,
    seed: int | None,
) -> dict:
    params: dict[str, Any] = {
        "mode": IMAGE_MODELS[model_alias],
        "prompt": prompt,
        "version": IMAGE_MODEL_VERSIONS.get(model_alias, "common_v5.0"),
        "batchSize": str(batch),
        "aspectRatio": aspect_ratio,
        "resolution": resolution,
    }
    if seed is not None:
        params["seed"] = seed
        params["seedFlag"] = False
    if pic_request:
        params["jiMengReq"] = {"jiMengPicReq": pic_request}
    return params


def generate_image(
    workspace: Path,
    args: dict,
    *,
    poll: Poll = migu_request_and_poll,
    download_file: Download = download,
    upload_image: UploadImage = migu_upload_image,
) -> dict:
    model_alias = args.get("model", "seedream-5.0-pro").lower()
    if model_alias not in IMAGE_MODELS:
        raise ValueError(f"不支持的图片模型代号: {model_alias}")
    validate_image_request(model_alias, args)

    max_images = _max_images(args)
    resolution, aspect_ratio, size_adjustment = _resolve_size(model_alias, args)
    references = args.get("reference_images") or []
    pic_request = (
        _prepare_references(workspace, references, upload_image)
        if references
        else None
    )
    service_type = "image_to_image" if references else "text_to_image"
    path = f"/portal/api/v1/{'i2i' if references else 't2i'}/create"
    timeout = args.get("timeout_seconds", 600)

    output_base = safe_path(
        workspace,
        args.get("output_path"),
        DEFAULT_ASSET_DIR / f"image-{int(time.time() * 1000)}.png",
    )
    configured_outputs = [
        safe_path(workspace, value, Path(value))
        for value in (args.get("output_paths") or [])
    ]

    prompt = args["prompt"]

    # 咪咕单任务 batchSize 上限为 4，超出部分拆为多个任务顺序生成
    images: list[dict] = []
    produced = 0
    total_input_tokens = 0
    total_output_tokens = 0
    total_tokens = 0
    while produced < max_images:
        batch = min(MIGU_MAX_BATCH_SIZE, max_images - produced)
        params = _migu_image_params(
            model_alias,
            prompt,
            batch,
            resolution,
            aspect_ratio,
            pic_request,
            args.get("seed"),
        )
        body = migu_task_body(service_type, params)
        data = poll(path, body, timeout=timeout)
        tokens = extract_task_tokens(data)
        total_input_tokens += tokens.get("input_tokens", 0)
        total_output_tokens += tokens.get("output_tokens", 0)
        total_tokens += tokens.get("total_tokens", 0)
        files = data.get("files") or []
        if not files:
            raise RuntimeError("咪咕任务成功但没有返回图片文件")
        for item in files:
            if configured_outputs:
                if len(images) >= len(configured_outputs):
                    raise RuntimeError("咪咕返回图片数量超过 output_paths 数量")
                output = configured_outputs[len(images)]
            else:
                output = _indexed_path(
                    output_base,
                    len(images),
                    len(configured_outputs) or max(max_images, 1),
                )
            url = item.get("fileURL")
            if not url:
                raise RuntimeError("咪咕返回的图片缺少 fileURL")
            download_file(url, output)
            images.append(
                {
                    "index": len(images) + 1,
                    "path": str(output.relative_to(workspace)),
                }
            )
        produced += batch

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
        "endpoint_id": IMAGE_MODELS[model_alias],
        "path": images[0]["path"],
    }
    if size_adjustment:
        # Keep the original response field for existing callers.  The
        # provider-neutral parameter_adjustments field is also exposed for
        # newer REST/MCP clients.
        response["size_adjustment"] = size_adjustment
        response["parameter_adjustments"] = {"size": size_adjustment}
    if max_images > 1:
        response.update({"count": len(images), "images": images})
    return response


def generate_scene(
    workspace: Path,
    args: dict,
    *,
    generate: GenerateImage = generate_image,
) -> dict:
    timestamp = int(time.time() * 1000)
    output = safe_path(
        workspace,
        args.get("output_path"),
        DEFAULT_ASSET_DIR / f"scene-{timestamp}.jpg",
    )
    configured_outputs = [
        safe_path(workspace, value, Path(value))
        for value in (args.get("output_paths") or [])
    ]
    scene_outputs = configured_outputs or [output]
    if any(
        path.suffix.lower() not in {".jpg", ".jpeg", ".png"}
        for path in scene_outputs
    ):
        raise ValueError("scene 的 output_path 必须使用 .jpg 或 .png 扩展名")
    save_image_request(args)
    generated = generate(
        workspace,
        {
            "prompt": args["prompt"],
            "reference_images": args.get("reference_images"),
            "model": args.get("model", "seedream-5.0-pro"),
            "output_path": str(output.relative_to(workspace)),
            **(
                {"output_paths": args["output_paths"]}
                if args.get("output_paths")
                else {}
            ),
            "size": args.get("size", "2048x2048"),
            **({"aspect_ratio": args["aspect_ratio"]} if args.get("aspect_ratio") else {}),
            "max_images": args.get("max_images", 1),
            **({"seed": args["seed"]} if "seed" in args else {}),
        },
    )
    return {
        **generated,
        "background_removed": False,
        "kind": "scene",
    }
