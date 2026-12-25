# 连续剧的分集制作

每部剧有一个共享素材库，每集各用一个 FilmStudio 工程。共享库只放选用的人物图、试音、场景、道具及其连戏说明。剧本、分镜、生成任务、配乐和交付文件留在各自的集里。在分集画布左上角点击工程名，可以切换同一部剧的各集和素材库。

| 《风里的香》工程 | 使用范围 |
| --- | --- |
| `wind-sand-oil-library` | 查找、维护跨集素材 |
| `wind-sand-oil-ep01` | 第一集 |
| `wind-sand-oil-ep02` | 第二集 |
| `wind-sand-oil-ep03` | 第三集 |
| `wind-sand-oil-ep04` | 第四集《先结他的》 |
| `wind-sand-oil` | 合并前的历史工程，保留查档 |

## 《风里的香》系列片头

从第四集起，沿用第三集巷口原声版的片头节奏。制作后续各集时先对照[系列片头规范](../../projects/wind-sand-oil/第一季/系列片头/风里的香-系列片头规范.md)和[片头模板](../../projects/wind-sand-oil/第一季/系列片头/片头模板.json)。模板中的镜号、音色、集次与环境声为第四集实例，新集按本集内容替换。

按每秒 24 帧，从第 0 帧起算。前 18 帧亮线索，再用 66 帧给人物冲突和反应，留住答案。第 84 帧起只放原剧题字和本集集次，片名共 35 帧。片名下先听到下一场的环境声。第 119 帧进入正片，正片不重复插卡。对白原速。交付前核对悬念在正片的兑现处、片名出入点和声音衔接。

## 在画布中工作

打开本集，智能体先用 `canvas_episode_context` 读目录和「本集概要」的前 800 字。制作时只展开所选节点或分镜组。局部读取会返回本组对白、引用的共享素材以及本集独有的参考文件。每项素材的 `continuity` 只写跨集稳定的特点，最多带入 180 字。短期变化记在本集概要里。

需要加入新角色时，智能体先用 `canvas_search_shared` 按名称或 ID 查同剧素材。确认本集需要谁，再用 `canvas_import_shared` 导入明确的素材 ID，建引用卡。已引入的同版素材不会重复添加。选定镜头后按具体版本核对提示词和文件。

例如，第二集写完“啥一半？”就停。第三集的概要记录巷口、车钥匙、完整白馍和约好的时间，第三集剧本负责回答。两集之间只传必要的动作和物件。

## 给智能体的上下文

从仓库根目录运行命令。工具读取 FilmStudio 的 `config.json` 中的 `projectsDir`，默认目录为 `src/FilmStudio/projects`。

1. 进组时先读单集目录。默认只列根组、已引入的素材、剧本和交付节点摘要。
2. 改稿时指定剧本 ID。需要前情时，只将上一集的收尾动作、本集的开场状态和未解问题简述在本集文档里。
3. 写镜头提示词前逐镜走戏。先读相应分镜组，缺少接戏依据时按 ID 补读本集相邻切口和相关伏笔。每次交接只给执行者需要的文件、台词和进出镜状态。镜头中使用的图、音和道具通过本集节点 ID 引用。

```sh
node src/FilmStudio/series.js context wind-sand-oil-ep02
node src/FilmStudio/series.js context wind-sand-oil-ep02 ep2-script
node src/FilmStudio/series.js context wind-sand-oil-ep02 ep2-part2
```

`context` 输出 JSON，可在工程 ID 后列出多个组或节点 ID。选中组时，输出组内节点、所选文本正文和直接关联的共享素材。不会展开素材背后的生成任务、版本历史、其他集的剧本或媒体文件内容。

## 建集和补充素材

下面以第四集为例。先查库，再选本集需要的贺川、陶子和送油车。后续出现油瓶时再引入它。

```sh
node src/FilmStudio/series.js context wind-sand-oil-library
node src/FilmStudio/series.js create wind-sand-oil 4 '第四集暂定名' lead he vh tao vt bike
node src/FilmStudio/series.js add wind-sand-oil-ep04 oil
node src/FilmStudio/series.js check wind-sand-oil-ep04
```

- `create` 接受系列 ID、正整数集号、集名和可选素材 ID。省略素材 ID 可建空集。已存在的工程不会被覆盖。
- `add` 接受单集工程 ID 和一个或多个库内素材 ID。同一版本重复添加会跳过。同名或版本冲突会终止整批操作。
- `check` 检查分组关系、引用卡、提示词引用、所有版本的本地文件和共享素材校验值。若库有新版，会提示旧集继续使用已锁定的版本。若本集文件损坏或引用丢失，命令会以非零状态退出。

提交画布改动后再运行写入命令，完成后在 FilmStudio 中重新载入该工程。命令只改目标工程，新增节点使用 FilmStudio 的自动布局。

## 建立新系列和归集定稿

```sh
node src/FilmStudio/series.js init demo '示例剧'
node src/FilmStudio/series.js publish demo original-project lead voice
node src/FilmStudio/series.js create demo 1 '初见' lead voice
node src/FilmStudio/series.js publish demo demo-ep01 market
node src/FilmStudio/series.js check demo-library
```

`publish` 接受系列 ID、来源工程 ID、已选定的原始素材节点 ID。把示例中的工程和素材 ID 换成实际名称。来源可以是原有独立工程或同一系列的单集。仅归集当前选用的图片、音频或视频，需要使用工程内的本地文件。外部路径、符号链接和引用卡会被拒绝。要同时保留两套造型，可另建有独立 ID 的素材节点后归集。

## 版本和文件位置

- 工程的 `series` 记录系列 ID、类型、集号和库工程 ID。库的集号为 0。每集的素材卡保留库内 ID，`sharedAsset` 记录来源库、素材 ID、库版本号和 SHA-256。库中通过 `publish` 归集的素材用 `origin` 记录原始工程和版本。
- 新引入的文件在目标工程的 `assets/shared/`。已迁移的镜头保留原有相对路径。支持写时复制的文件系统会尽量复用底层数据块，其他文件系统会复制文件。每集都能独立读取素材，编辑本集不会写穿原版。
- 共享库改版后，后续新集可选用新版本。旧集不会自动换脸或换声。已用过的库节点保留原 ID，避免删除后失去来源依据。
