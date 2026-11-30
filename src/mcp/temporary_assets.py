"""Server-side scratch storage for MCP-generated asset intermediates."""

import json
import os
import shutil
import time
import uuid
from datetime import datetime, time as datetime_time, timedelta
from pathlib import Path


DEFAULT_RETENTION_DAYS = 7


def root(data_dir: Path | None = None) -> Path:
    configured = os.getenv("MOVIE_MCP_TMP_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    return (
        (data_dir or Path(os.getenv("MOVIE_MCP_DATA_DIR", Path(__file__).resolve().parents[2] / ".runtime/mcp")).expanduser())
        / "scratch"
    ).resolve()


def retention_seconds() -> int:
    raw_value = os.getenv("MOVIE_MCP_TMP_RETENTION_DAYS")
    if raw_value is None:
        days = DEFAULT_RETENTION_DAYS
    else:
        try:
            days = int(raw_value)
        except ValueError as exc:
            raise ValueError("MOVIE_MCP_TMP_RETENTION_DAYS 必须是正整数") from exc
        if days < 1:
            raise ValueError("MOVIE_MCP_TMP_RETENTION_DAYS 必须大于零")
    return days * 24 * 60 * 60


def seconds_until_next_cleanup(now: datetime | None = None) -> float:
    """Return the wait time until the next local midnight cleanup."""
    current = now or datetime.now().astimezone()
    next_midnight = datetime.combine(
        current.date() + timedelta(days=1), datetime_time.min, tzinfo=current.tzinfo
    )
    return (next_midnight - current).total_seconds()


def request_directory(parent: Path | None = None) -> Path:
    """Create an isolated scratch directory for one request or batch item."""
    directory = (parent or root()) / uuid.uuid4().hex
    directory.mkdir(parents=True)
    return directory


def safe_path(value: str | Path) -> Path:
    """Resolve an internal path and reject attempts to leave scratch storage."""
    path = Path(value).resolve()
    base = root()
    if path == base or base not in path.parents:
        raise ValueError("MCP 临时路径必须位于临时目录内")
    return path


def save_image_request(args: dict) -> None:
    """Keep the exact image prompt and its public parameters beside intermediates."""
    if not args.get("_mcp_tmp_dir"):
        return
    directory = safe_path(args["_mcp_tmp_dir"])
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "prompt.txt").write_text(args["prompt"], encoding="utf-8")
    fields = (
        "prompt", "output_path", "output_paths", "reference_images", "model",
        "size", "aspect_ratio", "max_images", "seed",
    )
    request = {key: args[key] for key in fields if key in args}
    (directory / "request.json").write_text(
        json.dumps(request, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def cleanup_expired(*, now: float | None = None) -> list[Path]:
    """Remove whole request directories with no file modified in the last seven days."""
    cutoff = (time.time() if now is None else now) - retention_seconds()
    base = root()
    if not base.is_dir():
        return []
    removed: list[Path] = []
    for request_dir in base.iterdir():
        if not request_dir.is_dir() or request_dir.is_symlink():
            continue
        newest = request_dir.stat().st_mtime
        for path in request_dir.rglob("*"):
            if not path.is_symlink():
                newest = max(newest, path.stat().st_mtime)
        if newest < cutoff:
            shutil.rmtree(request_dir)
            removed.append(request_dir)
    return removed
