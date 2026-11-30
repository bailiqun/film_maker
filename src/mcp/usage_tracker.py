"""Record token usage for Movie MCP asset generation."""

import contextvars
import json
import threading
import time
from pathlib import Path

_usage_dir_var: contextvars.ContextVar[Path | None] = contextvars.ContextVar(
    "usage_dir", default=None
)
_write_lock = threading.Lock()


def set_usage_dir(path: Path | None) -> contextvars.Token:
    return _usage_dir_var.set(path)


def reset_usage_dir(token: contextvars.Token) -> None:
    _usage_dir_var.reset(token)


def record_usage(entry_type: str, model: str, **fields) -> None:
    """Append a usage record to ``<usage_dir>/usage.jsonl``.

    No-ops when no usage directory is set (e.g. standalone test calls).
    """
    usage_dir = _usage_dir_var.get()
    if usage_dir is None:
        return
    usage_dir.mkdir(parents=True, exist_ok=True)
    entry = {
        "type": entry_type,
        "model": model,
        **fields,
        "timestamp": int(time.time() * 1000),
    }
    with _write_lock:
        with open(usage_dir / "usage.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
