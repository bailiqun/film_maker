# FilmStudio：本地无限画布

一个工程 = `projects/<工程id>/` 一个文件夹：
- `project.json`：所有节点、引用关系、生成条件、版本记录（唯一的真相来源）
- `docs/`：剧本、角色卡、分镜等文本（在画布里改完点「保存到文件」直接写回）
- `assets/uploads/`：拖进画布的素材；`assets/gen/`：生成的图片和视频，按 `节点id-v版本号` 命名

## 启动
双击 `start.command`，或在终端运行 `node server.js`，然后打开 http://localhost:5179 。当前配置使用 5179，端口可在 `config.json` 中调整。
需要 Node 18 或更高版本，不需要 npm install。

## 让 Claude 实时写画布（MCP）
在 Claude 桌面版的配置文件 `claude_desktop_config.json` 的 `mcpServers` 里加一项（路径改成你解压的位置），然后重启桌面版：
```json
"filmstudio": {
  "command": "node",
  "args": ["/Users/bailiqun/Work/FilmStudio/server.js", "--mcp"]
}
```
桌面版会自动启动画布服务，不用再双击 `start.command`。Claude 会多出 11 个 `canvas_*` 工具：建工程、写文档、建节点、连线、生成、收文件、写日志、读你的修改。
画布右上角的时钟按钮可以打开完整的过程日志：Claude 和你的每一步操作都记在里面。

## 用内置 MCP 生成

画布默认连接 `http://127.0.0.1:6667/mcp`，生成服务由 movie 自己启动。
首次配置和启动步骤见 [Movie MCP](../mcp/README.md)。画布通过固定的
`.runtime/mcp/workspace` 传入参考素材并接收结果，随后把生成文件收入
工程的 `assets/gen/` 作为新版本。

## 节点格式（给 Claude / 脚本写入用）
```json
{
  "id": "A1", "kind": "text|image|video|audio|group", "title": "…", "x": 0, "y": 0,
  "status": "draft|review|approved|rejected", "tags": [],
  "file": "assets/gen/A1-v2.png",
  "text": "（没有 file 的文本节点用这个）",
  "gen": { "tool": "image|video|", "model": "", "prompt": "…", "params": { "size": "2560x1440" } },
  "refs": [ { "id": "artbible", "role": "美术" } ],
  "versions": [ { "v": 1, "file": "…", "prompt": "…", "model": "…", "time": "…", "source": "mymcp:image" } ],
  "notes": "审片意见"
}
```
`refs` 记录这个节点引用了谁，画布上的连线就是从它画出来的。分组节点另有 `w`、`h` 两个字段。
外部程序改了 `project.json` 后，画布通过每两秒一次的轮询同步。新增和更新的节点会短暂高亮，点击右上角提示可以逐个定位。如果本地也有尚未保存的改动，画布会提示处理冲突。

右击画布空白处，可以在光标位置添加节点，或选择「按生成分组整理」重排画布。整理恢复生成时记录的位置、尺寸和间距，可在同一菜单撤销上次整理，也可按 Ctrl/Cmd + Z。MCP 创建节点时，省略坐标会在指定分组内向下追加，省略分组则按节点类型归类。
