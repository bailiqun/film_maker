#!/usr/bin/env python3
"""Extract video frames, remove a border-connected color background, and build a sprite sheet."""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

try:
    import cv2
except ImportError:  # pragma: no cover - compatibility for minimal installs
    cv2 = None


MIN_OUTPUT_FPS = 15.0
DEFAULT_OUTPUT_FPS = 18.0
DEFAULT_ALPHA_THRESHOLD = 16
DEFAULT_AUTO_CELL_MAX_SIZE = 512
DEFAULT_MAX_PROCESSING_EDGE = 600
BORDER_COVERAGE_THRESHOLD = 0.03
BORDER_CONNECTED_AREA_THRESHOLD = 0.10
SEVERE_BORDER_COVERAGE_THRESHOLD = 0.10
SEVERE_BORDER_CONNECTED_AREA_THRESHOLD = 0.60
MAX_BORDER_FRAME_RATIO = 0.35
MAX_CONSECUTIVE_BORDER_FRAME_RATIO = 0.18
MIN_CONSECUTIVE_BORDER_FRAMES = 12
EDGE_WINDOW_RATIO = 0.10
EDGE_WINDOW_FAILURE_RATIO = 0.80
MIN_EDGE_WINDOW_FRAMES = 5


def parse_size(value: str) -> tuple[int, int] | None:
    if value.lower() == "auto":
        return None
    try:
        width, height = (int(v) for v in value.lower().split("x", 1))
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            "Use auto or WIDTHxHEIGHT, for example 512x512"
        ) from exc
    if width < 32 or height < 32:
        raise argparse.ArgumentTypeError("Cell dimensions must be at least 32 pixels")
    return width, height


def parse_color(value: str) -> np.ndarray:
    value = value.lstrip("#")
    if len(value) != 6:
        raise argparse.ArgumentTypeError("Use a six-digit RGB hex color such as #70a9a6")
    try:
        return np.asarray([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("Invalid RGB hex color") from exc


def parse_region(value: str) -> tuple[float, float, float, float]:
    try:
        region = tuple(float(v) for v in value.split(","))
    except ValueError as exc:
        raise argparse.ArgumentTypeError("Use x,y,width,height as fractions from 0 to 1") from exc
    if len(region) != 4 or any(v < 0 or v > 1 for v in region):
        raise argparse.ArgumentTypeError("Watermark region values must be between 0 and 1")
    x, y, width, height = region
    if width <= 0 or height <= 0 or x + width > 1 or y + height > 1:
        raise argparse.ArgumentTypeError("Watermark region must fit inside the frame")
    return region


def run(command: list[str]) -> None:
    subprocess.run(command, check=True)


def probe_video(input_path: Path) -> dict:
    command = [
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,nb_frames:format=duration",
        "-of", "json", str(input_path),
    ]
    result = subprocess.run(command, check=True, capture_output=True, text=True)
    data = json.loads(result.stdout)
    if not data.get("streams"):
        raise RuntimeError("No video stream found")
    stream = data["streams"][0]
    return {
        "width": int(stream["width"]),
        "height": int(stream["height"]),
        "source_fps": stream.get("r_frame_rate"),
        "source_frames": stream.get("nb_frames"),
        "duration": float(data.get("format", {}).get("duration", 0)),
    }


def estimate_border(rgb: np.ndarray, border_width: int) -> tuple[np.ndarray, float]:
    h, w = rgb.shape[:2]
    edge = max(1, min(border_width, h // 4, w // 4))
    samples = np.concatenate(
        (
            rgb[:edge].reshape(-1, 3), rgb[-edge:].reshape(-1, 3),
            rgb[:, :edge].reshape(-1, 3), rgb[:, -edge:].reshape(-1, 3),
        )
    ).astype(np.float32)
    color = np.median(samples, axis=0)
    spread = float(np.percentile(np.linalg.norm(samples - color, axis=1), 90))
    return color, spread


def resize_for_background_removal(
    image: Image.Image,
    max_edge: int = DEFAULT_MAX_PROCESSING_EDGE,
) -> tuple[Image.Image, dict]:
    """Downscale one image for faster keying while preserving its aspect ratio."""
    if max_edge < 32:
        raise ValueError("Background-removal max edge must be at least 32 pixels")
    original_size = image.size
    longest = max(original_size)
    scale = min(1.0, max_edge / longest)
    processing_size = (
        max(1, round(original_size[0] * scale)),
        max(1, round(original_size[1] * scale)),
    )
    resized = (
        image.resize(processing_size, Image.Resampling.LANCZOS)
        if processing_size != original_size
        else image
    )
    return resized, {
        "original_source_size": list(original_size),
        "processing_size": list(processing_size),
        "processing_scale": round(scale, 6),
        "max_processing_edge": max_edge,
        "resized_for_processing": processing_size != original_size,
    }


def flood_from_border(candidate: np.ndarray) -> np.ndarray:
    if cv2 is not None:
        _, labels = cv2.connectedComponents(
            candidate.astype(np.uint8),
            connectivity=4,
        )
        border_labels = np.unique(
            np.concatenate(
                (
                    labels[0],
                    labels[-1],
                    labels[1:-1, 0],
                    labels[1:-1, -1],
                )
            )
        )
        border_labels = border_labels[border_labels != 0]
        return np.isin(labels, border_labels) if border_labels.size else np.zeros_like(candidate)

    h, w = candidate.shape
    seen = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    points = (
        [(0, x) for x in range(w)] + [(h - 1, x) for x in range(w)]
        + [(y, 0) for y in range(1, h - 1)] + [(y, w - 1) for y in range(1, h - 1)]
    )
    for y, x in points:
        if candidate[y, x] and not seen[y, x]:
            seen[y, x] = True
            queue.append((y, x))
    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and candidate[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                queue.append((ny, nx))
    return seen


def border_contact_metrics(subject: np.ndarray) -> dict:
    """Measure whether border contact is large enough to imply clipping."""
    edge_pixels = np.concatenate(
        (subject[0], subject[-1], subject[1:-1, 0], subject[1:-1, -1])
    )
    perimeter_coverage = float(
        np.count_nonzero(edge_pixels) / len(edge_pixels)
    )
    foreground_pixels = int(np.count_nonzero(subject))
    edge_connected_pixels = int(
        np.count_nonzero(flood_from_border(subject))
    )
    connected_area_ratio = (
        float(edge_connected_pixels / foreground_pixels)
        if foreground_pixels
        else 0.0
    )
    meaningful = (
        perimeter_coverage >= BORDER_COVERAGE_THRESHOLD
        and connected_area_ratio >= BORDER_CONNECTED_AREA_THRESHOLD
    )
    severe = (
        perimeter_coverage >= SEVERE_BORDER_COVERAGE_THRESHOLD
        or connected_area_ratio >= SEVERE_BORDER_CONNECTED_AREA_THRESHOLD
    )
    return {
        "border_perimeter_coverage": round(perimeter_coverage, 4),
        "border_connected_area_ratio": round(connected_area_ratio, 4),
        "meaningful_border_contact": meaningful or severe,
        "severe_border_contact": severe,
    }


def evaluate_border_sequence(frame_reports: list[dict]) -> dict:
    """Allow incidental effects at edges while rejecting sustained clipping."""
    frame_count = len(frame_reports)
    effective = [
        bool(report.get("meaningful_border_contact"))
        for report in frame_reports
    ]
    severe = [
        bool(report.get("severe_border_contact"))
        for report in frame_reports
    ]
    effective_count = sum(effective)
    effective_ratio = effective_count / frame_count if frame_count else 0.0

    longest_run = 0
    current_run = 0
    for touches in effective:
        current_run = current_run + 1 if touches else 0
        longest_run = max(longest_run, current_run)
    consecutive_limit = max(
        MIN_CONSECUTIVE_BORDER_FRAMES,
        math.ceil(frame_count * MAX_CONSECUTIVE_BORDER_FRAME_RATIO),
    )
    window_size = min(
        frame_count,
        max(MIN_EDGE_WINDOW_FRAMES, math.ceil(frame_count * EDGE_WINDOW_RATIO)),
    )

    def sustained_at_edge(indices: range) -> tuple[bool, float]:
        edge_effective = [effective[index] for index in indices]
        if not edge_effective:
            return False, 0.0
        ratio = sum(edge_effective) / len(edge_effective)
        has_severe = any(severe[index] for index in indices)
        return ratio >= EDGE_WINDOW_FAILURE_RATIO and has_severe, ratio

    start_failed, start_ratio = sustained_at_edge(range(window_size))
    end_failed, end_ratio = sustained_at_edge(
        range(frame_count - window_size, frame_count)
    )
    ratio_failed = effective_ratio >= MAX_BORDER_FRAME_RATIO
    consecutive_failed = longest_run >= consecutive_limit
    return {
        "raw_border_frame_count": sum(
            bool(report.get("touches_border")) for report in frame_reports
        ),
        "effective_border_frame_count": effective_count,
        "effective_border_frame_ratio": round(effective_ratio, 4),
        "longest_consecutive_border_frames": longest_run,
        "consecutive_failure_threshold": consecutive_limit,
        "edge_window_frames": window_size,
        "start_border_ratio": round(start_ratio, 4),
        "end_border_ratio": round(end_ratio, 4),
        "ratio_failed": ratio_failed,
        "consecutive_failed": consecutive_failed,
        "start_failed": start_failed,
        "end_failed": end_failed,
        "failed": (
            ratio_failed or consecutive_failed or start_failed or end_failed
        ),
    }


def grow_from_seeds(
    candidate: np.ndarray,
    seeds: np.ndarray,
) -> np.ndarray:
    """Grow selected seed pixels through a candidate mask."""
    if cv2 is not None:
        _, labels = cv2.connectedComponents(
            candidate.astype(np.uint8),
            connectivity=4,
        )
        seed_labels = np.unique(labels[seeds])
        seed_labels = seed_labels[seed_labels != 0]
        return np.isin(labels, seed_labels) if seed_labels.size else np.zeros_like(candidate)

    h, w = candidate.shape
    seen = candidate & seeds
    queue: deque[tuple[int, int]] = deque(
        (int(y), int(x)) for y, x in zip(*np.nonzero(seen))
    )
    while queue:
        y, x = queue.popleft()
        for ny, nx in (
            (y - 1, x),
            (y + 1, x),
            (y, x - 1),
            (y, x + 1),
        ):
            if (
                0 <= ny < h
                and 0 <= nx < w
                and candidate[ny, nx]
                and not seen[ny, nx]
            ):
                seen[ny, nx] = True
                queue.append((ny, nx))
    return seen


def keep_components(mask: np.ndarray, mode: str, minimum_area: int) -> np.ndarray:
    if cv2 is not None:
        count, labels, stats, _ = cv2.connectedComponentsWithStats(
            mask.astype(np.uint8),
            connectivity=4,
        )
        if count <= 1:
            return np.zeros_like(mask)
        areas = stats[1:, cv2.CC_STAT_AREA]
        if mode == "largest":
            selected_labels = np.asarray([int(np.argmax(areas)) + 1])
        else:
            selected_labels = np.flatnonzero(areas >= minimum_area) + 1
        return np.isin(labels, selected_labels)

    h, w = mask.shape
    seen = np.zeros_like(mask)
    components: list[list[tuple[int, int]]] = []
    for y, x in zip(*np.nonzero(mask)):
        if seen[y, x]:
            continue
        stack = [(int(y), int(x))]
        seen[y, x] = True
        component: list[tuple[int, int]] = []
        while stack:
            cy, cx = stack.pop()
            component.append((cy, cx))
            for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        components.append(component)
    if not components:
        return np.zeros_like(mask)
    selected = [max(components, key=len)] if mode == "largest" else [
        component for component in components if len(component) >= minimum_area
    ]
    output = np.zeros_like(mask)
    for component in selected:
        yy, xx = zip(*component)
        output[np.asarray(yy), np.asarray(xx)] = True
    return output


def repair_watermark(
    image: Image.Image,
    region: tuple[float, float, float, float] | None,
    luma_min: int,
) -> Image.Image:
    if region is None:
        return image.convert("RGB")
    base = image.convert("RGB")
    rgb = np.asarray(base)
    h, w = rgb.shape[:2]
    background_color, _ = estimate_border(rgb.astype(np.float32), 12)
    x, y, width, height = region
    region_mask = np.zeros((h, w), dtype=bool)
    region_mask[round(y * h):round((y + height) * h), round(x * w):round((x + width) * w)] = True
    if luma_min > 0:
        region_mask &= (rgb.mean(axis=2) >= luma_min)
        region_mask &= ((rgb.max(axis=2) - rgb.min(axis=2)) <= 80)
    mask = Image.fromarray((region_mask * 255).astype(np.uint8), "L").filter(ImageFilter.MaxFilter(7))
    repaired = np.asarray(base).copy()
    repaired[np.asarray(mask) > 0] = np.clip(background_color, 0, 255).astype(np.uint8)
    return Image.fromarray(repaired, "RGB")


def chroma_key_alpha(
    rgb: np.ndarray,
    background_color: np.ndarray,
) -> tuple[np.ndarray | None, dict]:
    """Return a soft key from YCbCr chrominance, isolated from luminance."""
    channel = int(np.argmax(background_color))
    other_channels = [index for index in range(3) if index != channel]
    ordered_channels = np.sort(background_color)
    color_range = float(ordered_channels[2] - ordered_channels[0])
    secondary_dominance = float(ordered_channels[1] - ordered_channels[0])
    multi_channel_key = (
        color_range >= 60
        and secondary_dominance >= max(40.0, color_range * 0.25)
    )
    screen_dominance = float(
        background_color[channel] - max(background_color[other_channels])
    )
    red, green, blue = np.moveaxis(rgb, -1, 0)
    cb = 128.0 - 0.168736 * red - 0.331264 * green + 0.5 * blue
    cr = 128.0 + 0.5 * red - 0.418688 * green - 0.081312 * blue
    bg_red, bg_green, bg_blue = background_color
    bg_cb = (
        128.0 - 0.168736 * bg_red - 0.331264 * bg_green
        + 0.5 * bg_blue
    )
    bg_cr = (
        128.0 + 0.5 * bg_red - 0.418688 * bg_green
        - 0.081312 * bg_blue
    )
    chroma_strength = float(math.hypot(bg_cb - 128.0, bg_cr - 128.0))
    if chroma_strength < 30:
        return None, {
            "chroma_mode": None,
            "chroma_channel": None,
            "chroma_low": None,
            "chroma_high": None,
            "chroma_space": None,
            "chroma_background_spread": None,
            "chroma_minimum_strength": None,
        }

    bg_chroma = np.asarray([bg_cb - 128.0, bg_cr - 128.0])
    bg_direction = bg_chroma / chroma_strength
    pixel_cb = cb - 128.0
    pixel_cr = cr - 128.0
    pixel_chroma_strength = np.hypot(pixel_cb, pixel_cr)
    projection = pixel_cb * bg_direction[0] + pixel_cr * bg_direction[1]
    perpendicular = np.abs(
        pixel_cb * bg_direction[1] - pixel_cr * bg_direction[0]
    )
    # Chroma magnitude contracts when the screen becomes darker or less
    # saturated. Comparing direction instead of raw Cb/Cr distance keeps such
    # shadows in the key while still separating a differently hued subject.
    distance = np.hypot(perpendicular, np.maximum(0.0, -projection))
    minimum_chroma_strength = chroma_strength * 0.18
    distance = np.hypot(
        distance,
        np.maximum(0.0, minimum_chroma_strength - pixel_chroma_strength)
        * 2.0,
    )
    edge = max(1, min(12, rgb.shape[0] // 4, rgb.shape[1] // 4))
    border_distances = np.concatenate(
        (
            distance[:edge].reshape(-1),
            distance[-edge:].reshape(-1),
            distance[:, :edge].reshape(-1),
            distance[:, -edge:].reshape(-1),
        )
    )
    background_spread = float(np.percentile(border_distances, 95))
    low = max(4.0, min(18.0, background_spread * 1.5 + 2.0))
    high = max(low + 12.0, min(48.0, low + chroma_strength * 0.24))
    alpha = np.clip((distance - low) / (high - low), 0.0, 1.0)
    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
    return alpha, {
        "chroma_mode": (
            "multi_channel" if multi_channel_key else "single_channel"
        ),
        "chroma_channel": (
            None
            if multi_channel_key or screen_dominance < 60
            else ("red", "green", "blue")[channel]
        ),
        "chroma_low": round(low, 2),
        "chroma_high": round(high, 2),
        "chroma_space": "YCbCr",
        "chroma_background_spread": round(background_spread, 2),
        "chroma_minimum_strength": round(minimum_chroma_strength, 2),
    }


def propagate_foreground_colors(
    rgb: np.ndarray,
    alpha: np.ndarray,
) -> np.ndarray | None:
    """Extend the nearest opaque foreground RGB into soft edge pixels."""
    if cv2 is None:
        return None
    opaque = alpha >= 0.995
    if not opaque.any():
        return None
    source = (~opaque).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(
        source,
        cv2.DIST_L2,
        5,
        labelType=cv2.DIST_LABEL_PIXEL,
    )
    palette = np.zeros((int(labels.max()) + 1, 3), dtype=np.float32)
    palette[labels[opaque]] = rgb[opaque]
    return palette[labels]


def decontaminate_edges(
    rgb: np.ndarray,
    alpha: np.ndarray,
    background_color: np.ndarray,
    despill: float,
    chroma_mode: str | None = None,
) -> np.ndarray:
    """Unmix screen color from soft edges and suppress residual color spill."""
    output = rgb.copy()
    edge = (alpha > 0.02) & (alpha < 0.995)
    if chroma_mode is not None:
        propagated = propagate_foreground_colors(rgb, alpha)
        if propagated is not None:
            output[edge] = propagated[edge]
        # Keeping the sampled RGB is a conservative fallback when OpenCV or
        # opaque foreground seeds are unavailable. It may retain a faint
        # screen-colored fringe, but cannot create the complementary-color
        # artifact caused by unstable inverse compositing.
        return output
    safe_alpha = np.maximum(alpha[edge, None], 0.08)
    output[edge] = np.clip(
        (output[edge] - (1.0 - safe_alpha) * background_color[None, :])
        / safe_alpha,
        0,
        255,
    )
    if despill <= 0:
        return output

    channel = int(np.argmax(background_color))
    other_channels = [index for index in range(3) if index != channel]
    spill = np.maximum(
        0.0,
        output[:, :, channel]
        - np.maximum(
            output[:, :, other_channels[0]],
            output[:, :, other_channels[1]],
        ),
    )
    output[:, :, channel] -= spill * (alpha < 0.995) * min(despill, 1.0)
    return np.clip(output, 0, 255)


def remove_background(
    image: Image.Image,
    tolerance: float | None,
    forced_color: np.ndarray | None,
    border_width: int,
    component_mode: str,
    minimum_area: int,
    feather: float,
    close_radius: int,
    watermark: tuple[float, float, float, float] | None,
    watermark_luma_min: int,
    global_chroma_key: bool = False,
    despill: float = 0.0,
    edge_contract_radius: int = 0,
) -> tuple[Image.Image, dict]:
    base = repair_watermark(image, watermark, watermark_luma_min)
    rgb = np.asarray(base, dtype=np.float32)
    estimated_color, spread = estimate_border(rgb, border_width)
    automatic_tolerance = max(18.0, min(88.0, spread * 2.4 + 10))
    effective_tolerance = (
        tolerance if tolerance is not None else automatic_tolerance
    )
    requested_color_distance = (
        float(np.linalg.norm(estimated_color - forced_color))
        if forced_color is not None
        else None
    )
    # Treat the requested screen color as a hint rather than an exact sampled
    # pixel value. Generated JPEGs commonly shift a requested key color far
    # enough that it falls outside the automatically selected tolerance. In
    # that case keying against the requested value leaves large background
    # islands, especially on high-resolution images.
    background_fallback_threshold = max(
        18.0,
        min(48.0, effective_tolerance * 0.75),
    )
    use_estimated_color = (
        forced_color is not None
        and requested_color_distance
        > background_fallback_threshold
    )
    color = (
        estimated_color
        if forced_color is None or use_estimated_color
        else forced_color
    )
    distance = np.linalg.norm(rgb - color, axis=2)
    background = flood_from_border(distance <= effective_tolerance)
    # Remove sizeable enclosed pockets only when they are an extremely close
    # match to the sampled screen color. This clears real green-screen gaps
    # between overlapping subject parts without treating merely green subject
    # details as background.
    interior_tolerance = max(
        8.0,
        min(18.0, effective_tolerance * 0.45),
    )
    # The configured/adaptive RGB tolerance defines a positive screen-colour
    # match, regardless of whether it touches the border or forms a large
    # connected component. Keep this mask global: tiny JPEG-colour islands
    # inside glyphs, between limbs, or along narrow concave gaps must not
    # survive merely because component filtering considers them too small.
    global_color_match = distance <= effective_tolerance
    enclosed_seeds = keep_components(
        (distance <= interior_tolerance) & ~background,
        "all",
        minimum_area,
    )
    enclosed_background = grow_from_seeds(
        (distance <= effective_tolerance) & ~background,
        enclosed_seeds,
    )
    background |= enclosed_background
    chroma_alpha = None
    chroma_report = {
        "chroma_mode": None,
        "chroma_channel": None,
        "chroma_low": None,
        "chroma_high": None,
        "chroma_space": None,
        "chroma_background_spread": None,
        "chroma_minimum_strength": None,
    }
    chroma_fallback_reason = None
    chroma_foreground_retained = None
    connected_chroma_background_pixels = 0
    enclosed_chroma_background_pixels = 0
    if global_chroma_key:
        chroma_alpha, chroma_report = chroma_key_alpha(rgb, color)
        if chroma_alpha is not None:
            # Follow screen-colored pixels from the confirmed outer background
            # through 4-connected concave gaps. A fixed-width refinement band
            # leaves deep neck/armpit wedges behind, while connectivity keeps
            # isolated same-colored foreground details protected.
            background_chromaticity = color / max(float(color.sum()), 1.0)
            pixel_chromaticity = rgb / np.maximum(
                rgb.sum(axis=2, keepdims=True),
                1.0,
            )
            normalized_rgb_chroma_distance = np.linalg.norm(
                pixel_chromaticity - background_chromaticity,
                axis=2,
            )
            connected_chroma_background = grow_from_seeds(
                (chroma_alpha <= 0.65)
                & (normalized_rgb_chroma_distance <= 0.16),
                background,
            )
            connected_chroma_background_pixels = int(
                np.count_nonzero(connected_chroma_background & ~background)
            )
            connected_background = background | connected_chroma_background

            # Keep a narrow local band for antialiased edge pixels that are
            # not strong enough to join the hard connected background mask.
            minimum_refinement_radius = (
                3 if chroma_report["chroma_mode"] == "multi_channel" else 1
            )
            refinement_radius = max(
                minimum_refinement_radius,
                int(math.ceil(feather * 2)),
            )
            chroma_region = np.asarray(
                Image.fromarray(
                    (connected_background * 255).astype(np.uint8),
                    "L",
                ).filter(ImageFilter.MaxFilter(refinement_radius * 2 + 1))
            ) > 0
            candidate_background = connected_background.copy()
            candidate_background |= chroma_region & (chroma_alpha <= 0.5)
            immediate_background_region = np.asarray(
                Image.fromarray(
                    (background * 255).astype(np.uint8),
                    "L",
                ).filter(ImageFilter.MaxFilter(3))
            ) > 0
            chroma_seed_tolerance = max(
                18.0,
                min(28.0, effective_tolerance * 0.75),
            )
            enclosed_chroma_seeds = keep_components(
                (distance <= chroma_seed_tolerance)
                & ~immediate_background_region,
                "all",
                max(4, minimum_area // 16),
            )
            enclosed_chroma_background = grow_from_seeds(
                (chroma_alpha <= 0.65)
                & (normalized_rgb_chroma_distance <= 0.16)
                & ~background,
                enclosed_chroma_seeds,
            )
            enclosed_chroma_background_pixels = int(
                np.count_nonzero(enclosed_chroma_background)
            )
            candidate_background |= enclosed_chroma_background
            base_subject = keep_components(
                ~background, component_mode, minimum_area
            )
            candidate_subject = keep_components(
                ~candidate_background, component_mode, minimum_area
            )
            base_pixels = int(np.count_nonzero(base_subject))
            candidate_pixels = int(np.count_nonzero(candidate_subject))
            chroma_foreground_retained = (
                candidate_pixels / base_pixels if base_pixels else 0.0
            )
            if base_pixels and chroma_foreground_retained < 0.55:
                chroma_alpha = None
                chroma_fallback_reason = "foreground_collapse"
                connected_chroma_background_pixels = 0
                enclosed_chroma_background_pixels = 0
            else:
                background = candidate_background
    subject = keep_components(~background, component_mode, minimum_area)
    hard = Image.fromarray((subject * 255).astype(np.uint8), "L")
    if close_radius > 0:
        kernel = close_radius * 2 + 1
        hard = hard.filter(ImageFilter.MaxFilter(kernel)).filter(ImageFilter.MinFilter(kernel))
    if edge_contract_radius > 0:
        hard = hard.filter(
            ImageFilter.MinFilter(edge_contract_radius * 2 + 1)
        )
    alpha_image = hard.filter(ImageFilter.GaussianBlur(feather)) if feather > 0 else hard
    alpha = np.asarray(alpha_image, dtype=np.float32) / 255.0
    if global_chroma_key:
        # Morphological closing and feathering can paint tiny holes back into
        # the alpha matte. Re-apply the certain global colour match last so an
        # actual background-colour pixel is always fully transparent.
        alpha[global_color_match] = 0.0
    if chroma_alpha is not None:
        localized_chroma_alpha = np.where(chroma_region, chroma_alpha, 1.0)
        alpha = np.minimum(alpha, localized_chroma_alpha)
    alpha_image = Image.fromarray(
        np.clip(alpha * 255, 0, 255).astype(np.uint8),
        "L",
    )
    clean_rgb = decontaminate_edges(
        rgb,
        alpha,
        color,
        despill,
        chroma_report["chroma_mode"],
    )
    rgba = Image.fromarray(clean_rgb.astype(np.uint8), "RGB").convert("RGBA")
    rgba.putalpha(alpha_image)
    foreground_ratio = float(np.count_nonzero(subject) / subject.size)
    touches_border = bool(subject[0].any() or subject[-1].any() or subject[:, 0].any() or subject[:, -1].any())
    border_metrics = border_contact_metrics(subject)
    return rgba, {
        "background_rgb": [round(float(v), 1) for v in color],
        "estimated_background_rgb": [
            round(float(v), 1) for v in estimated_color
        ],
        "requested_background_rgb": (
            [round(float(v), 1) for v in forced_color]
            if forced_color is not None
            else None
        ),
        "requested_background_distance": (
            round(requested_color_distance, 2)
            if requested_color_distance is not None
            else None
        ),
        "background_fallback_threshold": round(
            float(background_fallback_threshold), 2
        ),
        "adaptive_background_fallback": use_estimated_color,
        "border_spread": round(spread, 2),
        "tolerance": round(float(effective_tolerance), 2),
        "interior_tolerance": round(float(interior_tolerance), 2),
        "global_color_match_pixels": int(
            np.count_nonzero(global_color_match)
        ),
        "enclosed_background_pixels": int(
            np.count_nonzero(enclosed_background)
        ),
        "foreground_ratio": round(foreground_ratio, 4),
        "touches_border": touches_border,
        **border_metrics,
        "global_chroma_key": chroma_alpha is not None,
        "edge_color_mode": (
            "foreground_propagation"
            if (
                chroma_report["chroma_mode"] is not None
                and cv2 is not None
            )
            else (
                "original_rgb_fallback"
                if chroma_report["chroma_mode"] is not None
                else "inverse_composite"
            )
        ),
        "chroma_fallback_reason": chroma_fallback_reason,
        "chroma_foreground_retained": (
            round(chroma_foreground_retained, 4)
            if chroma_foreground_retained is not None
            else None
        ),
        "enclosed_chroma_background_pixels": (
            enclosed_chroma_background_pixels
        ),
        "connected_chroma_background_pixels": (
            connected_chroma_background_pixels
        ),
        "despill": round(float(despill), 2),
        "edge_contract_radius": edge_contract_radius,
        **chroma_report,
    }


def alpha_bbox(
    image: Image.Image,
    threshold: int = DEFAULT_ALPHA_THRESHOLD,
) -> tuple[int, int, int, int] | None:
    """Return the bbox of pixels whose alpha is high enough to be content."""
    if not 1 <= threshold <= 255:
        raise ValueError("Alpha threshold must be between 1 and 255")
    alpha = np.asarray(image.convert("RGBA").getchannel("A"))
    yy, xx = np.nonzero(alpha >= threshold)
    if len(xx) == 0:
        return None
    return (
        int(xx.min()),
        int(yy.min()),
        int(xx.max()) + 1,
        int(yy.max()) + 1,
    )


def expand_bbox(
    box: tuple[int, int, int, int],
    size: tuple[int, int],
    padding: int,
) -> tuple[int, int, int, int]:
    if padding < 0:
        raise ValueError("Padding cannot be negative")
    left, top, right, bottom = box
    width, height = size
    return (
        max(0, left - padding),
        max(0, top - padding),
        min(width, right + padding),
        min(height, bottom + padding),
    )


def trim_transparent(
    image: Image.Image,
    *,
    threshold: int = DEFAULT_ALPHA_THRESHOLD,
    padding: int = 6,
) -> tuple[Image.Image, dict]:
    """Crop one RGBA image to meaningful alpha while retaining safe padding."""
    rgba = image.convert("RGBA")
    content_box = alpha_bbox(rgba, threshold)
    if content_box is None:
        raise RuntimeError(
            "Background removal produced an empty transparent image"
        )
    crop_box = expand_bbox(content_box, rgba.size, padding)
    cropped = rgba.crop(crop_box)
    left, top, _, _ = crop_box
    local_content_box = (
        content_box[0] - left,
        content_box[1] - top,
        content_box[2] - left,
        content_box[3] - top,
    )
    return cropped, {
        "source_size": list(rgba.size),
        "content_bbox_source": list(content_box),
        "crop_bbox_source": list(crop_box),
        "content_bbox": list(local_content_box),
        "output_size": list(cropped.size),
        "alpha_threshold": threshold,
        "padding": padding,
        "trimmed": crop_box != (0, 0, *rgba.size),
    }


def union_bbox(
    frames: list[Image.Image],
    alpha_threshold: int = DEFAULT_ALPHA_THRESHOLD,
) -> tuple[int, int, int, int] | None:
    boxes = [alpha_bbox(frame, alpha_threshold) for frame in frames]
    boxes = [box for box in boxes if box is not None]
    if not boxes:
        return None
    return (
        min(box[0] for box in boxes),
        min(box[1] for box in boxes),
        max(box[2] for box in boxes),
        max(box[3] for box in boxes),
    )


def auto_cell_size(
    crop_box: tuple[int, int, int, int],
    padding: int,
    max_size: int = DEFAULT_AUTO_CELL_MAX_SIZE,
) -> tuple[int, int]:
    """Fit a shared crop into a tight, non-square cell without upscaling."""
    crop_width = crop_box[2] - crop_box[0]
    crop_height = crop_box[3] - crop_box[1]
    available = max(1, max_size - 2 * padding)
    scale = min(1.0, available / max(crop_width, crop_height))
    return (
        max(32, round(crop_width * scale) + 2 * padding),
        max(32, round(crop_height * scale) + 2 * padding),
    )


def normalize_frame(
    frame: Image.Image,
    cell_size: tuple[int, int],
    padding: int,
    anchor: str,
    crop_box: tuple[int, int, int, int] | None = None,
    alpha_threshold: int = DEFAULT_ALPHA_THRESHOLD,
) -> Image.Image:
    box = crop_box if crop_box is not None else alpha_bbox(
        frame, alpha_threshold
    )
    cell_width, cell_height = cell_size
    cell = Image.new("RGBA", cell_size)
    if box is None:
        return cell
    crop = frame.crop(box)
    max_width = max(1, cell_width - 2 * padding)
    max_height = max(1, cell_height - 2 * padding)
    scale = min(max_width / crop.width, max_height / crop.height)
    size = (max(1, round(crop.width * scale)), max(1, round(crop.height * scale)))
    crop = crop.resize(size, Image.Resampling.LANCZOS)
    x = (cell_width - size[0]) // 2
    y = (cell_height - size[1]) // 2 if anchor == "center" else cell_height - padding - size[1]
    cell.alpha_composite(crop, (x, y))
    return cell


def checkerboard(size: tuple[int, int], block: int = 24) -> Image.Image:
    width, height = size
    yy, xx = np.indices((height, width))
    pattern = (xx // block + yy // block) % 2
    colors = np.asarray([[216, 216, 216], [240, 240, 240]], dtype=np.uint8)
    return Image.fromarray(colors[pattern], "RGB")


def clean_generated_frames(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for path in directory.glob("frame_*.png"):
        path.unlink()


def webp_frame_durations(frame_count: int, fps: float) -> list[int]:
    """Build WebP frame delays whose average closely matches the FPS."""
    target_duration = 1000.0 / fps
    durations = []
    previous_total = 0
    for index in range(frame_count):
        total = round(((index + 1) * target_duration) / 10) * 10
        durations.append(max(10, total - previous_total))
        previous_total = total
    return durations


def extract_frames(
    args: argparse.Namespace,
    raw_dir: Path,
    metadata: dict,
) -> tuple[int, list[int]]:
    available_end = metadata["duration"] if args.end is None else min(args.end, metadata["duration"])
    if available_end <= args.start:
        raise ValueError("The selected end time must be after the start time")
    duration = available_end - args.start
    fps = args.fps if args.frames is None else args.frames / duration
    if fps < MIN_OUTPUT_FPS:
        raise ValueError(
            f"Output frame rate must be at least {MIN_OUTPUT_FPS:g} fps; "
            f"the selected range and frame count produce {fps:.2f} fps"
        )
    clean_generated_frames(raw_dir)
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", str(args.start)]
    command += ["-t", str(duration), "-i", str(args.input), "-vf", f"fps={fps:.10f}"]
    if args.frames is not None:
        command += ["-frames:v", str(args.frames)]
    command += [str(raw_dir / "frame_%04d.png")]
    run(command)
    count = len(list(raw_dir.glob("frame_*.png")))
    if count == 0:
        raise RuntimeError("Frame extraction produced no images")
    return count, webp_frame_durations(count, fps)


def build_outputs(args: argparse.Namespace) -> dict:
    if shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None:
        raise RuntimeError("ffmpeg and ffprobe are required")
    output = args.output_dir.resolve()
    webp_only = getattr(args, "webp_only", False)
    work_dir = output / ".webp-work" if webp_only else output
    raw_dir = work_dir / "raw_frames"
    alpha_dir = work_dir / "transparent_frames"
    output.mkdir(parents=True, exist_ok=True)
    clean_generated_frames(alpha_dir)
    metadata = probe_video(args.input)
    frame_count, frame_durations = extract_frames(args, raw_dir, metadata)
    cutouts: list[Image.Image] = []
    frame_reports = []
    for path in sorted(raw_dir.glob("frame_*.png")):
        frame, resize_report = resize_for_background_removal(
            Image.open(path),
            args.max_processing_edge,
        )
        edge_contract_radius = (
            max(1, round(max(frame.size) / 2048))
            if args.edge_contract < 0
            else args.edge_contract
        )
        cutout, report = remove_background(
            frame, args.tolerance, args.background_color, args.border_width,
            args.components, args.minimum_component_area, args.feather, args.close_radius,
            args.watermark, args.watermark_luma_min,
            args.global_chroma_key, args.despill, edge_contract_radius,
        )
        cutouts.append(cutout)
        frame_reports.append({"frame": path.name, **resize_report, **report})

    frame_paths = sorted(raw_dir.glob("frame_*.png"))
    frame_boxes = [
        alpha_bbox(frame, args.alpha_threshold) for frame in cutouts
    ]
    empty_frames = [
        path.name
        for path, box in zip(frame_paths, frame_boxes)
        if box is None
    ]
    if empty_frames:
        raise RuntimeError(
            "动画抠图失败：以下帧没有检测到可见主体，请调整背景、主体构图或抠图参数："
            + ", ".join(empty_frames)
        )
    effective_border_frames = [
        report["frame"]
        for report in frame_reports
        if report["meaningful_border_contact"]
    ]
    border_validation = evaluate_border_sequence(frame_reports)
    small_frames = [
        report["frame"]
        for report in frame_reports
        if report["foreground_ratio"] < 0.005
    ]
    large_frames = [
        report["frame"]
        for report in frame_reports
        if report["foreground_ratio"] > 0.9
    ]
    invalid_frames = set(small_frames + large_frames)
    if border_validation["failed"]:
        invalid_frames.update(effective_border_frames)
    if args.strict_validation and invalid_frames:
        reasons = []
        if border_validation["failed"]:
            sample = ", ".join(effective_border_frames[:8])
            suffix = "..." if len(effective_border_frames) > 8 else ""
            reasons.append(
                "主体、武器或特效持续明显触碰画面边缘，存在裁切风险："
                f"{len(effective_border_frames)} 帧（{sample}{suffix}），"
                f"占比 {border_validation['effective_border_frame_ratio']:.1%}，"
                "最长连续 "
                f"{border_validation['longest_consecutive_border_frames']} 帧。"
                "建议缩小主体和特效、增加四周安全边距；"
                "横向攻击优先改用 16:9。"
            )
        if small_frames:
            reasons.append(
                f"前景占比过小，可能没有正确识别主体：{len(small_frames)} 帧。"
            )
        if large_frames:
            reasons.append(
                f"前景占比过大，可能未正确去除背景：{len(large_frames)} 帧。"
            )
        raise RuntimeError(
            f"动画抠图严格校验失败，共 {len(invalid_frames)} 帧不合格。"
            + " ".join(reasons)
        )
    shared_box = (
        union_bbox(cutouts, args.alpha_threshold)
        if args.sizing == "stable"
        else None
    )
    if args.sizing == "stable" and shared_box is None:
        raise RuntimeError("Background removal produced no animation content")
    cell_size = args.cell_size
    if cell_size is None:
        sizing_box = shared_box
        if sizing_box is None:
            sizing_box = (
                0,
                0,
                max(
                    box[2] - box[0]
                    for box in frame_boxes
                    if box is not None
                ),
                max(
                    box[3] - box[1]
                    for box in frame_boxes
                    if box is not None
                ),
            )
        cell_size = auto_cell_size(sizing_box, args.padding)
    cells: list[Image.Image] = []
    for index, (path, cutout) in enumerate(zip(frame_paths, cutouts)):
        cell = normalize_frame(
            cutout,
            cell_size,
            args.padding,
            args.anchor,
            crop_box=shared_box,
            alpha_threshold=args.alpha_threshold,
        )
        if not webp_only:
            cell.save(alpha_dir / path.name)
        cells.append(cell)
        frame_reports[index]["source_alpha_bbox"] = list(frame_boxes[index])
        normalized_box = alpha_bbox(cell, args.alpha_threshold)
        frame_reports[index]["normalized_alpha_bbox"] = (
            list(normalized_box) if normalized_box is not None else None
        )

    columns = args.columns or math.ceil(math.sqrt(len(cells)))
    rows = math.ceil(len(cells) / columns)
    cell_width, cell_height = cell_size
    sheet_size = (columns * cell_width, rows * cell_height)
    sheet_path = output / "spritesheet.png"
    if not webp_only:
        sheet = Image.new("RGBA", sheet_size)
        for index, cell in enumerate(cells):
            sheet.alpha_composite(
                cell,
                (
                    (index % columns) * cell_width,
                    (index // columns) * cell_height,
                ),
            )
        sheet.save(sheet_path)
        preview = checkerboard(sheet.size)
        preview.paste(sheet, mask=sheet.getchannel("A"))
        preview.save(output / "spritesheet_check.png")
    cells[0].save(
        output / "animation.webp", save_all=True, append_images=cells[1:],
        duration=frame_durations, loop=0, lossless=True, method=6,
    )
    warnings = []
    if any(report["border_spread"] > 28 for report in frame_reports):
        warnings.append("Background border varies substantially; visually inspect the cutout.")
    if any(report["touches_border"] for report in frame_reports):
        warnings.append(
            "检测到边缘接触："
            f"原始触边 {border_validation['raw_border_frame_count']} 帧，"
            f"有效触边 {border_validation['effective_border_frame_count']} 帧，"
            "最长连续 "
            f"{border_validation['longest_consecutive_border_frames']} 帧；"
            "未达到持续性裁切失败阈值，请在浏览器验收中关注攻击特效边缘。"
        )
    if any(report["foreground_ratio"] < 0.01 or report["foreground_ratio"] > 0.9 for report in frame_reports):
        warnings.append("At least one frame has an unusual foreground area; adjust tolerance.")
    manifest = {
        "ok": True, "input": str(args.input.resolve()), "video": metadata,
        "frame_count": frame_count,
        "frame_duration_ms": round(sum(frame_durations) / len(frame_durations), 2),
        "frame_durations_ms": frame_durations,
        "grid": {"columns": columns, "rows": rows},
        "cell_size": list(cell_size),
        "normalization": {
            "sizing": args.sizing,
            "shared_source_bbox": list(shared_box) if shared_box is not None else None,
            "alpha_threshold": args.alpha_threshold,
            "padding": args.padding,
            "cell_size_mode": "auto" if args.cell_size is None else "fixed",
            "anchor": args.anchor,
        },
        "validation": {"border": border_validation},
        "spritesheet_size": list(sheet_size),
        "outputs": {"animation_webp": str(output / "animation.webp")},
        "warnings": warnings, "frames": frame_reports,
    }
    if webp_only:
        shutil.rmtree(work_dir, ignore_errors=True)
    else:
        manifest["outputs"].update({
            "spritesheet": str(sheet_path),
            "check": str(output / "spritesheet_check.png"),
            "transparent_frames": str(alpha_dir),
        })
        (output / "manifest.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8"
        )
    return manifest


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", type=Path, help="Input video")
    p.add_argument("output_dir", type=Path, help="Output directory")
    timing = p.add_mutually_exclusive_group()
    timing.add_argument(
        "--frames",
        type=int,
        help="Exact number of evenly spaced output frames; must produce at least 15 fps",
    )
    timing.add_argument(
        "--fps",
        type=float,
        default=DEFAULT_OUTPUT_FPS,
        help="Output frame rate; minimum: 15, default: 18",
    )
    p.add_argument("--start", type=float, default=0, help="Start time in seconds")
    p.add_argument("--end", type=float, help="End time in seconds")
    p.add_argument(
        "--cell-size",
        type=parse_size,
        default=None,
        help="Cell size, auto (default) or WIDTHxHEIGHT such as 512x512",
    )
    p.add_argument("--columns", type=int, help="Sprite sheet columns; default: near-square grid")
    p.add_argument("--padding", type=int, default=8, help="Cell padding in pixels")
    p.add_argument(
        "--alpha-threshold",
        type=int,
        default=DEFAULT_ALPHA_THRESHOLD,
        help="Minimum alpha treated as visible content, from 1 to 255",
    )
    p.add_argument(
        "--strict-validation",
        action="store_true",
        help="Fail instead of publishing frames with empty, edge-touching, or implausible masks",
    )
    p.add_argument("--anchor", choices=("bottom", "center"), default="bottom")
    p.add_argument(
        "--sizing", choices=("stable", "per-frame"), default="stable",
        help="Use one shared crop and scale for all frames (default), or tightly fit each frame",
    )
    p.add_argument("--background-color", type=parse_color, help="Override auto color, e.g. '#70a9a6'")
    p.add_argument("--tolerance", type=float, help="RGB distance threshold; default: automatic per frame")
    p.add_argument("--border-width", type=int, default=12, help="Pixels sampled along each frame edge")
    p.add_argument(
        "--max-processing-edge",
        type=int,
        default=DEFAULT_MAX_PROCESSING_EDGE,
        help="Downscale frames to this maximum edge before background removal",
    )
    p.add_argument("--components", choices=("largest", "all"), default="largest")
    p.add_argument("--minimum-component-area", type=int, default=64)
    p.add_argument("--feather", type=float, default=1.15, help="Alpha edge feather radius")
    p.add_argument("--close-radius", type=int, default=2, help="Close small holes in the subject mask")
    p.add_argument(
        "--edge-contract",
        type=int,
        default=-1,
        help="Contract the subject edge before feathering; default: auto by frame size",
    )
    p.add_argument(
        "--global-chroma-key", action="store_true",
        help="Refine border-connected screen-colored pixels with a soft chroma key",
    )
    p.add_argument(
        "--despill", type=float, default=0.0,
        help="Suppress screen-color spill on soft edges, from 0 to 1",
    )
    p.add_argument("--watermark", type=parse_region, help="Optional x,y,w,h fractional region")
    p.add_argument("--watermark-luma-min", type=int, default=180, help="Repair bright neutral pixels; 0 repairs full region")
    p.add_argument(
        "--webp-only",
        action="store_true",
        help="Write only animation.webp; skip spritesheet, frames, and manifest",
    )
    return p


def main() -> int:
    args = parser().parse_args()
    if not args.input.is_file():
        print(f"error: input video not found: {args.input}", file=sys.stderr)
        return 2
    if args.frames is not None and args.frames < 1:
        print("error: --frames must be positive", file=sys.stderr)
        return 2
    if args.fps < MIN_OUTPUT_FPS:
        print(
            f"error: --fps must be at least {MIN_OUTPUT_FPS:g}",
            file=sys.stderr,
        )
        return 2
    if not 1 <= args.alpha_threshold <= 255:
        print(
            "error: --alpha-threshold must be between 1 and 255",
            file=sys.stderr,
        )
        return 2
    if args.padding < 0:
        print("error: --padding cannot be negative", file=sys.stderr)
        return 2
    try:
        manifest = build_outputs(args)
    except (RuntimeError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(json.dumps({
        key: manifest[key]
        for key in (
            "ok", "frame_count", "grid", "cell_size", "outputs", "warnings"
        )
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
