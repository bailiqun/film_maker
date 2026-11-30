"""AI 生成图片的即时压缩（管线对齐 ui-compress）。

压缩内嵌在 ``aigc_label.inject_file`` 的注入流程里：先压缩原始字节，
再写 AIGC 标识——标识永远落在最终字节上，之后没有任何处理再碰这个
文件，因此无需「标识回植」逻辑，dist 构建拿到的一直是压缩态。

逐格式管线（参数取自 ui-compress 智能档 quality=75）：
  PNG  : pngquant 量化 -> advpng 无损再压缩（oxipng 的 bookworm 替代）
  JPEG : Pillow 重编码（mozjpeg cjpeg 的替代），渐进式 + optimize
  GIF  : gifsicle -O3 纯无损优化
  WebP : 跳过（已是压缩格式）

不变式：不改格式、不改文件名、不缩放；结果不小于原文件则保留原件。
所有失败只计数不抛错——压缩是增强步骤，绝不能让图片生成或标识注入失败。
压缩工具只保证部署在 MCP server 宿主机上；缺失时自动降级保留原件。
"""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
import subprocess
import tempfile
import threading
from contextvars import ContextVar
from pathlib import Path

try:
    from PIL import Image  # MCP server 环境已安装 Pillow
except ImportError:  # pragma: no cover - 仅极端环境
    Image = None

logger = logging.getLogger(__name__)

# scope -> {"orig": int, "out": int, "by_status": {status: count}}
_stats_lock = threading.Lock()
_stats: dict[Path, dict] = {}

# 单图预算：逐图即时压缩没有 dist 全量批次，只保留单文件子进程上限
# （对齐 ui-compress queue.go 的单工具超时量级）。
SUBPROCESS_TIMEOUT_SECONDS = 60.0

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

JPEG_QUALITY = 75  # ui-compress DefaultQuality
PNGQUANT_MIN_QUALITY = 10  # ui-compress 智能档固定区间 10-98
PNGQUANT_MAX_QUALITY = 98
PNGQUANT_SPEED = 3  # quality 75 -> 1 + (100-75)/10 = 3（四舍五入前的整数档）

_REPORT_NAME = "image-compress.json"

# 统计聚合 scope（workspace），由 server.py 在每次 MCP 调用入口设置。
# aigc_label.inject_file 不知道 workspace，压缩发生在注入流程内部，
# 统计归属靠该上下文传递。
_scope: ContextVar[Path | None] = ContextVar("movie_image_compress_scope", default=None)


def set_scope(workspace: Path | None):
    """写入当前上下文的统计 scope（workspace），返回复原 token。"""
    return _scope.set(workspace)


def reset_scope(token) -> None:
    _scope.reset(token)


def is_enabled() -> bool:
    """压缩开关：MOVIE_MCP_IMAGE_COMPRESS（默认开）。"""
    value = os.environ.get("MOVIE_MCP_IMAGE_COMPRESS", "1").strip().lower()
    return value not in ("0", "false", "no", "off")


def _tool_available(name: str) -> bool:
    return shutil.which(name) is not None


# ---------------------------------------------------------------------------
# 逐格式压缩
# ---------------------------------------------------------------------------


def _run(command: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=SUBPROCESS_TIMEOUT_SECONDS,
        check=False,
    )


def _is_pngquant_skip(result: subprocess.CompletedProcess) -> bool:
    if result.returncode in (98, 99):
        return True
    stderr = result.stderr or b""
    return any(
        token in stderr
        for token in (b"Skipped", b"skipped", b"quality limit")
    )


def _compress_png(data: bytes, tmp_dir: Path) -> bytes | None:
    """pngquant 量化（失败一次后降 min-quality 重试）+ advpng 无损再压缩。

    pngquant 缺失时降级为 advpng 纯无损优化（对齐 ui-compress 的
    pngLosslessOnly 路径）；两者都缺失则返回 None 按跳过处理。
    """
    source = tmp_dir / "in.png"
    target = tmp_dir / "out.png"
    if not _tool_available("pngquant"):
        if _tool_available("advpng"):
            return _advpng_lossless(data, source)
        return None
    source.write_bytes(data)

    def quantize(min_quality: int):
        result = _run([
            "pngquant",
            f"--quality={min_quality}-{PNGQUANT_MAX_QUALITY}",
            f"--speed={PNGQUANT_SPEED}",
            "--force",
            f"--output={target}",
            "--",
            str(source),
        ])
        if result.returncode != 0:
            if _is_pngquant_skip(result) and min_quality > 5:
                return "retry"
            return "skip"
        return "ok"

    outcome = quantize(PNGQUANT_MIN_QUALITY)
    if outcome == "retry":
        outcome = quantize(5)
    if outcome != "ok":
        return None  # pngquant 拒绝或失败：压不小，保留原件
    if not target.is_file():
        return None

    result_bytes = target.read_bytes()

    # advpng 无损再压缩（ui-compress 用 oxipng -o 2；bookworm 无 oxipng）。
    if _tool_available("advpng") and result_bytes:
        target.write_bytes(result_bytes)
        optimized = _run(["advpng", "-z4", str(target)])
        if optimized.returncode == 0 and target.is_file():
            candidate = target.read_bytes()
            if len(candidate) < len(result_bytes):
                result_bytes = candidate
    return result_bytes if result_bytes else None


def _advpng_lossless(data: bytes, source: Path) -> bytes | None:
    """pngquant 缺失时的纯无损降级：仅 advpng -z4（对齐 ui-compress）。"""
    if not data:
        return None
    source.write_bytes(data)
    result = _run(["advpng", "-z4", str(source)])
    if result.returncode != 0 or not source.is_file():
        return None
    optimized = source.read_bytes()
    return optimized if optimized else None


def _compress_jpeg(data: bytes, tmp_dir: Path) -> bytes | None:
    """Pillow 重编码（cjpeg 的替代）：渐进式 + optimize。"""
    if Image is None:
        return None
    try:
        with Image.open(io.BytesIO(data)) as opened:
            frame = opened.convert("RGB") if opened.mode != "RGB" else opened.copy()
        buffer = io.BytesIO()
        frame.save(
            buffer,
            "JPEG",
            quality=JPEG_QUALITY,
            optimize=True,
            progressive=True,
        )
        return buffer.getvalue()
    except Exception:  # noqa: BLE001 - 单文件失败不影响其余文件
        return None


def _compress_gif(data: bytes, tmp_dir: Path) -> bytes | None:
    """gifsicle -O3 纯无损优化（保动画帧）。"""
    if not _tool_available("gifsicle"):
        return None
    source = tmp_dir / "in.gif"
    target = tmp_dir / "out.gif"
    source.write_bytes(data)
    result = _run(["gifsicle", "-O3", "-o", str(target), str(source)])
    if result.returncode != 0 or not target.is_file():
        return None
    output = target.read_bytes()
    return output or None


_FORMAT_BY_MAGIC = (
    ("png", PNG_SIGNATURE),
    ("gif", b"GIF8"),
    ("jpeg", b"\xff\xd8\xff"),
)


def detect_format(path: Path) -> str | None:
    """按魔数识别真实图片格式；扩展名只是初筛。"""
    try:
        with path.open("rb") as handle:
            head = handle.read(16)
    except OSError:
        return None
    for kind, magic in _FORMAT_BY_MAGIC:
        if head.startswith(magic):
            return kind
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def compress_file(path: Path) -> dict:
    """压缩单个图片，原位替换，返回结果记录。

    供 aigc_label 注入流程在写标识前调用；任何异常都吞掉并记录，
    绝不阻塞图片生成。
    """
    stat = {
        "file": path.name,
        "orig": None,
        "out": None,
        "status": "skipped",
    }
    try:
        if not path.is_file():
            stat["status"] = "missing"
            return stat
        stat["orig"] = path.stat().st_size
        kind = detect_format(path)
        if kind is None or kind == "webp":
            stat["status"] = "skipped-format"
            return stat
        original = path.read_bytes()
        if not original:
            stat["status"] = "skipped-format"
            return stat

        with tempfile.TemporaryDirectory(prefix="movie-img-") as temporary:
            tmp_dir = Path(temporary)
            if kind == "png":
                compressed = _compress_png(original, tmp_dir)
            elif kind == "jpeg":
                compressed = _compress_jpeg(original, tmp_dir)
            else:
                compressed = _compress_gif(original, tmp_dir)
        stat["format"] = kind

        if compressed is None:
            stat["status"] = "skipped-tool"
            return stat
        if len(compressed) >= len(original):
            stat["status"] = "kept-larger"
            stat["out"] = stat["orig"]
            return stat

        # 原子写：先写同目录临时文件再替换，避免半写状态。
        temp_path = path.with_name(path.name + ".movie-compress-tmp")
        try:
            temp_path.write_bytes(compressed)
            temp_path.replace(path)
        finally:
            if temp_path.exists():
                temp_path.unlink()
        stat["status"] = "compressed"
        stat["out"] = len(compressed)
        return stat
    except subprocess.TimeoutExpired:
        stat["status"] = "error-timeout"
        return stat
    except Exception as exc:  # noqa: BLE001 - 单文件失败不阻塞生成
        stat["status"] = f"error:{type(exc).__name__}"
        return stat


def compress_file_for_injection(path: Path) -> None:
    """注入流程专用入口：压缩失败绝不抛错（inject_file 的前置步骤）。

    统计归属当前 scope（未设置则跳过统计）。
    """
    if not is_enabled():
        return
    stat = compress_file(path)
    scope = _scope.get()
    if scope is not None:
        _record(scope, stat)
    if stat["status"] in ("error-timeout",) or stat["status"].startswith("error:"):
        logger.warning(
            "image_compress %s: %s", stat["status"], stat.get("file")
        )
    elif stat["status"] == "compressed":
        logger.info("image_compress compressed: %s", stat.get("file"))


# ---------------------------------------------------------------------------
# scope 级统计与报告
# ---------------------------------------------------------------------------


def _record(scope: Path, stat: dict) -> None:
    """把单文件结果聚合到 scope（workspace）的内存统计。"""
    scope = Path(scope).resolve()
    with _stats_lock:
        bucket = _stats.setdefault(scope, {"orig": 0, "out": 0, "by_status": {}})
        orig = stat.get("orig")
        out = stat.get("out")
        if isinstance(orig, int):
            bucket["orig"] += orig
        # 口径修正：skipped/kept/error 状态 out 缺省按 orig 计，绝不把
        # 「原样保留的文件」算成节省（旧 _summarize 的虚增 bug 在此修复）。
        if isinstance(out, int):
            bucket["out"] += out
        elif isinstance(orig, int):
            bucket["out"] += orig
        status = str(stat.get("status", "unknown"))
        bucket["by_status"][status] = bucket["by_status"].get(status, 0) + 1


def write_report(scope: Path) -> dict | None:
    """把 scope 的累计统计写到 ``scope/.movie/image-compress.json``。

    逐文件压缩是长会话内分散发生的，报告每次压缩后即写（幂等覆盖），
    进程重启后统计清零属预期——报告只反映本进程会话的压缩情况。
    """
    scope = Path(scope).resolve()
    with _stats_lock:
        bucket = _stats.get(scope)
        if not bucket or not bucket["by_status"]:
            return None
        summary = {
            "status": "done",
            "files": sum(bucket["by_status"].values()),
            "orig_bytes": bucket["orig"],
            "out_bytes": bucket["out"],
            "saved_bytes": max(0, bucket["orig"] - bucket["out"]),
            "saved_ratio": (
                round(max(0, bucket["orig"] - bucket["out"]) / bucket["orig"], 4)
                if bucket["orig"]
                else 0.0
            ),
            "by_status": dict(bucket["by_status"]),
        }
    try:
        report_path = scope / ".movie" / _REPORT_NAME
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    except OSError:
        logger.warning("image_compress report write failed: %s", scope)
    return summary
