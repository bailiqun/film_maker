"""豆包语音（火山引擎）：音频生成 / TTS / ASR。

三个接口都走新版控制台的单一 API Key 鉴权（请求头 ``X-Api-Key``），
优先使用 ``VOLC_SPEECH_API_KEY``，未配置时使用 ``ARK_API_KEY``。

- 音频生成  POST /api/v3/tts/create                      seed-audio-1.0
- TTS       POST /api/v3/tts/unidirectional  (HTTP chunked) seed-tts-2.0 / seed-icl-2.0
- ASR       POST /api/v3/auc/bigmodel/recognize/flash      volc.bigasr.auc_turbo
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import uuid
import wave
from pathlib import Path

import httpx

from mcp import aigc_label, common
from mcp.usage_tracker import record_usage


logger = logging.getLogger(__name__)

SPEECH_BASE_URL = os.getenv(
    "VOLC_SPEECH_BASE_URL", "https://openspeech.bytedance.com"
).rstrip("/")
SPEECH_TIMEOUT_SECONDS = float(os.getenv("VOLC_SPEECH_TIMEOUT_SECONDS", "300"))

AUDIO_MODEL = "seed-audio-1.0"
TTS_RESOURCE = "seed-tts-2.0"
TTS_CLONE_RESOURCE = "seed-icl-2.0"
ASR_RESOURCE = "volc.bigasr.auc_turbo"
DEFAULT_SPEAKER = "zh_female_vv_uranus_bigtts"

AUDIO_FORMATS = {".mp3": "mp3", ".wav": "wav", ".pcm": "pcm", ".ogg": "ogg_opus", ".opus": "ogg_opus"}
TTS_END_CODE = 20000000
ASR_OK = "20000000"
ASR_SILENT = "20000003"
MAX_REFERENCE_BYTES = 10 * 1024 * 1024
MAX_ASR_BYTES = 100 * 1024 * 1024

AUDIO_DIR = Path("public/assets/audio")


# ------------------------------------------------------------------ helpers


def _api_key() -> str:
    key = os.getenv("VOLC_SPEECH_API_KEY", "").strip() or os.getenv("ARK_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "MCP 服务未配置 VOLC_SPEECH_API_KEY 或 ARK_API_KEY；请在 src/mcp/.env 中填写具有豆包语音权限的 Key"
        )
    return key


def _headers(resource_id: str | None = None, **extra: str) -> dict[str, str]:
    headers = {
        "X-Api-Key": _api_key(),
        "X-Api-Request-Id": str(uuid.uuid4()),
        "Content-Type": "application/json",
    }
    if resource_id:
        headers["X-Api-Resource-Id"] = resource_id
    headers.update(extra)
    return headers


def _require_text(args: dict, key: str, tool: str) -> str:
    value = args.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{tool} 必须指定 {key}")
    return value.strip()


def _audio_output(workspace: Path, args: dict, tool: str, default_name: str) -> tuple[Path, str]:
    value = args.get("output_path")
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{tool} 必须指定 output_path（workspace 相对路径）")
    if Path(value).is_absolute():
        raise ValueError(f"{tool} 的 output_path 必须是 工作区相对路径")
    output = common.safe_path(workspace, value, AUDIO_DIR / default_name)
    audio_format = AUDIO_FORMATS.get(output.suffix.lower())
    if audio_format is None:
        raise ValueError(
            f"{tool} 的 output_path 扩展名必须是 " + " / ".join(sorted(AUDIO_FORMATS))
        )
    return output, audio_format


def _write_atomic(output: Path, data: bytes) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f".{output.name}.tmp")
    try:
        temporary.write_bytes(data)
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def _pcm_to_wav(pcm: bytes, sample_rate: int) -> bytes:
    import io

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(pcm)
    return buffer.getvalue()


def _media_reference(
    workspace: Path, value: str, kind: str, max_bytes: int = MAX_REFERENCE_BYTES
) -> tuple[str, str]:
    """Return ("url", url) or ("data", base64) for a workspace file / URL / data URL."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{kind} 参考不能为空")
    value = value.strip()
    if value.startswith(("http://", "https://")):
        return "url", value
    if value.startswith("data:"):
        _, _, payload = value.partition(",")
        if not payload:
            raise ValueError(f"{kind} data URL 无效")
        return "data", payload
    path = common.safe_path(workspace, value, Path(value))
    if not path.is_file():
        raise ValueError(f"{kind} 参考文件不存在: {value}")
    size = path.stat().st_size
    if not 0 < size <= max_bytes:
        raise ValueError(
            f"{kind} 文件必须大于 0 且不超过 {max_bytes // (1024 * 1024)} MB: {value}"
        )
    return "data", base64.b64encode(path.read_bytes()).decode("ascii")


def _error_text(response: httpx.Response) -> str:
    logid = response.headers.get("X-Tt-Logid", "")
    try:
        body = response.text[:2000]
    except Exception:  # pragma: no cover - streamed body not read
        body = ""
    return f"HTTP {response.status_code} logid={logid} {body}".strip()


def _rate(args: dict, key: str, low: int, high: int) -> dict:
    if key not in args or args[key] is None:
        return {}
    value = args[key]
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f"{key} 必须是 {low}–{high} 之间的整数")
    return {key: value}


# ---------------------------------------------------------------- gen_audio


async def generate_audio(client: httpx.AsyncClient, workspace: Path, args: dict) -> dict:
    """seed-audio-1.0：按描述生成对白 + 音效 + 配乐的完整音频（≤120 秒）。"""
    prompt = _require_text(args, "prompt", "gen_audio")
    if len(prompt) > 3000:
        raise ValueError("gen_audio.prompt 不能超过 3000 字符")
    output, audio_format = _audio_output(workspace, args, "gen_audio", "audio.mp3")

    references: list[dict] = []
    reference_audios = args.get("reference_audios") or []
    speaker = args.get("speaker")
    image = args.get("reference_image")
    if image and (reference_audios or speaker):
        raise ValueError("gen_audio 的 reference_image 不能与 reference_audios / speaker 同时使用")
    if speaker:
        references.append({"speaker": speaker})
    if len(reference_audios) + len(references) > 3:
        raise ValueError("gen_audio 最多 3 个音色/音频参考（speaker 计 1 个）")
    for value in reference_audios:
        mode, payload = _media_reference(workspace, value, "音频")
        references.append({f"audio_{mode}": payload})
    if image:
        mode, payload = _media_reference(workspace, image, "图片")
        references.append({f"image_{mode}": payload})

    audio_config = {
        "format": audio_format,
        **({"sample_rate": args["sample_rate"]} if args.get("sample_rate") else {}),
        **_rate(args, "speech_rate", -50, 100),
        **_rate(args, "loudness_rate", -50, 100),
        **_rate(args, "pitch_rate", -12, 12),
        **({"enable_subtitle": True} if args.get("enable_subtitle") else {}),
    }
    body = {
        "model": AUDIO_MODEL,
        "text_prompt": prompt,
        **({"references": references} if references else {}),
        "audio_config": audio_config,
    }
    logger.info(
        "speech_request op=gen_audio refs=%s format=%s prompt=%s",
        len(references), audio_format, prompt[:120],
    )
    response = await client.post(
        f"{SPEECH_BASE_URL}/api/v3/tts/create",
        headers=_headers(),
        json=body,
        timeout=SPEECH_TIMEOUT_SECONDS,
    )
    if response.status_code != 200:
        raise RuntimeError(f"音频生成失败: {_error_text(response)}")
    result = response.json()
    if result.get("code") not in (None, 0, TTS_END_CODE):
        raise RuntimeError(
            f"音频生成失败 code={result.get('code')}: {result.get('message')}"
            f" logid={response.headers.get('X-Tt-Logid', '')}"
        )
    if result.get("audio"):
        data = base64.b64decode(result["audio"])
    elif result.get("url"):
        download = await client.get(result["url"], timeout=SPEECH_TIMEOUT_SECONDS)
        download.raise_for_status()
        data = download.content
    else:
        raise RuntimeError("音频生成成功但响应中没有 audio 或 url")

    await asyncio.to_thread(_write_atomic, output, data)
    await asyncio.to_thread(aigc_label.inject_file, output)
    record_usage(
        "audio", AUDIO_MODEL, count=1,
        duration_seconds=result.get("original_duration") or result.get("duration") or 0,
    )
    return {
        "status": "succeeded",
        "model": AUDIO_MODEL,
        **({"download_url": result["url"]} if result.get("url") else {}),
        "path": str(output.relative_to(workspace)),
        "format": audio_format,
        "duration": result.get("duration"),
        **({"subtitle": result["subtitle"]} if result.get("subtitle") else {}),
    }


# ------------------------------------------------------------------ gen_tts


def _iter_json_objects(buffer: str) -> tuple[list[dict], str]:
    """Split a chunked stream of concatenated JSON objects; return the unparsed tail."""
    decoder = json.JSONDecoder()
    objects: list[dict] = []
    index = 0
    while True:
        while index < len(buffer) and buffer[index] in " \r\n\t":
            index += 1
        if index >= len(buffer):
            return objects, ""
        try:
            value, end = decoder.raw_decode(buffer, index)
        except json.JSONDecodeError:
            return objects, buffer[index:]
        if isinstance(value, dict):
            objects.append(value)
        index = end


async def text_to_speech(client: httpx.AsyncClient, workspace: Path, args: dict) -> dict:
    """seed-tts-2.0 单向流式合成；复刻音色（S_ 开头）自动切换 seed-icl-2.0。"""
    text = _require_text(args, "text", "gen_tts")
    output, audio_format = _audio_output(workspace, args, "gen_tts", "speech.mp3")
    speaker = args.get("speaker") or DEFAULT_SPEAKER
    resource_id = TTS_CLONE_RESOURCE if speaker.startswith("S_") else TTS_RESOURCE
    sample_rate = int(args.get("sample_rate") or (48000 if audio_format == "ogg_opus" else 24000))
    # wav 不适合流式拼接：请求 pcm，本地封装 wav 头。
    request_format = "pcm" if audio_format == "wav" else audio_format

    additions: dict = {}
    if args.get("language"):
        additions["explicit_language"] = args["language"]
    if args.get("silence_duration") is not None:
        additions["silence_duration"] = int(args["silence_duration"])
    context = args.get("emotion_instruction")
    req_params = {
        "text": text,
        "speaker": speaker,
        "audio_params": {
            "format": request_format,
            "sample_rate": sample_rate,
            **_rate(args, "speech_rate", -50, 100),
            **_rate(args, "loudness_rate", -50, 100),
            **({"enable_subtitle": True} if args.get("enable_subtitle") else {}),
        },
        **({"context_texts": [context]} if context else {}),
        **({"additions": json.dumps(additions, ensure_ascii=False)} if additions else {}),
    }
    logger.info(
        "speech_request op=gen_tts resource=%s speaker=%s chars=%s",
        resource_id, speaker, len(text),
    )
    chunks: list[bytes] = []
    words: list = []
    usage: dict = {}
    async with client.stream(
        "POST",
        f"{SPEECH_BASE_URL}/api/v3/tts/unidirectional",
        headers=_headers(resource_id, **{"X-Control-Require-Usage-Tokens-Return": "*"}),
        json={"req_params": req_params},
        timeout=SPEECH_TIMEOUT_SECONDS,
    ) as response:
        if response.status_code != 200:
            await response.aread()
            raise RuntimeError(f"TTS 失败: {_error_text(response)}")
        buffer = ""
        async for piece in response.aiter_text():
            objects, buffer = _iter_json_objects(buffer + piece)
            for message in objects:
                code = message.get("code", 0)
                if code not in (0, TTS_END_CODE):
                    raise RuntimeError(
                        f"TTS 失败 code={code}: {message.get('message')}"
                        f" logid={response.headers.get('X-Tt-Logid', '')}"
                    )
                if message.get("data"):
                    chunks.append(base64.b64decode(message["data"]))
                sentence = message.get("sentence") or {}
                if sentence.get("words"):
                    words.extend(sentence["words"])
                if message.get("usage"):
                    usage = message["usage"]
        if buffer.strip():
            logger.warning("tts_stream_unparsed_tail chars=%s", len(buffer))
    if not chunks:
        raise RuntimeError("TTS 成功返回但没有音频数据")

    data = b"".join(chunks)
    duration = None
    if request_format == "pcm":
        duration = round(len(data) / (sample_rate * 2), 3)
        if audio_format == "wav":
            data = _pcm_to_wav(data, sample_rate)
    await asyncio.to_thread(_write_atomic, output, data)
    await asyncio.to_thread(aigc_label.inject_file, output)
    record_usage("tts", resource_id, count=1, text_words=usage.get("text_words", len(text)))
    return {
        "status": "succeeded",
        "model": resource_id,
        "speaker": speaker,
        "path": str(output.relative_to(workspace)),
        "format": audio_format,
        "sample_rate": sample_rate,
        **({"duration": duration} if duration is not None else {}),
        **({"words": words} if words else {}),
    }


# ---------------------------------------------------------------------- asr


def _srt_time(ms: int) -> str:
    hours, rest = divmod(int(ms), 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    seconds, millis = divmod(rest, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02},{millis:03}"


def _to_srt(utterances: list[dict]) -> str:
    blocks = []
    for index, item in enumerate(utterances, 1):
        blocks.append(
            f"{index}\n{_srt_time(item.get('start_time', 0))} --> "
            f"{_srt_time(item.get('end_time', 0))}\n{item.get('text', '').strip()}\n"
        )
    return "\n".join(blocks)


async def recognize_speech(client: httpx.AsyncClient, workspace: Path, args: dict) -> dict:
    """大模型录音文件极速版识别：一次请求返回全文与分句时间戳。"""
    audio = _require_text(args, "audio", "asr")
    mode, payload = _media_reference(workspace, audio, "音频", MAX_ASR_BYTES)
    request = {
        "model_name": "bigmodel",
        "enable_itn": args.get("enable_itn", True),
        "enable_punc": args.get("enable_punc", True),
        **({"enable_speaker_info": True} if args.get("enable_speaker_info") else {}),
        **(
            {"corpus": {"context": json.dumps(
                {"hotwords": [{"word": word} for word in args["hotwords"]]},
                ensure_ascii=False,
            )}}
            if args.get("hotwords")
            else {}
        ),
    }
    body = {
        "user": {"uid": "mcp"},
        "audio": {mode: payload},
        "request": request,
    }
    logger.info("speech_request op=asr source=%s", audio if mode == "url" else "inline")
    response = await client.post(
        f"{SPEECH_BASE_URL}/api/v3/auc/bigmodel/recognize/flash",
        headers=_headers(ASR_RESOURCE, **{"X-Api-Sequence": "-1"}),
        json=body,
        timeout=SPEECH_TIMEOUT_SECONDS,
    )
    status_code = response.headers.get("X-Api-Status-Code", "")
    if response.status_code != 200 or status_code not in (ASR_OK, ASR_SILENT):
        raise RuntimeError(
            f"ASR 失败 status={status_code} message={response.headers.get('X-Api-Message', '')} "
            f"{_error_text(response)}"
        )
    result = response.json() if status_code == ASR_OK else {}
    text = (result.get("result") or {}).get("text", "")
    utterances = [
        {
            "text": item.get("text", ""),
            "start_time": item.get("start_time"),
            "end_time": item.get("end_time"),
            **({"speaker": item["additions"].get("speaker")}
               if isinstance(item.get("additions"), dict) and item["additions"].get("speaker")
               else {}),
        }
        for item in (result.get("result") or {}).get("utterances") or []
    ]
    duration_ms = (result.get("audio_info") or {}).get("duration")
    record_usage("asr", ASR_RESOURCE, count=1, duration_ms=duration_ms or 0)

    value = {
        "status": "succeeded",
        "model": ASR_RESOURCE,
        "text": text,
        "utterances": utterances,
        **({"duration_ms": duration_ms} if duration_ms is not None else {}),
        **({"silent": True} if status_code == ASR_SILENT else {}),
    }
    if args.get("output_path"):
        output_value = args["output_path"]
        if Path(output_value).is_absolute():
            raise ValueError("asr 的 output_path 必须是 工作区相对路径")
        output = common.safe_path(workspace, output_value, Path(output_value))
        suffix = output.suffix.lower()
        if suffix == ".srt":
            content = _to_srt(utterances)
        elif suffix == ".txt":
            content = text + "\n"
        elif suffix == ".json":
            content = json.dumps(value, ensure_ascii=False, indent=2)
        else:
            raise ValueError("asr 的 output_path 扩展名必须是 .srt / .txt / .json")
        await asyncio.to_thread(_write_atomic, output, content.encode("utf-8"))
        value["path"] = str(output.relative_to(workspace))
    return value
