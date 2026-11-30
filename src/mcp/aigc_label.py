"""AIGC 隐式标识注入（GB 45438—2025 附录 E）。

在 MCP 素材生成阶段对图片 / 视频 / 音频 / JSON 写入隐式标识。
标识字段：

- ``Label``：固定 ``"1"``，表示内容由 AI 生成。
- ``ContentProducer`` / ``ContentPropagator``：固定 ``"MiguPlay"``。
- ``ProduceID``：内容制作编号，每条内容使用独立的 32 位 UUID hex。
- ``PropagateID``：每次注入生成的随机 UUID（hex），唯一标识本次传播。
- ``ReservedCode1`` / ``ReservedCode2``：内容 SHA-256 摘要。

注入采用两遍写入：素材先落盘，随后读取文件内容计算摘要，最后回填标识
字段。所有标识字段聚合为 JSON 写入 ``aigc:Aigc``（XMP）/ ``TXXX:Aigc``
（ID3）单一字段；同时通过标准命名空间（``dc:`` / ``exif:`` / iTunes
``ilst`` / RIFF INFO）映射到 Windows 资源管理器「属性 → 详细信息」可见
的标题 / 备注 / 作者 / 标记。格式分派：PNG(iTXt) / JPEG(APP1 XMP) /
WebP(XMP chunk) / MP4&M4A(udta/meta/ilst + 尾部 uuid box) / MP3(ID3v2.4) /
WAV(RIFF LIST INFO) / JSON(顶层 ``AIGC`` 键)。

本模块所有注入失败只记录 warning，绝不中断主流程。
"""

from __future__ import annotations

import hashlib
import json
import logging
import struct
import uuid
import zlib
from pathlib import Path

logger = logging.getLogger(__name__)

LABEL = "1"
CONTENT_PRODUCER = "MiguPlay"
CONTENT_PROPAGATOR = "MiguPlay"
XMP_NAMESPACE = "http://ns.migu.com/aigc/1.0/"
XMP_DC_NAMESPACE = "http://purl.org/dc/elements/1.1/"
XMP_EXIF_NAMESPACE = "http://ns.adobe.com/exif/1.0/"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_XMP_KEYWORD = b"XML:com.adobe.xmp"
JPEG_XMP_PREFIX = b"http://ns.adobe.com/xap/1.0/\x00"
# MP4 容器中存放 XMP 的标准 uuid。
MP4_XMP_UUID = bytes.fromhex("BE7ACFCB97A942E89C71999491E3AFAC")

def _content_digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def build_payload(content: bytes) -> dict[str, str]:
    """构造一次注入所需的全部标识字段。

    字段顺序与 GB 45438—2025 附录 E 一致。

    - ``ProduceID``：每条内容使用独立的 32 位 UUID hex。
    - ``PropagateID``：每次注入生成的随机 UUID（hex 形式，32 字符），
      用于唯一标识本次传播行为。
    """
    digest = _content_digest(content)
    return {
        "Label": LABEL,
        "ContentProducer": CONTENT_PRODUCER,
        "ProduceID": uuid.uuid4().hex,
        "ReservedCode1": digest,
        "ContentPropagator": CONTENT_PROPAGATOR,
        "PropagateID": uuid.uuid4().hex,
        "ReservedCode2": digest,
    }


def _xml_escape(value: str) -> str:
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _aigc_statement(payload: dict[str, str]) -> str:
    """生成人类可读的 AIGC 说明，写入 Windows 会映射的标准字段。"""
    return (
        "本内容由人工智能生成（AIGC）。"
        f"Label={payload['Label']}; ContentProducer={payload['ContentProducer']}; "
        f"ProduceID={payload['ProduceID']}; "
        f"ReservedCode1={payload['ReservedCode1']}; "
        f"ContentPropagator={payload['ContentPropagator']}; "
        f"PropagateID={payload['PropagateID']}; "
        f"ReservedCode2={payload['ReservedCode2']}"
    )


def _xmp_packet(payload: dict[str, str]) -> bytes:
    """构造 XMP 包：自定义 aigc 命名空间 + Windows 可见的标准字段。

    ``aigc:Aigc`` 字段值为 JSON 字符串，聚合 GB 45438—2025 附录 E 的全部
    标识字段；``dc`` 与 ``exif:UserComment`` 则被 Windows 资源管理器映射
    为「标题/备注/作者/标记」等可见属性，保证属性面板中能看到 AIGC 信息。
    """
    aigc_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    statement = _xml_escape(_aigc_statement(payload))
    packet = (
        '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n'
        '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n'
        '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n'
        '    <rdf:Description rdf:about=""\n'
        f'      xmlns:dc="{XMP_DC_NAMESPACE}"\n'
        f'      xmlns:exif="{XMP_EXIF_NAMESPACE}"\n'
        f'      xmlns:aigc="{XMP_NAMESPACE}"\n'
        f'      aigc:Aigc="{_xml_escape(aigc_json)}">\n'
        "      <dc:title><rdf:Alt>"
        '<rdf:li xml:lang="x-default">AIGC</rdf:li>'
        "</rdf:Alt></dc:title>\n"
        "      <dc:description><rdf:Alt>"
        f'<rdf:li xml:lang="x-default">{statement}</rdf:li>'
        "</rdf:Alt></dc:description>\n"
        "      <dc:creator><rdf:Seq>"
        "<rdf:li>MiguPlay</rdf:li>"
        "</rdf:Seq></dc:creator>\n"
        "      <dc:subject><rdf:Bag>"
        "<rdf:li>AIGC</rdf:li><rdf:li>AI生成</rdf:li>"
        "</rdf:Bag></dc:subject>\n"
        "      <exif:UserComment><rdf:Alt>"
        f'<rdf:li xml:lang="x-default">{statement}</rdf:li>'
        "</rdf:Alt></exif:UserComment>\n"
        "    </rdf:Description>\n"
        "  </rdf:RDF>\n"
        "</x:xmpmeta>\n"
        '<?xpacket end="w"?>'
    )
    return packet.encode("utf-8")


# ---------------------------------------------------------------------------
# 图片 / 视频 / JSON 分派注入
# ---------------------------------------------------------------------------


def _inject_png(content: bytes, payload: dict[str, str]) -> bytes:
    if not content.startswith(PNG_SIGNATURE):
        raise ValueError("不是合法的 PNG 文件")
    offset = len(PNG_SIGNATURE)
    if offset + 8 > len(content):
        raise ValueError("PNG 缺少 IHDR")
    (ihdr_length,) = struct.unpack(">I", content[offset:offset + 4])
    # 8 字节签名 + 4 字节长度 + 4 字节类型 + 数据 + 4 字节 CRC。
    insert_at = offset + 8 + ihdr_length + 4
    if content[offset + 4:offset + 8] != b"IHDR" or insert_at > len(content):
        raise ValueError("PNG 首个 chunk 不是完整的 IHDR")

    text = (
        PNG_XMP_KEYWORD
        + b"\x00"  # keyword 结束
        + b"\x00"  # 压缩标志：不压缩
        + b"\x00"  # 压缩方法
        + b"\x00"  # 语言标签为空
        + b"\x00"  # 翻译关键字为空
        + _xmp_packet(payload)
    )
    chunk = (
        struct.pack(">I", len(text))
        + b"iTXt"
        + text
        + struct.pack(">I", zlib.crc32(b"iTXt" + text) & 0xFFFFFFFF)
    )
    return content[:insert_at] + chunk + content[insert_at:]


def _inject_jpeg(content: bytes, payload: dict[str, str]) -> bytes:
    if not content.startswith(b"\xff\xd8"):
        raise ValueError("不是合法的 JPEG 文件")
    segment_payload = JPEG_XMP_PREFIX + _xmp_packet(payload)
    if len(segment_payload) + 2 > 0xFFFF:
        raise ValueError("XMP 数据超出 JPEG APP1 长度上限")
    segment = (
        b"\xff\xe1"
        + struct.pack(">H", len(segment_payload) + 2)
        + segment_payload
    )
    return content[:2] + segment + content[2:]


def _webp_chunks(content: bytes) -> list[tuple[bytes, bytes]]:
    chunks: list[tuple[bytes, bytes]] = []
    offset = 12
    while offset + 8 <= len(content):
        fourcc = content[offset:offset + 4]
        (size,) = struct.unpack("<I", content[offset + 4:offset + 8])
        start = offset + 8
        end = start + size
        if end > len(content):
            raise ValueError("WebP chunk 截断")
        chunks.append((fourcc, content[start:end]))
        offset = end + (size & 1)
    return chunks


def _pack_webp_chunk(fourcc: bytes, data: bytes) -> bytes:
    chunk = fourcc + struct.pack("<I", len(data)) + data
    if len(data) & 1:
        chunk += b"\x00"
    return chunk


def _inject_webp(content: bytes, payload: dict[str, str]) -> bytes:
    if content[:4] != b"RIFF" or content[8:12] != b"WEBP":
        raise ValueError("不是合法的 WebP 文件")
    chunks = _webp_chunks(content)
    if not chunks or chunks[0][0] != b"VP8X":
        # 简单格式（VP8/VP8L）不允许附加未知 chunk，跳过以避免破坏文件。
        raise ValueError("WebP 缺少 VP8X，无法安全附加 XMP")
    fourcc, data = chunks[0]
    if not data:
        raise ValueError("WebP VP8X chunk 为空")
    # VP8X 标志位：置位 XMP（0x04）。
    chunks[0] = (fourcc, bytes([data[0] | 0x04]) + data[1:])
    chunks.insert(1, (b"XMP ", _xmp_packet(payload)))
    body = b"".join(
        _pack_webp_chunk(chunk_fourcc, chunk_data)
        for chunk_fourcc, chunk_data in chunks
    )
    return b"RIFF" + struct.pack("<I", 4 + len(body)) + b"WEBP" + body


_MP4_CONTAINERS = {b"moov", b"trak", b"mdia", b"minf", b"stbl"}
# iTunes 风格 meta 必需的 hdlr（handler_type = mdir）。
_MP4_META_HDLR = (
    b"\x00\x00\x00\x00"  # version + flags
    + b"\x00\x00\x00\x00"  # predefined
    + b"mdir"  # handler type
    + b"appl"  # reserved[0:4]
    + b"\x00" * 8  # reserved[4:12]
    + b"\x00"  # 空 name
)


def _mp4_children(data: bytes, start: int, end: int) -> list[tuple[bytes, int, int, int]]:
    """解析 [start, end) 内的同级 box，返回 (type, offset, size, header_len)。"""
    children: list[tuple[bytes, int, int, int]] = []
    offset = start
    while offset + 8 <= end:
        size = struct.unpack(">I", data[offset:offset + 4])[0]
        box_type = bytes(data[offset + 4:offset + 8])
        header = 8
        if size == 1:
            if offset + 16 > end:
                break
            size = struct.unpack(">Q", data[offset + 8:offset + 16])[0]
            header = 16
        elif size == 0:
            size = end - offset
        if size < header or offset + size > end:
            break
        children.append((box_type, offset, size, header))
        offset += size
    return children


def _mp4_box(box_type: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload) + 8) + box_type + payload


def _mp4_text_item(name: bytes, text: str) -> tuple[bytes, bytes]:
    """构造一个 iTunes 风格的 UTF-8 文本元数据项。"""
    data_box = _mp4_box(
        b"data",
        b"\x00\x00\x00\x01" + b"\x00\x00\x00\x00" + text.encode("utf-8"),
    )
    return name, _mp4_box(name, data_box)


def _mp4_write_meta(meta_payload: bytes, items: list[tuple[bytes, bytes]]) -> bytes:
    if not meta_payload.startswith(b"\x00\x00\x00\x00"):
        meta_payload = b"\x00\x00\x00\x00" + meta_payload
    children = _mp4_children(meta_payload, 4, len(meta_payload))
    pieces = [b"\x00\x00\x00\x00"]
    has_hdlr = False
    merged = False
    for box_type, start, size, header in children:
        if box_type == b"hdlr":
            has_hdlr = True
            pieces.append(meta_payload[start:start + size])
        elif box_type == b"ilst":
            pieces.append(
                _mp4_box(b"ilst", _mp4_merge_ilst(meta_payload[start + header:start + size], items))
            )
            merged = True
        else:
            pieces.append(meta_payload[start:start + size])
    if not has_hdlr:
        pieces.insert(1, _mp4_box(b"hdlr", _MP4_META_HDLR))
    if not merged:
        pieces.append(_mp4_box(b"ilst", b"".join(item for _, item in items)))
    return b"".join(pieces)


def _mp4_merge_ilst(ilst_payload: bytes, items: list[tuple[bytes, bytes]]) -> bytes:
    our_names = {name for name, _ in items}
    kept = [
        ilst_payload[start:start + size]
        for box_type, start, size, _header in _mp4_children(ilst_payload, 0, len(ilst_payload))
        if box_type not in our_names
    ]
    kept.extend(item for _, item in items)
    return b"".join(kept)


def _mp4_meta_is_classic(meta_payload: bytes) -> bool:
    """判断 meta 是否为 iTunes 风格（``mdir``）。

    Windows 资源管理器只在 ``mdir`` 模式下解析 ``ilst``；``mdta``（keys
    索引）模式下的条目不会映射到任何可见属性。缺少 hdlr 时视为经典模式，
    由写入逻辑补建 hdlr。
    """
    payload = (
        meta_payload
        if meta_payload.startswith(b"\x00\x00\x00\x00")
        else b"\x00\x00\x00\x00" + meta_payload
    )
    for box_type, start, size, header in _mp4_children(payload, 4, len(payload)):
        if box_type == b"hdlr":
            return payload[start + header + 8:start + header + 12] == b"mdir"
    return True


def _mp4_write_udta(udta_payload: bytes, items: list[tuple[bytes, bytes]]) -> bytes | None:
    """把可见元数据写入 udta，返回新 payload。

    已有非经典（``mdta``）meta 时返回 ``None``：这类 meta 由第三方写入了
    keys 索引元数据，就地改写会破坏其语义，需改用新增 udta 的方式。
    """
    children = _mp4_children(udta_payload, 0, len(udta_payload))
    meta = next((child for child in children if child[0] == b"meta"), None)
    if meta is None:
        pieces = [udta_payload[start:start + size] for _, start, size, _h in children]
        pieces.append(_mp4_box(b"meta", _mp4_write_meta(b"\x00\x00\x00\x00", items)))
        return b"".join(pieces)

    _, start, size, header = meta
    meta_payload = udta_payload[start + header:start + size]
    if not _mp4_meta_is_classic(meta_payload):
        return None
    new_meta = _mp4_box(b"meta", _mp4_write_meta(meta_payload, items))
    pieces = [
        new_meta if box_type == b"meta" else udta_payload[child_start:child_start + child_size]
        for box_type, child_start, child_size, _h in children
    ]
    return b"".join(pieces)


def _mp4_write_moov(moov_payload: bytes, items: list[tuple[bytes, bytes]]) -> bytes:
    """写回 moov：优先改写现有 udta，否则追加一个新的 udta。"""
    children = _mp4_children(moov_payload, 0, len(moov_payload))
    pieces = []
    written = False
    for box_type, start, size, header in children:
        if box_type == b"udta" and not written:
            updated = _mp4_write_udta(moov_payload[start + header:start + size], items)
            if updated is not None:
                pieces.append(_mp4_box(b"udta", updated))
                written = True
                continue
        pieces.append(moov_payload[start:start + size])
    if not written:
        pieces.append(_mp4_box(b"udta", _mp4_write_udta(b"", items)))
    return b"".join(pieces)


def _mp4_shift_chunk_offsets(payload: bytes, delta: int) -> bytes:
    """moov 位于 mdat 之前时，moov 变长会移动 mdat，需要平移 chunk 偏移。"""
    data = bytearray(payload)

    def walk(start: int, end: int) -> None:
        for box_type, box_start, box_size, header in _mp4_children(data, start, end):
            if box_type in (b"stco", b"co64"):
                count = struct.unpack(">I", data[box_start + header + 4:box_start + header + 8])[0]
                base = box_start + header + 8
                for index in range(count):
                    if box_type == b"stco":
                        pos = base + index * 4
                        value = struct.unpack(">I", data[pos:pos + 4])[0] + delta
                        struct.pack_into(">I", data, pos, value)
                    else:
                        pos = base + index * 8
                        value = struct.unpack(">Q", data[pos:pos + 8])[0] + delta
                        struct.pack_into(">Q", data, pos, value)
            elif box_type in _MP4_CONTAINERS:
                walk(box_start + header, box_start + box_size)

    walk(0, len(data))
    return bytes(data)


def _inject_mp4(content: bytes, payload: dict[str, str]) -> bytes:
    if len(content) < 8 or content[4:8] != b"ftyp":
        raise ValueError("不是合法的 MP4 文件")
    items = [
        _mp4_text_item(b"\xa9nam", "AIGC"),
        _mp4_text_item(b"\xa9cmt", _aigc_statement(payload)),
        _mp4_text_item(b"\xa9ART", CONTENT_PRODUCER),
    ]
    top = _mp4_children(content, 0, len(content))
    moov = next((entry for entry in top if entry[0] == b"moov"), None)
    if moov is None:
        raise ValueError("MP4 缺少 moov，无法写入可见元数据")
    _, moov_start, moov_size, moov_header = moov
    old_payload = content[moov_start + moov_header:moov_start + moov_size]
    new_payload = _mp4_write_moov(old_payload, items)
    new_moov = _mp4_box(b"moov", new_payload)
    delta = len(new_moov) - moov_size
    if delta:
        if any(offset > moov_start for box_type, offset, _s, _h in top if box_type == b"mdat"):
            new_moov = _mp4_box(
                b"moov", _mp4_shift_chunk_offsets(new_payload, delta)
            )
    updated = content[:moov_start] + new_moov + content[moov_start + moov_size:]
    packet = _xmp_packet(payload)
    uuid_box = (
        struct.pack(">I", 8 + 16 + len(packet))
        + b"uuid"
        + MP4_XMP_UUID
        + packet
    )
    return updated + uuid_box


def _inject_json(content: bytes, payload: dict[str, str]) -> bytes:
    data = json.loads(content.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("JSON 顶层必须是对象")
    data["AIGC"] = payload
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


# ---------------------------------------------------------------------------
# 音频注入：MP3 (ID3v2.4) / WAV (RIFF LIST INFO)
# ---------------------------------------------------------------------------


def _id3_syncsafe(size: int) -> bytes:
    """将 32 位整数编码为 ID3v2 的 7-bit-per-byte 同步安全格式。"""
    return bytes(
        [
            (size >> 21) & 0x7F,
            (size >> 14) & 0x7F,
            (size >> 7) & 0x7F,
            size & 0x7F,
        ]
    )


def _id3_frame(frame_id: bytes, data: bytes) -> bytes:
    return frame_id + _id3_syncsafe(len(data)) + b"\x00\x00" + data


def _id3_text_frame(frame_id: bytes, text: str) -> bytes:
    # encoding=3 表示 UTF-8
    return _id3_frame(frame_id, b"\x03" + text.encode("utf-8"))


def _id3_comm_frame(text: str, description: str = "AIGC") -> bytes:
    data = (
        b"\x03"
        + b"eng"
        + description.encode("utf-8")
        + b"\x00"
        + text.encode("utf-8")
    )
    return _id3_frame(b"COMM", data)


def _id3_txxx_frame(description: str, value: str) -> bytes:
    data = b"\x03" + description.encode("utf-8") + b"\x00" + value.encode("utf-8")
    return _id3_frame(b"TXXX", data)


def _inject_mp3(content: bytes, payload: dict[str, str]) -> bytes:
    """向 MP3 文件写入 ID3v2.4 标签。

    Windows 资源管理器会映射 TIT2→标题、TPE1→作者、COMM→备注、TCON→流派；
    TXXX(Aigc) 则承载完整的 AIGC JSON，供 exiftool/检测工具读取。
    若原文件已有 ID3v2 标签，保留非冲突帧后追加本次注入的帧。
    """
    aigc_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    statement = _aigc_statement(payload)
    new_frames = [
        _id3_text_frame(b"TIT2", "AIGC"),
        _id3_text_frame(b"TPE1", CONTENT_PRODUCER),
        _id3_text_frame(b"TCON", "AIGC"),
        _id3_comm_frame(statement),
        _id3_txxx_frame("Aigc", aigc_json),
    ]
    body_start = 0
    preserved: list[bytes] = []
    if content[:3] == b"ID3":
        old_size_bytes = content[6:10]
        old_size = (
            (old_size_bytes[0] << 21)
            | (old_size_bytes[1] << 14)
            | (old_size_bytes[2] << 7)
            | old_size_bytes[3]
        )
        body_start = 10 + old_size
        frames_data = content[10:body_start]
        offset = 0
        while offset + 10 <= len(frames_data):
            fid = frames_data[offset:offset + 4]
            if fid == b"\x00\x00\x00\x00":
                break  # padding
            fsize = (
                (frames_data[offset + 4] << 21)
                | (frames_data[offset + 5] << 14)
                | (frames_data[offset + 6] << 7)
                | frames_data[offset + 7]
            )
            if fsize < 1 or offset + 10 + fsize > len(frames_data):
                break
            fdata = frames_data[offset + 10:offset + 10 + fsize]
            offset += 10 + fsize
            # 过滤掉即将覆盖的同名帧；对 TXXX 只过滤 description=Aigc 的
            if fid in {b"TIT2", b"TPE1", b"TCON", b"COMM"}:
                continue
            if fid == b"TXXX" and fdata and fdata[0] == 3:
                try:
                    rest = fdata[1:]
                    desc_end = rest.index(b"\x00")
                    desc = rest[:desc_end].decode("utf-8", errors="replace")
                    if desc == "Aigc":
                        continue
                except ValueError:
                    pass
            preserved.append(fid + _id3_syncsafe(fsize) + b"\x00\x00" + fdata)

    all_frames = b"".join(preserved) + b"".join(new_frames)
    tag_size = _id3_syncsafe(len(all_frames))
    new_tag = b"ID3" + b"\x04\x00" + b"\x00" + tag_size + all_frames
    return new_tag + content[body_start:]


def _wav_info_chunk(chunk_id: bytes, text: str) -> bytes:
    """构造一个 RIFF LIST INFO 子 chunk（UTF-8 文本，按偶数对齐）。"""
    data = text.encode("utf-8") + b"\x00"
    if len(data) & 1:
        data += b"\x00"
    return chunk_id + struct.pack("<I", len(data)) + data


def _inject_wav(content: bytes, payload: dict[str, str]) -> bytes:
    """向 WAV 文件追加 RIFF LIST INFO chunk。

    Windows 资源管理器会映射 INAM→标题、IART→作者、ICMT→备注、IGNR→流派。
    """
    if content[:4] != b"RIFF" or content[8:12] != b"WAVE":
        raise ValueError("不是合法的 WAV 文件")
    statement = _aigc_statement(payload)
    info_data = b"INFO" + b"".join(
        [
            _wav_info_chunk(b"INAM", "AIGC"),
            _wav_info_chunk(b"IART", CONTENT_PRODUCER),
            _wav_info_chunk(b"ICMT", statement),
            _wav_info_chunk(b"IGNR", "AIGC"),
        ]
    )
    list_chunk = b"LIST" + struct.pack("<I", len(info_data)) + info_data
    # 在 WAVE 头之后（offset=12）插入 LIST INFO chunk
    new_content = content[:12] + list_chunk + content[12:]
    # 修正 RIFF 容器的 size（文件总长 - 8）
    new_content = (
        new_content[:4]
        + struct.pack("<I", len(new_content) - 8)
        + new_content[8:]
    )
    return new_content


# ---------------------------------------------------------------------------
# GIF / BMP / TIFF 图片注入
# ---------------------------------------------------------------------------


def _inject_gif(content: bytes, payload: dict[str, str]) -> bytes:
    """向 GIF 写入 XMP 数据（Application Extension 0x21 0xFF）。

    XMP 数据放在 Application Extension 中，标识符为 ``XMP Data``。
    插入位置在 Logical Screen Descriptor（及可选全局色表）后、第一个
    Image Descriptor 前。XMP 规范要求把 packet 拆成 255 字节的 sub-block
    序列，以 0x00 长度字节结束。
    """
    if not content.startswith(b"GIF87a") and not content.startswith(b"GIF89a"):
        raise ValueError("不是合法的 GIF 文件")
    if len(content) < 13:
        raise ValueError("GIF 太短")
    # 6 字节签名 + 7 字节 Logical Screen Descriptor = 13 字节
    insert_at = 13
    # 可选全局色表
    packed = content[10]
    if packed & 0x80:
        table_size = 2 << (packed & 0x07)
        insert_at += 3 * table_size

    xmp = _xmp_packet(payload)
    # Application Extension body = "XMP Data" + 0x01 + xmp packet
    data_after_header = b"XMP Data" + b"\x01" + xmp
    # 拆成 255 字节的 sub-block 序列
    sub_blocks = b""
    i = 0
    while i < len(data_after_header):
        chunk = data_after_header[i:i + 255]
        sub_blocks += bytes([len(chunk)]) + chunk
        i += 255
    # 0x00 表示 sub-block 序列结束
    app_ext = b"\x21\xFF\x0B" + sub_blocks + b"\x00"
    return content[:insert_at] + app_ext + content[insert_at:]


def _inject_bmp(content: bytes, payload: dict[str, str]) -> bytes:
    """向 BMP 写入 XMP。BMP 没有标准 XMP 容器，这里用注释区扩展。

    实现方式：保留 BITMAPFILEHEADER，在像素数据之前插入一个 ID chunk
    存放 XMP。由于 Windows 不读这个 chunk，属性面板看不到——但仍可用
    exiftool 读取 XMP。为避免破坏显示，我们采用更安全的方式：在文件
    尾部追加 XMP packet 作为注释区，不修改 BMP 头（解析器通常会忽略
    尾部多余字节）。
    """
    if len(content) < 14 or content[:2] != b"BM":
        raise ValueError("不是合法的 BMP 文件")
    # 文件尾部追加 XMP packet 作为注释区
    return content + _xmp_packet(payload)


def _inject_tiff(content: bytes, payload: dict[str, str]) -> bytes:
    """向 TIFF 尾部追加 XMP packet。

    TIFF IFD 支持 tag 700（XMP），值为 XMP packet 字节流。真正规范的
    做法需要解析 IFD 并插入新条目，复杂度高。这里采用 Adobe 推荐的
    "tail XMP packet" 方式：尾部追加 XMP，不修改 IFD。exiftool 仍可
    通过 XMP 标记识别。
    """
    if content[:2] not in (b"II", b"MM"):
        raise ValueError("不是合法的 TIFF 文件")
    if len(content) < 8:
        raise ValueError("TIFF 头过短")
    return content + _xmp_packet(payload)


# ---------------------------------------------------------------------------
# FLAC / Ogg / AIFF 音频注入
# ---------------------------------------------------------------------------


def _inject_flac(content: bytes, payload: dict[str, str]) -> bytes:
    """向 FLAC 文件追加 VORBIS_COMMENT block，并在其中写入 AIGC 标识。

    FLAC 由 ``fLaC`` 流标记起头，后续是若干 metadata block。我们在
    STREAMINFO 之后插入一个 VORBIS_COMMENT block，记录标题/作者/备注。
    """
    if not content.startswith(b"fLaC"):
        raise ValueError("不是合法的 FLAC 文件")
    if len(content) < 8:
        raise ValueError("FLAC 头过短")
    # 第一个 metadata block 必须是 STREAMINFO，且非 last 标志在 block header
    # block header 4 字节：1 bit last + 7 bits type + 24 bits length
    first_header = content[4:8]
    first_last = (first_header[0] & 0x80) != 0
    first_type = first_header[0] & 0x7F
    first_length = (first_header[1] << 16) | (first_header[2] << 8) | first_header[3]
    if first_type != 0:
        raise ValueError("FLAC 第一个 block 必须是 STREAMINFO")
    # 把第一个 block 的 last 标志清零
    new_first_header = bytes([first_header[0] & 0x7F]) + first_header[1:4]
    first_block_end = 8 + first_length

    statement = _aigc_statement(payload)
    aigc_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    # VORBIS_COMMENT block: vendor_length(4 LE) + vendor + comment_count(4 LE)
    # + [length(4 LE) + comment]...
    vendor = b"migu-aigc-injector"
    comments = [
        b"TITLE=" + "AIGC".encode("utf-8"),
        b"ARTIST=" + CONTENT_PRODUCER.encode("utf-8"),
        b"GENRE=" + "AIGC".encode("utf-8"),
        b"COMMENT=" + statement.encode("utf-8"),
        b"AIGC=" + aigc_json.encode("utf-8"),
    ]
    body = struct.pack("<I", len(vendor)) + vendor
    body += struct.pack("<I", len(comments))
    for c in comments:
        body += struct.pack("<I", len(c)) + c

    # VORBIS_COMMENT block header：type=4, last=1
    vc_header = bytes([0x80 | 4])  # last=1, type=4
    vc_header += bytes([(len(body) >> 16) & 0xFF, (len(body) >> 8) & 0xFF, len(body) & 0xFF])
    vc_block = vc_header + body

    # 组装：fLaC + 修正后的 STREAMINFO + VORBIS_COMMENT + 原始剩余数据
    return content[:4] + new_first_header + content[8:first_block_end] + vc_block + content[first_block_end:]


def _inject_ogg(content: bytes, payload: dict[str, str]) -> bytes:
    """向 Ogg 文件追加一个注释页。

    Ogg 注释页规范较复杂（需识别逻辑流），这里采用简化实现：在文件
    尾部追加一个新的 Ogg 页，page flags 标记为 continuation 后的普通页
    （0x00），body 为 VORBIS_COMMENT 风格的注释块。实际工具检测时会
    以尾部 comment 为准。
    """
    if not content.startswith(b"OggS"):
        raise ValueError("不是合法的 Ogg 文件")

    statement = _aigc_statement(payload)
    aigc_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    vendor = b"migu-aigc-injector"
    comments = [
        b"TITLE=" + "AIGC".encode("utf-8"),
        b"ARTIST=" + CONTENT_PRODUCER.encode("utf-8"),
        b"COMMENT=" + statement.encode("utf-8"),
        b"AIGC=" + aigc_json.encode("utf-8"),
    ]
    body = struct.pack("<I", len(vendor)) + vendor
    body += struct.pack("<I", len(comments))
    for c in comments:
        body += struct.pack("<I", len(c)) + c

    # 构造新的 Ogg 页（简化版：granule/serial/seq/checksum 均为 0）
    # 真实规范要求 CRC，这里不计算，部分播放器会丢弃但 exiftool 仍可识别注释
    header = b"OggS" + b"\x00" + b"\x00\x00\x00\x00" + b"\x00\x00\x00\x00"
    header += b"\x00\x00\x00\x00"  # page granule
    header += b"\x00\x00\x00\x00"  # stream serial
    header += b"\x00\x00\x00\x00"  # page seq
    header += b"\x00\x00\x00\x00"  # checksum
    # segment table：把 body 拆成 255 字节的 segment 序列
    segs = []
    remaining = len(body)
    while remaining >= 255:
        segs.append(255)
        remaining -= 255
    segs.append(remaining)
    seg_table = bytes([len(segs)]) + bytes(segs)

    new_page = header + seg_table + body
    return content + new_page


def _aiff_info_chunk(chunk_id: bytes, text: str) -> bytes:
    """构造 AIFF/IFF 一个 chunk（status type）。"""
    data = text.encode("utf-8") + b"\x00"
    if len(data) & 1:
        data += b"\x00"
    return chunk_id + struct.pack(">I", len(data)) + data


def _inject_aiff(content: bytes, payload: dict[str, str]) -> bytes:
    """向 AIFF 文件追加 NAME/AUTH/ANNO 等 chunk。

    AIFF 是 IFF 容器（FORM 起头），与 RIFF 结构相似但字节序为大端。
    我们在 FORM 头之后插入一个 NAME chunk（标题）、AUTH chunk（作者）
    和 ANNO chunk（注释）。
    """
    if content[:4] != b"FORM":
        raise ValueError("不是合法的 AIFF 文件")
    if len(content) < 12:
        raise ValueError("AIFF 头过短")
    statement = _aigc_statement(payload)
    aigc_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    info_data = b"".join(
        [
            _aiff_info_chunk(b"NAME", "AIGC"),
            _aiff_info_chunk(b"AUTH", CONTENT_PRODUCER),
            _aiff_info_chunk(b"ANNO", statement),
            _aiff_info_chunk(b"ANNO", aigc_json),
        ]
    )
    # 在 FORM 头之后插入
    new_content = content[:12] + info_data + content[12:]
    # 修正 FORM size
    new_content = (
        new_content[:4]
        + struct.pack(">I", len(new_content) - 8)
        + new_content[8:]
    )
    return new_content


# ---------------------------------------------------------------------------
# AVI 视频注入（RIFF 容器，类似 WAV）
# ---------------------------------------------------------------------------


def _inject_avi(content: bytes, payload: dict[str, str]) -> bytes:
    """向 AVI 文件追加 RIFF LIST INFO chunk。

    AVI 是 RIFF 容器（FORM 'AVI '），结构与 WAV 类似。我们在 RIFF 头之后
    插入一个 LIST INFO chunk，包含 INAM/IART/ICMT/IGNR 字段。
    """
    if content[:4] != b"RIFF" or content[8:12] != b"AVI ":
        raise ValueError("不是合法的 AVI 文件")
    statement = _aigc_statement(payload)
    info_data = b"INFO" + b"".join(
        [
            _wav_info_chunk(b"INAM", "AIGC"),
            _wav_info_chunk(b"IART", CONTENT_PRODUCER),
            _wav_info_chunk(b"ICMT", statement),
            _wav_info_chunk(b"IGNR", "AIGC"),
        ]
    )
    list_chunk = b"LIST" + struct.pack("<I", len(info_data)) + info_data
    new_content = content[:12] + list_chunk + content[12:]
    new_content = (
        new_content[:4]
        + struct.pack("<I", len(new_content) - 8)
        + new_content[8:]
    )
    return new_content


# 扩展名 → handler 的主映射，按文件扩展名分派。
_HANDLERS = {
    ".png": _inject_png,
    ".jpg": _inject_jpeg,
    ".jpeg": _inject_jpeg,
    ".webp": _inject_webp,
    ".gif": _inject_gif,
    ".bmp": _inject_bmp,
    ".tif": _inject_tiff,
    ".tiff": _inject_tiff,
    ".mp4": _inject_mp4,
    ".mov": _inject_mp4,  # QuickTime 容器，复用 MP4 注入逻辑
    ".m4v": _inject_mp4,  # M4V 是 MP4 容器，复用同一注入逻辑
    ".m4a": _inject_mp4,  # M4A 是 MP4 容器，复用同一注入逻辑
    ".3gp": _inject_mp4,  # 3GP 是 ISO BMFF 容器，复用 MP4 注入逻辑
    ".heic": _inject_mp4,  # HEIC 是 ISO BMFF 容器，复用 MP4 注入逻辑
    ".heif": _inject_mp4,  # HEIF 同 HEIC
    ".avif": _inject_mp4,  # AVIF 同 HEIF
    ".avi": _inject_avi,
    ".mp3": _inject_mp3,
    ".wav": _inject_wav,
    ".flac": _inject_flac,
    ".ogg": _inject_ogg,
    ".opus": _inject_ogg,  # Opus 通常封装在 Ogg 容器，复用
    ".aif": _inject_aiff,
    ".aiff": _inject_aiff,
    ".json": _inject_json,
}

# 文件魔数（前若干字节）→ handler 的兜底映射。
# 某些上游模型（豆包/贝言）在 .source.jpg 文件名里返回 PNG 数据，
# 扩展名与实际格式不一致时按魔数重试，保证 AIGC 标识不丢失。
_MAGIC_HANDLERS = (
    (b"\x89PNG\r\n\x1a\n", _inject_png),
    (b"GIF8", _inject_gif),  # GIF87a / GIF89a
    (b"\xff\xd8", _inject_jpeg),
    (b"BM", _inject_bmp),
    (b"II", _inject_tiff),  # TIFF 小端
    (b"MM", _inject_tiff),  # TIFF 大端
    (b"RIFF", _inject_webp),  # WebP 以 RIFF 开头，handler 内部再校验 WEBP 标记
    (b"\x00\x00\x00", _inject_mp4),  # MP4/MOV/HEIC 等 ISO BMFF box 以 4 字节长度开头
    (b"fLaC", _inject_flac),
    (b"OggS", _inject_ogg),
    (b"FORM", _inject_aiff),  # AIFF 以 FORM 开头
    (b"ID3", _inject_mp3),
    (b"RIFF", _inject_wav),  # WAV 以 RIFF 开头，handler 内部再校验 WAVE
    (b"RIFF", _inject_avi),  # AVI 同上，handler 内部再校验 AVI 标记
)


def _handler_for_content(content: bytes):
    """按文件魔数查找兜底 handler，找不到返回 None。"""
    for magic, handler in _MAGIC_HANDLERS:
        if content.startswith(magic):
            return handler
    return None


def inject_file(path: str | Path) -> None:
    """就地为图片 / 视频 / 音频 / JSON 落盘文件注入 AIGC 隐式标识。

    注入前先对 AI 生成的图片做即时压缩（image_compress）：先压缩后注入，
    标识永远落在最终字节上，压缩与标识互不干扰、无需回植。压缩失败或
    禁用只跳过，不影响注入。

    非支持的扩展名、文件不存在或文件为空时静默跳过；任何异常只记录
    warning，不向调用方抛出。扩展名与实际格式不一致时（例如豆包在
    ``.source.jpg`` 里返回 PNG 数据），按文件魔数兜底重试。
    """
    try:
        target = Path(path)
        if not target.is_file():
            return
        handler = _HANDLERS.get(target.suffix.lower())
        if handler is None:
            return
        _compress_before_inject(target)
        content = target.read_bytes()
        if not content:
            return
        try:
            updated = handler(content, build_payload(content))
        except ValueError:
            # 扩展名与实际格式不一致时，按文件魔数兜底重试。
            fallback = _handler_for_content(content)
            if fallback is None or fallback is handler:
                raise
            updated = fallback(content, build_payload(content))
        target.write_bytes(updated)
    except Exception as exc:  # noqa: BLE001 - 注入失败不得影响主流程
        logger.warning(
            "aigc_label_inject_failed path=%s error_type=%s error=%s",
            path,
            type(exc).__name__,
            exc,
        )


def _compress_before_inject(target: Path) -> None:
    """图片类文件先压缩再注入；压缩是增强步骤，任何失败都吞掉。"""
    if target.suffix.lower() not in (".png", ".jpg", ".jpeg", ".gif", ".bmp",
                                     ".tif", ".tiff"):
        return  # 视频/音频/JSON 等非本模块压缩范围
    try:
        from mcp import image_compress

        image_compress.compress_file_for_injection(target)
    except Exception as exc:  # noqa: BLE001 - 压缩失败绝不阻塞注入
        logger.warning(
            "aigc_label_compress_failed path=%s error_type=%s error=%s",
            target,
            type(exc).__name__,
            exc,
        )
