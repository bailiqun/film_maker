# Movie MCP

本地图片、视频和语音生成服务。以下命令在 movie 根目录执行，使用 Python 3.10 或更新版本。

```sh
python3 -m venv .runtime/mcp/.venv
.runtime/mcp/.venv/bin/python -m pip install -r src/mcp/requirements.txt
PYTHONPATH=src .runtime/mcp/.venv/bin/python -m mcp
```

服务默认监听 `127.0.0.1:6667`。`/health` 可查看运行状态和当前路由，MCP 地址是 `/mcp`。可用 `--port` 指定其他端口。

要让局域网内的设备访问，使用以下命令启动，客户端连接 `http://<服务器局域网IP>:6667/mcp`。

```sh
PYTHONPATH=src .runtime/mcp/.venv/bin/python -m mcp --host 0.0.0.0
```

首次配置时，把 `src/mcp/.env.example` 复制为 `src/mcp/.env`，填好凭证并重启服务。每项独立选择 `beiyan` 或 `volcengine`，省略时默认 `beiyan`。

| MCP 工具 | 环境变量 |
| --- | --- |
| 图片 `gen_image` | `MOVIE_MCP_IMAGE_PROVIDER` |
| 视频 `gen_video` 和精灵图 `gen_spritesheet` | `MOVIE_MCP_VIDEO_PROVIDER` |
| 音频生成 `gen_audio` | `MOVIE_MCP_AUDIO_PROVIDER` |
| 语音合成 `gen_tts` | `MOVIE_MCP_TTS_PROVIDER` |
| 语音识别 `asr` | `MOVIE_MCP_ASR_PROVIDER` |

北研使用 `MIGU_BASE_URL`、`MIGU_APP_ID`、`MIGU_APP_SECRET` 和 `MIGU_UID`。火山方舟图片及视频使用 `ARK_API_KEY`。豆包音频生成、TTS 和 ASR 优先使用豆包语音控制台的 `VOLC_SPEECH_API_KEY`，省略时使用 `ARK_API_KEY`，凭证须具备对应接口权限。北研的音频生成、TTS、ASR 以及带参考音频的视频会返回明确的 MCP 工具错误。要使用这些功能，将对应路由设为 `volcengine` 并重启。

火山图片路由可用 `gen_image` 的 `model: "seedream-5.5"`（也接受 `doubao-seedream-5-5-261028`）。原生透明图片可指定 `background: "transparent"`、`output_format: "png"` 和以 `.png` 结尾的 `output_path`。纯器乐背景音乐可通过 `gen_audio` 请求，在提示词中说明时长、乐器和无人声。

工具直接接收请求，输入和输出都使用 `.runtime/mcp/workspace` 内的路径。每次生成的临时文件存放在独立目录，日志和用量记录保存在 `.runtime/mcp` 下。动画分帧需要系统提供 `ffmpeg` 和 `ffprobe`。

生成结果中的 `path` 可作为后续 MCP 工具的输入。`download_url` 优先保留上游返回的原始文件 URL（含签名参数，有效期由上游决定）。对于只有文件内容的响应和本地制作的动画，服务按本次 MCP 请求的协议、主机和端口返回下载链接。精灵图和网格数据分别使用 `spritesheet_download_url` 和 `grid_info_download_url`。
