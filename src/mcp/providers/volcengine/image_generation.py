import base64
import math
import shutil
import time
from pathlib import Path
from typing import Any, Callable

from mcp.temporary_assets import save_image_request

from mcp import aigc_label
from mcp.common import (
    DEFAULT_ASSET_DIR,
    download,
    image_input,
    prepare_static_reference_image,
    safe_path,
)
from mcp.providers.volcengine.common import ark_request
from mcp.temporary_assets import safe_path as safe_temporary_path


SEEDREAM_55 = "doubao-seedream-5-5-261028"

IMAGE_MODELS = {
    "seedream-5.0-lite": "ep-20260527155309-bvslz",
    "seedream-4.0": "ep-20260528143208-c94nq",
    "seedream-5.5": SEEDREAM_55,
    SEEDREAM_55: SEEDREAM_55,
}
IMAGE_MODEL_SIZE_TIERS = {
    "seedream-5.5": {"1K", "1.5K", "2K"},
    "seedream-5.0-pro": {"1K", "2K"},
    "seedream-5.0-lite": {"2K", "3K", "4K"},
    "seedream-4.0": {"1K", "2K", "4K"},
}
SEEDREAM_5_PRO_MIN_PIXELS = 1280 * 720
SEEDREAM_5_PRO_MAX_PIXELS = 4_624_220
SEEDREAM_5_PRO_MIN_RATIO = 1 / 16
SEEDREAM_5_PRO_MAX_RATIO = 16
IMAGE_MODEL_SIZE_LIMITS = {
    "seedream-5.5": {
        "min_pixels": 1280 * 720,
        "max_pixels": 2880 * 2880,
        "min_ratio": 1 / 16,
        "max_ratio": 16,
    },
    "seedream-5.0-pro": {
        "min_pixels": SEEDREAM_5_PRO_MIN_PIXELS,
        "max_pixels": SEEDREAM_5_PRO_MAX_PIXELS,
        "min_ratio": SEEDREAM_5_PRO_MIN_RATIO,
        "max_ratio": SEEDREAM_5_PRO_MAX_RATIO,
    },
    "seedream-5.0-lite": {
        "min_pixels": 2560 * 1440,
        "max_pixels": 4096 * 4096,
        "min_ratio": 1 / 16,
        "max_ratio": 16,
    },
    "seedream-4.0": {
        "min_pixels": 1280 * 720,
        "max_pixels": 4096 * 4096,
        "min_ratio": 1 / 16,
        "max_ratio": 16,
    },
}

IMAGE_MODEL_DESCRIPTION = (
    "Seedream 模型。seedream-5.5 支持 PNG/JPEG 和原生透明背景；seedream-5.0-pro 支持 1K/2K、PNG/JPEG、最多 10 张参考图；"
    "seedream-5.0-lite 支持 2K/3K/4K；seedream-4.0 支持 1K/2K/4K。"
)
IMAGE_SIZE_DESCRIPTION = (
    "输出规格，可传模型支持的分辨率档位或 WIDTHxHEIGHT。档位："
    "Seedream 5.5 为 1K/1.5K/2K（自定义尺寸总像素 921600–8294400）。"
    "Seedream 5.0 Pro 为 1K/2K，5.0 Lite 为 2K/3K/4K，4.0 为 1K/2K/4K。"
    "自定义尺寸总像素：5.0 Pro 为 921600–4624220，5.0 Lite 为 "
    "3686400–16777216，4.0 为 921600–16777216；宽高比均为 1/16–16。"
    "不符合档位或总像素范围时，MCP 会保持宽高比并自动调整到最近合法尺寸；"
    "使用档位时请在 prompt 中描述 9:16、竖屏等宽高比意图。"
)

ArkRequest = Callable[..., dict]
Download = Callable[[str, Path], str]
ImageInput = Callable[[Path, str], str]
GenerateImage = Callable[[Path, dict], dict]


def _max_images(args: dict) -> int:
    value = args.get("max_images", 1)
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or not 1 <= value <= 15
    ):
        raise ValueError("Seedream max_images 必须是 1–15 之间的整数")
    return value


def _indexed_path(path: Path, index: int, count: int) -> Path:
    if count == 1:
        return path
    return path.with_name(f"{path.stem}-{index + 1:02d}{path.suffix}")


def _nearest_size_tier(model_alias: str, requested: str) -> str:
    supported = IMAGE_MODEL_SIZE_TIERS[model_alias]
    try:
        requested_value = float(requested[:-1])
    except ValueError as exc:
        raise ValueError(
            "Seedream size 必须是 1K/2K 等档位或 WIDTHxHEIGHT"
        ) from exc
    return min(
        supported,
        key=lambda tier: (abs(float(tier[:-1]) - requested_value), float(tier[:-1])),
    )


def normalize_image_size(
    model_alias: str, size: object
) -> tuple[str | None, dict | None]:
    if size is None:
        return None, None
    if not isinstance(size, str):
        raise ValueError("Seedream size 必须是 1K/2K 等档位或 WIDTHxHEIGHT")

    normalized_tier = size.upper()
    if normalized_tier.endswith("K"):
        if normalized_tier in IMAGE_MODEL_SIZE_TIERS[model_alias]:
            return normalized_tier, None
        nearest = _nearest_size_tier(model_alias, normalized_tier)
        return nearest, {
            "requested": size,
            "used": nearest,
            "reason": "unsupported_resolution_tier",
        }

    parts = size.lower().split("x")
    if len(parts) != 2 or not all(part.isdigit() for part in parts):
        raise ValueError(
            "Seedream size 不能直接写 9:16 等比例；请使用 1K/2K 等档位并在 "
            "prompt 中描述宽高比，或传 WIDTHxHEIGHT（例如 2048x2048）"
        )
    width, height = (int(part) for part in parts)
    if width <= 0 or height <= 0:
        raise ValueError("Seedream 自定义尺寸的宽和高必须大于 0")

    limits = IMAGE_MODEL_SIZE_LIMITS[model_alias]
    ratio = width / height
    if not limits["min_ratio"] <= ratio <= limits["max_ratio"]:
        raise ValueError(
            f"{model_alias} 自定义尺寸宽高比必须在 1/16–16 之间"
        )

    pixels = width * height
    if limits["min_pixels"] <= pixels <= limits["max_pixels"]:
        return f"{width}x{height}", None

    target_pixels = (
        limits["min_pixels"]
        if pixels < limits["min_pixels"]
        else limits["max_pixels"]
    )
    scale = math.sqrt(target_pixels / pixels)
    rounding = math.ceil if pixels < limits["min_pixels"] else math.floor
    adjusted_width = max(1, rounding(width * scale))
    adjusted_height = max(1, rounding(height * scale))
    adjusted = f"{adjusted_width}x{adjusted_height}"
    return adjusted, {
        "requested": size,
        "used": adjusted,
        "reason": (
            "below_minimum_pixels"
            if pixels < limits["min_pixels"]
            else "above_maximum_pixels"
        ),
    }


def _seedream_55_format(args: dict) -> str:
    output_format = args.get("output_format")
    if output_format:
        return output_format
    output_path = str(args.get("output_path") or "")
    if args.get("background") == "transparent" or not output_path:
        return "png"
    return "png" if Path(output_path).suffix.lower() == ".png" else "jpeg"


def validate_image_request(
    model_alias: str, args: dict
) -> tuple[str | None, dict | None]:
    if model_alias == SEEDREAM_55:
        model_alias = "seedream-5.5"
    references = args.get("reference_images") or []
    if len(references) > 10:
        raise ValueError("Seedream 最多支持 10 张参考图")
    max_images = _max_images(args)
    if max_images > 1 and len(references) + max_images > 15:
        raise ValueError("Seedream 组图的参考图数量与最大输出数量之和不能超过 15")
    if model_alias == "seedream-5.5" and max_images > 1:
        raise ValueError("Seedream 5.5 单次生成一张图；批量请使用 images")
    background = args.get("background")
    output_format = args.get("output_format")
    if background is not None and (
        model_alias != "seedream-5.5" or background not in ("auto", "transparent", "opaque")
    ):
        raise ValueError("background 支持 Seedream 5.5 的 auto、transparent 或 opaque")
    if output_format is not None and (
        model_alias != "seedream-5.5" or output_format not in ("png", "jpeg")
    ):
        raise ValueError("output_format 支持 Seedream 5.5 的 png 或 jpeg")
    if model_alias == "seedream-5.5":
        output_format = _seedream_55_format(args)
        if background == "transparent" and output_format != "png":
            raise ValueError("透明背景必须使用 PNG")
        output_path = args.get("output_path")
        if output_path:
            suffix = Path(output_path).suffix.lower()
            suffixes = {".png"} if output_format == "png" else {".jpg", ".jpeg"}
            if suffix not in suffixes:
                raise ValueError(f"output_path 扩展名必须匹配输出格式 {output_format}")
    output_paths = args.get("output_paths")
    if max_images > 1 and output_paths is None:
        raise ValueError(
            "Seedream 组图必须提供 output_paths，按提示词顺序为每张图指定独立路径"
        )
    if output_paths is not None:
        if not isinstance(output_paths, list) or not all(
            isinstance(value, str) and value for value in output_paths
        ):
            raise ValueError("Seedream output_paths 必须是非空路径字符串数组")
        if len(output_paths) != max_images:
            raise ValueError("Seedream output_paths 数量必须与 max_images 相同")

    return normalize_image_size(model_alias, args.get("size"))


def generate_image(
    workspace: Path,
    args: dict,
    *,
    ark: ArkRequest = ark_request,
    download_file: Download = download,
    encode_image: ImageInput = image_input,
) -> dict:
    model_alias = args.get("model", "seedream-5.0-lite").lower()
    model = IMAGE_MODELS.get(model_alias)
    if model is None:
        raise ValueError(f"不支持的图片模型代号: {model_alias}")
    normalized_size, size_adjustment = validate_image_request(model_alias, args)
    payload: dict[str, Any] = {
        "model": model,
        "prompt": args["prompt"],
        "response_format": "url",
        "watermark": args.get("watermark", False),
    }
    max_images = _max_images(args)
    if model == SEEDREAM_55:
        payload["stream"] = False
        payload["output_format"] = _seedream_55_format(args)
        if args.get("background") is not None:
            payload["background"] = args["background"]
    elif max_images == 1:
        payload["sequential_image_generation"] = "disabled"
    else:
        payload["sequential_image_generation"] = "auto"
        payload["sequential_image_generation_options"] = {
            "max_images": max_images
        }
    if normalized_size is not None:
        payload["size"] = normalized_size
    if "seed" in args and model != SEEDREAM_55:
        payload["seed"] = args["seed"]
    if args.get("reference_images"):
        payload["image"] = [
            encode_image(
                workspace,
                prepare_static_reference_image(workspace, value),
            )
            for value in args["reference_images"]
        ]
    result = ark("/images/generations", method="POST", body=payload)
    items = result.get("data") or []
    if not items:
        raise RuntimeError("豆包图片响应中没有可用图片")
    temporary_outputs = [
        safe_temporary_path(value)
        for value in args.get("_mcp_tmp_output_paths", [])
    ]
    output_base = (
        temporary_outputs[0]
        if temporary_outputs
        else safe_path(
            workspace,
            args.get("output_path"),
            DEFAULT_ASSET_DIR
            / f"image-{int(time.time() * 1000)}."
            f"{(payload.get('output_format') or ('jpg' if items[0].get('url') else 'png'))}",
        )
    )
    configured_outputs = (
        []
        if temporary_outputs
        else [
            safe_path(workspace, value, Path(value))
            for value in (args.get("output_paths") or [])
        ]
    )
    if configured_outputs and len(items) > len(configured_outputs):
        raise RuntimeError("豆包返回图片数量超过 output_paths 数量")
    images = []
    for index, item in enumerate(items):
        if temporary_outputs:
            output = temporary_outputs[index]
        elif configured_outputs:
            output = configured_outputs[index]
        else:
            output = _indexed_path(
                output_base,
                index,
                len(items) if max_images == 1 else max(len(items), 2),
            )
        if item.get("url"):
            download_file(item["url"], output)
        elif item.get("b64_json"):
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(base64.b64decode(item["b64_json"]))
            aigc_label.inject_file(output)
        else:
            raise RuntimeError(f"豆包第 {index + 1} 张图片响应中没有可用图片")
        images.append(
            {
                "index": index + 1,
                **({"download_url": item["url"]} if item.get("url") else {}),
                "path": str(
                    output if temporary_outputs else output.relative_to(workspace)
                ),
                **{key: item[key] for key in ("size", "background", "output_format") if key in item},
            }
        )

    response = {
        "model": model_alias,
        "endpoint_id": model,
        **{key: value for key, value in images[0].items() if key != "index"},
        **(
            {"size_adjustment": size_adjustment}
            if size_adjustment is not None
            else {}
        ),
    }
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
    scratch = args.get("_mcp_tmp_dir")
    temporary_outputs = (
        [safe_temporary_path(scratch) / path.name for path in scene_outputs]
        if scratch
        else []
    )
    save_image_request(args)
    generated = generate(
        workspace,
        {
            "prompt": args["prompt"],
            "reference_images": args.get("reference_images"),
            "model": args.get("model", "seedream-5.0-lite"),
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
            "max_images": args.get("max_images", 1),
            **{key: args[key] for key in ("seed", "background", "output_format", "watermark") if key in args},
        },
    )
    if temporary_outputs:
        sources = generated.get("images") or [{"path": generated["path"]}]
        published = []
        for index, source in enumerate(sources):
            source_path = safe_temporary_path(source["path"])
            target = scene_outputs[index]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_path, target)
            published.append(
                {**source, "path": str(target.relative_to(workspace))}
            )
        generated = {
            **generated,
            "path": published[0]["path"],
            **({"images": published} if generated.get("images") else {}),
        }
    return {
        **generated,
        "background_removed": False,
        "kind": "scene",
    }
