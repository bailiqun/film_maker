import base64
import json
import mimetypes
import os
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from PIL import Image

from mcp import aigc_label


DEFAULT_ASSET_DIR = Path("public/assets/generated")


def workspace_directory() -> Path:
    runtime = Path(os.getenv("MOVIE_MCP_DATA_DIR", Path(__file__).resolve().parents[2] / ".runtime/mcp"))
    workspace = (runtime / "workspace").expanduser().resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    return workspace


def safe_path(workspace: Path, value: str | None, fallback: Path) -> Path:
    requested_value = value or str(fallback)
    requested_path = Path(requested_value)
    if requested_path.is_absolute():
        target = requested_path.resolve()
    else:
        target = (workspace / requested_path).resolve()
    if target != workspace and workspace not in target.parents:
        raise ValueError("路径必须位于本地工作区内")
    return target


def animation_output_paths(requested_path: Path) -> tuple[Path, Path, Path]:
    """Return the published animation, sheet, and grid-metadata paths.

    ``animate`` accepts an output path as a naming hint.  Its suffix is never
    part of the published contract: all three artifacts use that path's stem.
    """
    stem = requested_path.with_suffix("") if requested_path.suffix else requested_path
    return (
        stem.with_suffix(".webp"),
        stem.with_suffix(".png"),
        stem.with_suffix(".json"),
    )


def write_animation_grid_metadata(path: Path, processed: dict) -> None:
    """Persist the frame-grid data returned alongside an animation."""
    metadata = {
        key: processed[key]
        for key in ("frame_count", "grid", "cell_size", "warnings")
        if key in processed
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    aigc_label.inject_file(path)


def download(url: str, output: Path) -> str:
    output.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(url, timeout=180) as response:
        output.write_bytes(response.read())
    aigc_label.inject_file(output)
    return str(output)


def image_input(workspace: Path, value: str) -> str:
    if value.startswith(("http://", "https://", "data:", "asset:")):
        return value
    path = safe_path(workspace, value, Path(value))
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    encoded = base64.b64encode(path.read_bytes()).decode()
    return f"data:{mime};base64,{encoded}"


def prepare_static_reference_image(workspace: Path, value: str) -> str:
    """Convert a WebP/GIF reference into a single-frame PNG in the workspace.

    Animated image containers must not be sent to image/video providers as-is:
    some providers reject them or expand every frame into a contact sheet.
    Other image formats are kept unchanged.
    """
    if value.startswith("data:"):
        media_type = value.partition(",")[0].lower()
        is_animated_format = media_type.startswith(
            ("data:image/webp", "data:image/gif")
        )
    elif value.startswith(("http://", "https://")):
        is_animated_format = (
            Path(urllib.parse.urlparse(value).path).suffix.lower()
            in {".webp", ".gif"}
        )
    else:
        source_path = safe_path(workspace, value, Path(value))
        is_animated_format = source_path.suffix.lower() in {".webp", ".gif"}

    if not is_animated_format:
        return value

    input_dir = safe_path(workspace, ".migu/inputs", Path(".migu/inputs"))
    input_dir.mkdir(parents=True, exist_ok=True)
    if value.startswith(("http://", "https://", "data:")):
        source_path = input_dir / f"reference-{uuid.uuid4().hex}.img"
        download(value, source_path)

    output_path = input_dir / f"reference-first-frame-{uuid.uuid4().hex}.png"
    with Image.open(source_path) as opened:
        opened.seek(0)
        first_frame = opened.convert("RGBA")
        first_frame.save(output_path, "PNG")
    aigc_label.inject_file(output_path)
    return str(output_path.relative_to(workspace))
