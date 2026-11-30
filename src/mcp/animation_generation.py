import json
import subprocess
import sys
import time
from pathlib import Path

from PIL import Image

from mcp import aigc_label
from mcp.common import DEFAULT_ASSET_DIR, safe_path
from mcp.temporary_assets import safe_path as safe_temporary_path
from mcp.providers.volcengine import video_generation as _video_generation


VIDEO_RESOLUTION_HEIGHTS = _video_generation.VIDEO_RESOLUTION_HEIGHTS
VIDEO_TIMEOUT_SECONDS = _video_generation.VIDEO_TIMEOUT_SECONDS
normalize_video_parameters = _video_generation.normalize_video_parameters

REFERENCE_CANVAS_LONG_EDGE = 1024
REFERENCE_SUBJECT_MAX_RATIO = 0.70
ANIMATION_MIN_RESOLUTION = "1080p"
RATIO_DIMENSIONS = {
    "21:9": (21, 9),
    "16:9": (16, 9),
    "4:3": (4, 3),
    "1:1": (1, 1),
    "3:4": (3, 4),
    "9:16": (9, 16),
}


def _hex_rgb(value: str) -> tuple[int, int, int]:
    normalized = value.lstrip("#")
    if len(normalized) != 6:
        raise ValueError("动画背景色必须是六位 RGB 十六进制颜色")
    try:
        return tuple(int(normalized[index:index + 2], 16) for index in (0, 2, 4))
    except ValueError as exc:
        raise ValueError("动画背景色必须是六位 RGB 十六进制颜色") from exc


def _reference_canvas_size(
    ratio: str,
    source_size: tuple[int, int],
) -> tuple[int, int]:
    ratio_width, ratio_height = RATIO_DIMENSIONS.get(ratio, source_size)
    if ratio_width >= ratio_height:
        return (
            REFERENCE_CANVAS_LONG_EDGE,
            round(REFERENCE_CANVAS_LONG_EDGE * ratio_height / ratio_width),
        )
    return (
        round(REFERENCE_CANVAS_LONG_EDGE * ratio_width / ratio_height),
        REFERENCE_CANVAS_LONG_EDGE,
    )


def prepare_animation_reference(
    workspace: Path,
    reference_image: str,
    output_path: Path,
    *,
    ratio: str,
    background_color: str,
) -> dict:
    """Place a tight transparent asset on a video-sized screen-color canvas."""
    source_path = safe_path(workspace, reference_image, Path(reference_image))
    with Image.open(source_path) as opened:
        opened.seek(0)
        source = opened.convert("RGBA")
    alpha = source.getchannel("A")
    subject_bbox = alpha.point(lambda value: 255 if value >= 16 else 0).getbbox()
    if subject_bbox is None:
        raise ValueError("动画参考图没有可见主体")
    subject = source.crop(subject_bbox)
    canvas_size = _reference_canvas_size(ratio, source.size)
    maximum_size = (
        max(1, round(canvas_size[0] * REFERENCE_SUBJECT_MAX_RATIO)),
        max(1, round(canvas_size[1] * REFERENCE_SUBJECT_MAX_RATIO)),
    )
    scale = min(
        maximum_size[0] / subject.width,
        maximum_size[1] / subject.height,
    )
    subject_size = (
        max(1, round(subject.width * scale)),
        max(1, round(subject.height * scale)),
    )
    subject = subject.resize(subject_size, Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", canvas_size, (*_hex_rgb(background_color), 255))
    position = (
        (canvas_size[0] - subject.width) // 2,
        (canvas_size[1] - subject.height) // 2,
    )
    canvas.alpha_composite(subject, position)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.convert("RGB").save(output_path, "PNG")
    aigc_label.inject_file(output_path)
    return {
        "path": str(
            output_path
            if output_path.is_absolute() and workspace not in output_path.parents
            else output_path.relative_to(workspace)
        ),
        "source_size": list(source.size),
        "subject_bbox": list(subject_bbox),
        "canvas_size": list(canvas_size),
        "subject_size": list(subject_size),
        "subject_max_ratio": REFERENCE_SUBJECT_MAX_RATIO,
    }


def _animation_video_args(args: dict) -> dict:
    background = args.get("background_color", "#FF00FF")
    requested_resolution = str(
        args.get("resolution", ANIMATION_MIN_RESOLUTION)
    ).lower()
    requested_height = VIDEO_RESOLUTION_HEIGHTS.get(requested_resolution)
    resolution = (
        ANIMATION_MIN_RESOLUTION
        if requested_height is not None
        and requested_height
        < VIDEO_RESOLUTION_HEIGHTS[ANIMATION_MIN_RESOLUTION]
        else requested_resolution
    )
    return {
        "prompt": (
            f"{args['prompt']}。固定机位和固定构图，完整主体在每一帧都必须位于"
            "画面正中央，并在四周各保留至少 15% 的均匀安全留白；所有肢体、头发、"
            "武器、服饰和配件在每一帧都必须"
            "完整可见，不得接触或超出画面边缘；仅允许原地局部动作，主体中心位置"
            "和整体大小必须保持不变，禁止主体整体平移、漂移、跳出画面、靠近或"
            "远离镜头，禁止缩放、推拉、摇移和跟随镜头，禁止近景、特写和裁切；"
            f"动作首尾自然衔接；主体本身不得使用与背景色 {background} "
            "相同或接近的颜色；"
            f"背景必须是均匀纯色 {background}，无渐变、无纹理、无压缩色块、"
            "无阴影、"
            "无地面、无文字、无粒子、无镜头运动；不得生成任何投影、"
            "接触阴影、地面阴影、环境阴影或光晕；轮廓清晰，适合色键抠图制作"
        ),
        "reference_image": args.get("reference_image"),
        "model": args.get("model", "seedance-2.0"),
        "ratio": args.get("ratio", "1:1"),
        "duration": args.get("duration", 5),
        "resolution": resolution,
        "watermark": False,
        "generate_audio": False,
        "return_last_frame": False,
        **({"seed": args["seed"]} if "seed" in args else {}),
    }


def process_video_to_animation(workspace: Path, args: dict) -> dict:
    temporary_input = args.get("_mcp_tmp_input_path")
    temporary_output = args.get("_mcp_tmp_output_dir")
    video_path = (
        safe_temporary_path(temporary_input)
        if temporary_input
        else safe_path(workspace, args["input_path"], Path(args["input_path"]))
    )
    output_dir = (
        safe_temporary_path(temporary_output)
        if temporary_output
        else safe_path(
            workspace,
            args.get("output_dir"),
            DEFAULT_ASSET_DIR / f"animation-{int(time.time() * 1000)}",
        )
    )
    command = [
        sys.executable,
        str(Path(__file__).parent / "scripts" / "video_to_spritesheet.py"),
        str(video_path),
        str(output_dir),
        "--cell-size",
        args.get("cell_size", "auto"),
        "--start",
        str(args.get("start", 0)),
        "--components",
        args.get("components", "largest"),
        "--anchor",
        args.get("anchor", "bottom"),
        "--sizing",
        "stable",
        "--padding",
        str(args.get("padding", 8)),
        "--alpha-threshold",
        str(args.get("alpha_threshold", 16)),
        "--strict-validation",
        "--global-chroma-key",
        "--despill",
        "0.9",
        "--tolerance",
        str(args.get("tolerance") or 30),
    ]
    if args.get("frames") is not None:
        command.extend(["--frames", str(args["frames"])])
    else:
        command.extend(["--fps", str(max(15, args.get("fps", 18)))])
    for key, flag in (
        ("columns", "--columns"),
        ("end", "--end"),
        ("background_color", "--background-color"),
    ):
        if args.get(key) is not None:
            command.extend([flag, str(args[key])])
    process = subprocess.run(
        command, capture_output=True, text=True, timeout=600
    )
    if process.returncode != 0:
        raise RuntimeError(
            f"动画 WebP 处理失败: {process.stderr.strip()}"
        )
    manifest = json.loads(process.stdout)
    aigc_label.inject_file(manifest["outputs"]["animation_webp"])
    aigc_label.inject_file(manifest["outputs"]["spritesheet"])
    return {
        "status": "succeeded",
        "webp": str(
            Path(manifest["outputs"]["animation_webp"])
            if temporary_output
            else Path(manifest["outputs"]["animation_webp"]).relative_to(workspace)
        ),
        "spritesheet": str(
            Path(manifest["outputs"]["spritesheet"])
            if temporary_output
            else Path(manifest["outputs"]["spritesheet"]).relative_to(workspace)
        ),
        "frame_count": manifest["frame_count"],
        "grid": manifest["grid"],
        "cell_size": manifest["cell_size"],
        "warnings": manifest["warnings"],
    }


