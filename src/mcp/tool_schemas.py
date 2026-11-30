from mcp.provider import ACTIVE_ASSET_PROVIDER, get_asset_provider
from mcp.provider_config import TOOL_PROVIDER_CONFIGS, VIDEO_PROVIDER_CONFIG


IMAGE_MODELS = ACTIVE_ASSET_PROVIDER.image_generation.IMAGE_MODELS
IMAGE_MODEL_DESCRIPTION = (
    ACTIVE_ASSET_PROVIDER.image_generation.IMAGE_MODEL_DESCRIPTION
)
IMAGE_SIZE_DESCRIPTION = (
    ACTIVE_ASSET_PROVIDER.image_generation.IMAGE_SIZE_DESCRIPTION
)
VIDEO_ENGINE = get_asset_provider(VIDEO_PROVIDER_CONFIG.name).video_generation
VIDEO_MODELS = VIDEO_ENGINE.VIDEO_MODELS
VIDEO_RESOLUTIONS = sorted(
    set().union(*VIDEO_ENGINE.VIDEO_MODEL_RESOLUTIONS.values()),
    key=VIDEO_ENGINE.VIDEO_RESOLUTION_HEIGHTS.__getitem__,
)


def workspace_path_description(example: str) -> str:
    return (
        f"使用本地工作区相对路径，例如 {example}；"
        "不要填写宿主机绝对路径。"
    )


def _image_properties() -> dict:
    properties = {
        "prompt": {
            "type": "string",
            "description": (
                "主体描述；使用 1K/2K 等 size 档位时在这里说明目标宽高比。"
            ),
        },
        "reference_images": {
            "type": "array",
            "items": {"type": "string"},
            "maxItems": 10,
            "description": (
                "可选；提供后为图生图，最多 10 张。本地图片使用"
                "workspace 相对路径；也支持 HTTP URL、data URL 或 asset URL。"
                "如果参考图是 WebP，MCP 只提取其第 1 帧作为单张静态参考图。"
            ),
        },
        "model": {
            "type": "string",
            "enum": list(IMAGE_MODELS),
            "default": next(iter(IMAGE_MODELS)),
            "description": IMAGE_MODEL_DESCRIPTION,
        },
        "output_path": {
            "type": "string",
            "description": (
                "仅用于单图输出。max_images 大于 1 时不要使用此字段，"
                "必须改用 output_paths。"
                f"{workspace_path_description('public/assets/generated/hero.png')}"
            ),
        },
        "output_paths": {
            "type": "array",
            "items": {"type": "string"},
            "minItems": 1,
            "maxItems": 15,
            "description": (
                "组图必填：按提示词中的图片顺序逐一指定独立输出路径，"
                "数量必须等于 max_images。例如 public/assets/generated/banana.png、"
                "public/assets/generated/apple.png。"
                f"{workspace_path_description('public/assets/generated/hero.png')}"
            ),
        },
        "max_images": {
            "type": "integer",
            "minimum": 1,
            "maximum": 15,
            "default": 1,
            "description": (
                "最大输出图片数。大于 1 时启用 Seedream 组图；"
                "此时必须传入等长的 output_paths，并在提示词中明确每张内容。"
            ),
        },
        "size": {
            "type": "string",
            "default": "2K",
            "description": IMAGE_SIZE_DESCRIPTION,
        },
        "seed": {"type": "integer"},
    }

    if ACTIVE_ASSET_PROVIDER.name == "volcengine":
        properties.update({
            "background": {"type": "string", "enum": ["auto", "transparent", "opaque"],
                           "description": "Seedream 5.5 背景模式，透明背景使用 PNG。"},
            "output_format": {"type": "string", "enum": ["png", "jpeg"],
                              "description": "Seedream 5.5 输出格式，须与文件扩展名一致。"},
            "watermark": {"type": "boolean", "default": False,
                          "description": "是否添加火山方舟可见水印。"},
        })
    return properties


def _scene_properties() -> dict:
    properties = _image_properties()
    properties["prompt"] = {
        "type": "string",
        "description": "图片内容与用途；可生成完整游戏 UI 设计图或纯场景背景，按需明确 HUD、按钮、文字等内容。使用 1K/2K 等 size 档位时在这里说明目标宽高比。",
    }
    properties["reference_images"]["description"] = (
        "可选；风格参考图或前一张场景图，最多 10 张。本地图片使用"
        "workspace 相对路径；也支持 HTTP URL、data URL 或 asset URL。"
        "直接把参考图路径传入 reference_images，无需先调用 read 或其他工具读取图片；MCP 自行读取并提交 API。"
        "如果参考图是 WebP，MCP 只提取其第 1 帧作为单张静态参考图。"
    )
    properties["output_path"]["description"] = (
        "仅用于单个场景，使用 .jpg 或 .png 扩展名；组图必须使用 output_paths。"
        f"{workspace_path_description('public/assets/generated/background.jpg')}"
    )
    properties["output_paths"]["description"] = (
        "组图各场景按返回顺序对应的独立 .jpg 或 .png 输出路径；"
        "数量必须等于 max_images。"
        f"{workspace_path_description('public/assets/generated/background.jpg')}"
    )
    properties["size"]["default"] = "2048x2048"
    return properties


def _parallel_image_properties() -> dict:
    properties = _scene_properties()
    item_properties = _scene_properties()
    # Each entry is one independent API task, rather than a provider group.
    for field in ("max_images", "output_paths"):
        item_properties.pop(field)
    item_properties["output_path"]["description"] = (
        "该独立图片任务的 .jpg 或 .png 输出路径。"
        + workspace_path_description("public/assets/generated/design.png")
    )
    properties["prompt"]["description"] += "提示词原样发送给 API，不追加任何内容；批量独立任务使用 images。"
    properties["images"] = {
        "type": "array",
        "minItems": 1,
        "maxItems": 8,
        "description": (
            "1–8 个独立图片任务，由服务端并发执行，结果顺序与输入一致。"
            "每项分别填写 prompt、output_path 及可选的 reference_images、size、model 等；"
            "每项生成一张图，不共享提示词、参考图或其他参数，单项失败不影响其他项。"
            "批量时顶层只能传 images 和可选的 max_concurrency。"
        ),
        "items": {
            "type": "object",
            "properties": item_properties,
            "required": ["prompt", "output_path"],
            "additionalProperties": False,
        },
    }
    properties["max_concurrency"] = {
        "type": "integer", "minimum": 1, "maximum": 5, "default": 3,
        "description": "批量最大并发数；默认 3，最大 5。",
    }
    return properties


def _animation_properties() -> dict:
    properties = _video_properties()
    animation_resolutions = ["720p"] if VIDEO_PROVIDER_CONFIG.name == "beiyan" else ["1080p", "4k"]
    properties["resolution"] = {
        "type": "string",
        "enum": animation_resolutions,
        "default": animation_resolutions[0],
        "description": "当前视频提供方的动画输出分辨率。",
    }
    properties["prompt"]["description"] = (
        "动画主体和循环动作描述；内部自动生成视频并转换为透明 WebP。"
        "提示词必须要求固定镜头、不推近、不裁切，角色全身、武器、衣摆、"
        "动作轨迹和全部特效始终完整位于画面中央约 75% 的安全区域，"
        "四周至少保留约 12% 纯色背景，任何可见内容不得触碰画面边缘。"
    )
    properties["ratio"]["description"] = (
        "支持 21:9、16:9、4:3、1:1、3:4、9:16、adaptive；"
        "其他可解析的 WIDTH:HEIGHT 会自动调整到最近支持比例。"
        "按完整动作轨迹而非只按角色体型选择：待机、受击、格挡和短距离拳脚用 1:1；"
        "横向冲刺、横扫、火焰波、能量弹、远程攻击用 16:9；"
        "跳跃、下落、升龙等纵向动作用 9:16；中等范围通用动作用 4:3。"
        "包含明显横向位移或特效时不得默认使用 1:1。"
    )
    properties["output_path"]["description"] = (
        "输出文件的命名提示；其扩展名会被忽略。最终会在同目录生成同名的 "
        ".webp 动画、.png spritesheet 和 .json 网格信息。"
        f"{workspace_path_description('public/assets/generated/hero-idle.webp')}"
    )
    properties.pop("watermark")
    properties.pop("generate_audio")
    properties.pop("return_last_frame")
    properties.update({
        "frames": {
            "type": "integer",
            "minimum": 1,
            "maximum": 120,
            "description": "可选精确帧数；按所选时段计算后不得低于 15 FPS。",
        },
        "fps": {
            "type": "number",
            "minimum": 15,
            "maximum": 60,
            "default": 18,
        },
        "cell_size": {
            "type": "string",
            "default": "auto",
            "description": (
                "默认 auto，按全帧共同 Alpha 边界生成稳定非方形 frame；"
                "也可指定 512x512 等固定尺寸。"
            ),
        },
        "padding": {
            "type": "integer",
            "minimum": 0,
            "maximum": 128,
            "default": 8,
        },
        "alpha_threshold": {
            "type": "integer",
            "minimum": 1,
            "maximum": 255,
            "default": 16,
        },
        "columns": {"type": "integer", "minimum": 1},
        "start": {"type": "number", "minimum": 0, "default": 0},
        "end": {"type": "number", "minimum": 0},
        "background_color": {
            "type": "string",
            "default": "#FF00FF",
            "description": (
                "生成提示使用的纯色背景，默认品红色 #FF00FF；"
                "逐帧抠图时仍会从画面边缘采样并自动纠正实际色差；"
                "每帧中匹配背景色容差的像素都会强制透明。"
            ),
        },
        "tolerance": {"type": "number", "default": 30},
        "components": {
            "type": "string",
            "enum": ["largest", "all"],
            "default": "largest",
        },
        "anchor": {
            "type": "string",
            "enum": ["bottom", "center"],
            "default": "bottom",
        },
    })
    return properties


def _parallel_animation_properties() -> dict:
    properties = _animation_properties()
    item_properties = _animation_properties()
    properties["prompt"]["description"] = (
        "单动画模式的主体和循环动作描述；批量并发时改用 animations。"
    )
    properties["animations"] = {
        "type": "array",
        "minItems": 2,
        "maxItems": 4,
        "description": (
            "批量并发模式。每项独立生成视频并转换为透明 WebP，"
            "结果顺序与输入一致；不能与顶层单动画参数混用。"
        ),
        "items": {
            "type": "object",
            "properties": item_properties,
            "required": ["prompt", "output_path"],
            "additionalProperties": False,
        },
    }
    properties["max_concurrency"] = {
        "type": "integer",
        "minimum": 1,
        "maximum": 3,
        "default": 2,
        "description": "批量动画模式最大并发数；默认 2，最大 3。",
    }
    return properties


def _video_properties() -> dict:
    return {
        "prompt": {
            "type": "string",
            "description": "视频内容与运动描述。",
        },
        "reference_image": {
            "type": "string",
            "description": (
                "可选首帧图。支持 workspace 内相对路径、HTTP URL 或 data URL；"
                "如果是 WebP，MCP 只提取其第 1 帧作为单张静态首帧图。"
            ),
        },
        "model": {
            "type": "string",
            "enum": list(VIDEO_MODELS),
            "default": "seedance-2.0",
            "description": "按当前视频提供方列出的模型选择。",
        },
        "output_path": {
            "type": "string",
            "description": (
                f"{workspace_path_description('public/assets/generated/demo.mp4')}"
                "下载后的视频路径，"
                "必须使用 .mp4 扩展名。"
            ),
        },
        "ratio": {
            "type": "string",
            "default": "1:1",
            "description": (
                "支持 21:9、16:9、4:3、1:1、3:4、9:16、adaptive；"
                "其他可解析的 WIDTH:HEIGHT 会自动调整到最近支持比例。"
            ),
        },
        "duration": {
            "type": "number",
            "default": 5,
            "description": (
                "支持 4–15 秒或 -1 智能时长；其他数值会四舍五入并调整到最近合法值。"
            ),
        },
        "resolution": {
            "type": "string",
            "default": "720p",
            "description": (
                f"当前提供方支持 {', '.join(VIDEO_RESOLUTIONS)}。"
                "其他可解析档位会调整到当前模型最接近的合法分辨率。"
            ),
        },
        "seed": {"type": "integer"},
        "watermark": {"type": "boolean", "default": False},
        "generate_audio": {"type": "boolean", "default": True},
        "return_last_frame": {"type": "boolean", "default": False},
    }


TOOLS = [
    {
        "name": "gen_image",
        "description": (
            "使用 Seedream 生成完整游戏 UI 设计图、普通图片或游戏场景背景；"
            "用户 prompt 原样发送给 API，不追加文字、背景色或风格等任何提示词，不执行抠图；"
            "多个独立任务传 images 数组（1–8 项），服务端并发执行，每项独立请求 API；"
            "批量时顶层只能传 images 和 max_concurrency，默认并发 3、最大 5。"
            "参考图直接传路径，无需智能体先用 read 读取。"
            "纯背景需求请在 prompt 中明确无 UI/文字。max_images 大于 1 时使用 API 组图模式，"
            "并且必须用 output_paths 为每张图指定独立路径。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": _parallel_image_properties(),
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "gen_spritesheet",
        "description": (
            "使用与 gen_video 相同的 Seedance 输入生成视频，再自动切帧、逐帧抠图，"
            "最终同时返回透明 WebP 和 spritesheet PNG/网格信息，以兼容不支持动画 "
            "WebP 的运行时。单动画可传 prompt/output_path；"
            "多个独立动画应传 animations 数组，由 MCP 服务端真正并发生成。"
            "必须根据完整动作方向选择 ratio，并在 prompt 中明确固定镜头、完整主体与"
            "特效、安全边距和禁止触边；构图校验失败会返回自然语言原因，不会自动重试。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": _parallel_animation_properties(),
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "gen_video",
        "description": (
            "使用 Seedance 文生视频或以参考图作为首帧生成视频，等待任务完成后"
            "下载 MP4；火山路由支持参考音频。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                **_video_properties(),
                "reference_audios": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 3,
                    "items": {"type": "string", "minLength": 1},
                    "description": (
                        "仅火山路由支持 Seedance 2.0 参考音频，支持 workspace 内 MP3/WAV 文件、"
                        "公网 URL、音频 data URL 或素材 ID。必须配合 reference_image，"
                        "此时图片用作多模态参考图。单段 2–15 秒，合计最多 15 秒。"
                        "按数组顺序在 prompt 里指定音频与人物的对应关系。"
                    ),
                },
            },
            "required": ["prompt", "output_path"],
            "additionalProperties": False,
        },
    },
]


_AUDIO_PATH_HINT = (
    "扩展名决定格式：.mp3 / .wav / .pcm / .ogg。"
    + workspace_path_description("public/assets/audio/scene1.mp3")
)
_RATE = {"type": "integer", "minimum": -50, "maximum": 100, "default": 0}

SPEECH_TOOLS = [
    {
        "name": "gen_audio",
        "description": (
            "使用豆包音频生成模型 seed-audio-1.0，一条 prompt 端到端生成对白、音效、"
            "背景音乐与环境声混合的完整音频，单次最长 120 秒，无需后期混音。"
            "也可生成纯配乐，在 prompt 中写明时长、乐器、节奏和无人声。场景音频的 prompt 先交代场景与角色（性别、年龄、口音、音色），再按时间顺序描述声音；"
            "台词用引号括起，并写明语气。可用 reference_audios（≤3 段，各 ≤30 秒）或 speaker "
            "锁定音色，在 prompt 中用 @音频1、@音频2 引用；也可传 1 张 reference_image 按画面生成，"
            "图片不能与音频/音色参考混用。纯旁白/单句配音优先用 gen_tts。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {"type": "string", "maxLength": 3000,
                           "description": "声音描述 + 台词，最多 3000 字符。"},
                "output_path": {"type": "string", "description": _AUDIO_PATH_HINT},
                "reference_audios": {
                    "type": "array", "maxItems": 3, "items": {"type": "string"},
                    "description": "参考音频：workspace 相对路径（wav/mp3，≤10MB）、HTTP URL 或 data URL。",
                },
                "speaker": {"type": "string",
                            "description": "可选；豆包语音合成 2.0 音色 ID 或复刻音色 ID，作为一个音色参考。"},
                "reference_image": {"type": "string",
                                    "description": "可选；参考图片（jpeg/png/webp，≤10MB），按画面生成声音。"},
                "speech_rate": {**_RATE, "description": "语速，-50=0.5 倍，100=2 倍。"},
                "loudness_rate": {**_RATE, "description": "音量，-50=0.5 倍，100=2 倍。"},
                "pitch_rate": {"type": "integer", "minimum": -12, "maximum": 12, "default": 0},
                "sample_rate": {"type": "integer", "description": "可选采样率，默认按格式自动选择。"},
                "enable_subtitle": {"type": "boolean", "default": False,
                                    "description": "返回句级和字级时间戳。"},
            },
            "required": ["prompt", "output_path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "gen_tts",
        "description": (
            "使用豆包语音合成大模型 2.0（seed-tts-2.0）把文本转成语音，用于旁白和角色台词。"
            "speaker 为音色 ID（默认 zh_female_vv_uranus_bigtts，完整列表见豆包语音控制台音色库）；"
            "复刻音色（S_ 开头）自动走 seed-icl-2.0。emotion_instruction 可用一句话指定语气，"
            "例如“用特别痛心的语气说”。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "要合成的文本。"},
                "output_path": {"type": "string", "description": _AUDIO_PATH_HINT},
                "speaker": {"type": "string", "default": "zh_female_vv_uranus_bigtts"},
                "emotion_instruction": {"type": "string",
                                        "description": "可选；语气/情绪指令，仅 2.0 音色支持，不计费。"},
                "language": {"type": "string",
                             "description": "可选；指定朗读语种，例如 zh-cn、en、ja。"},
                "speech_rate": {**_RATE, "description": "语速，-50=0.5 倍，100=2 倍。"},
                "loudness_rate": {**_RATE, "description": "音量，-50=0.5 倍，100=2 倍。"},
                "sample_rate": {"type": "integer", "default": 24000,
                                "enum": [8000, 16000, 22050, 24000, 32000, 44100, 48000]},
                "silence_duration": {"type": "integer", "minimum": 0, "maximum": 30000,
                                     "description": "句末追加静音毫秒数。"},
                "enable_subtitle": {"type": "boolean", "default": False,
                                    "description": "返回字级时间戳（仅中英文）。"},
            },
            "required": ["text", "output_path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "asr",
        "description": (
            "使用豆包大模型录音文件极速版识别，把音频转成文字，同步返回全文和分句时间戳（毫秒）。"
            "支持 WAV / MP3 / OGG OPUS，最长 2 小时、≤100MB。给出 output_path 时写入文件："
            ".srt 为字幕，.txt 为纯文本，.json 为完整结果。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "audio": {"type": "string",
                          "description": "音频：workspace 相对路径、HTTP URL 或 data URL。"},
                "output_path": {"type": "string",
                                "description": "可选；.srt / .txt / .json。"
                                + workspace_path_description("public/assets/audio/scene1.srt")},
                "enable_speaker_info": {"type": "boolean", "default": False,
                                        "description": "多人对话时区分说话人。"},
                "hotwords": {"type": "array", "items": {"type": "string"}, "maxItems": 100,
                             "description": "可选热词，例如角色名、专有名词。"},
                "enable_itn": {"type": "boolean", "default": True,
                               "description": "数字等文本规整。"},
                "enable_punc": {"type": "boolean", "default": True},
            },
            "required": ["audio"],
            "additionalProperties": False,
        },
    },
]

TOOLS.extend(SPEECH_TOOLS)


for tool in TOOLS:
    config = TOOL_PROVIDER_CONFIGS[tool["name"]]
    if config.name == "beiyan" and tool in SPEECH_TOOLS:
        route = f"北研接口尚未实现。设置 {config.variable}=volcengine 后可调用。"
    else:
        route = f"当前提供方：{config.name}（{config.variable}）。"
    tool["description"] = route + tool["description"]
