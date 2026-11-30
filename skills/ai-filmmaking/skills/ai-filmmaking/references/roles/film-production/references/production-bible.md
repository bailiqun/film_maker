# 制作圣经

一部片一个文件夹。每个角色读全部，只写自己那一节。文件夹用暂定片名的拼音或英文 kebab-case 命名。

```
<film-title>/
├── brief.md                     # 制片人
├── log.md                       # 制片人：决策、意见、循环、确认
├── 01-script/                   # 编剧
│   ├── premise.md               # 考虑过的 logline、选定的一条、戏剧问题
│   ├── characters.md            # 想要、需要、伤口／谎言、反差、语料库
│   ├── beat-sheet.md            # 带价值转折和时码的节拍
│   ├── spine.md                 # 五句因果链
│   ├── scene-cards.md           # 每场一张场卡
│   ├── screenplay.fountain      # 剧本正文，Fountain 格式
│   ├── doctor-report-vN.md      # 来自 script-doctor agent，每轮一份
│   └── revision-notes.md        # 编剧对每条意见的回应：已改 / 不改 + 原因
├── 02-direction/                # 导演
│   ├── vision.md                # 导演阐述、视点、这部片的规则
│   ├── scene-breakdown.md       # 每场：幕、戏剧任务、转折、观众知道什么
│   ├── segments.md              # 每段一张带时码的卡，内含若干镜头
│   ├── shot-list.yaml           # 段与嵌套镜头（结构见下）
│   ├── performance.md           # 每个人物每个节拍：目标、动作、行为
│   ├── art-bible.md             # 世界、色调、光线、服装、道具、母题、风格锚点
│   ├── character-cards.md       # 每个人物一张卡，提示词里逐字复用
├── 02b-assets/                  # 导演决定，ai-video-production 制作；任何一段开拍前锁定
│   ├── style-keyframe/
│   ├── characters-main/         # 每个主角：可复用三视图
│   ├── characters-supporting/   # 每个反复出现的配角：可复用三视图
│   ├── props/                   # 关键道具参考，必要时加其他状态
│   ├── scenes-tests/            # 可选的测试，针对某个视觉问题
│   ├── scenes-final/            # 每个关键场景一张基础宽景参考
│   └── anchors/                 # 连续性问题用的可选空间锚点
│   └── feasibility-responses.md # 制作方标记问题后的重新设计
├── 03-sound/                    # 声音设计
│   ├── sound-script.md          # 每镜头：台词、表演指导、音效、环境、音乐、沉默
│   ├── voice-casting.md         # 每个角色的音色规格
│   └── music-brief.md
├── 04-animatic/                 # 导演 + 声音设计
│   ├── frames/                  # 可选，复用参考或草图
│   ├── timing.md                # 镜头时长、总时长
│   └── animatic-notes.md
├── 05-production/               # AI 制作
│   ├── model-profile.md         # 选定模型擅长什么、不擅长什么
│   ├── feasibility-flags.md
│   ├── prompts/                 # 每段一个文件（多镜头、带时码）
│   └── takes-log.md             # 每次生成：镜头、第几次、结论、原因
├── 06-edit/                     # 剪辑
│   ├── edl.md                   # 剪辑决策表
│   ├── mix-notes.md
│   └── cut-vN/                  # 导出的剪辑版本
└── 07-review/
    ├── viewer-report-vN.md      # 来自 first-time-viewer agent
    └── intent-vs-reception.md   # 制片人的对比
```

## brief.md

```markdown
# 简报
- 暂定片名：
- 目标时长：（≤ 3:00）
- 观众与平台：（如电影节、竖屏社交、作品集）
- 画幅：
- 调性／类型：
- 对白语言：
- 必须包含／必须避免：
- 目标视频模型、配音工具、音乐来源：
- 生成预算（大致 take 数）：
- 修改上限（如与默认不同）：
- 需要的人工确认：立意、剧本、试拍、终剪（动态分镜只在需要时）
```

## shot-list.yaml 结构

段是生成单位，镜头在段里面。

```yaml
- segment: 3                       # 段 3
  title: "小二撤退"
  act: 2                           # 1 掉进去 / 2 恐惧挣扎 / 3 爬出来
  timecode: "00:25.0-00:35.0"      # 在片中的位置
  duration_s: 10                   # = 一次生成调用，在模型上限内
  dramatic_job: "关羽想发作，刘备压住；价值：怒 → 忍"
  anchor: ["anchors/seg3-overhead.png", "anchors/seg3-side.png"]
  start_state: "张飞跪香案前；刘备扶关羽上臂；关羽面对刘备"
  end_state: "关羽走向香案；45° 俯拍全景作为段 4 锚点"
  assets: [char-liubei, char-guanyu, char-zhangfei, prop-statue-open, scene-peach-final]
  feasibility: green               # 由 ai-video-production 标注
  status: planned
  shots:
    - id: S03-01
      tc: "00:00.0-00:02.0"        # 在段内的时间
      size: MCU                    # ECU、CU、MCU、MS、MWS、WS、EWS、insert
      angle: OTS                   # 平视、仰、俯、顶拍、主观、过肩
      setup: "过关羽肩拍刘备"
      movement: locked
      purpose: "刘备的劝，观众站在关羽身后感受压力"
      performance: "凑近，抬眼，手压稳上臂；说到“吉时”轻点头"
      dialogue: "刘备：二弟，吉时已到……"
      sound: "低声，近距离"
    - id: S03-02
      tc: "00:02.0-00:03.2"
      size: CU
      angle: eye-level
      setup: "关羽单人"
      movement: locked
      purpose: "怒气未消，视线引向张飞"
      performance: "眉头不松，目光移向张飞，头只跟过去一点"
      dialogue: "刘备（画外，接）：莫误了……"
```

节奏检查（在导演关卡之前跑）：`sum(shots) / runtime` 必须落在 `../../film-directing/references/segment-design.md` 给定的类型区间内。

## log.md 条目格式

```markdown
## 2026-11-24 — 关卡：剧本锁定 — 通过（人工确认：是）
- 医生第 3 轮评分：平均 4.1，无单项低于 3
- 带走的未决意见：“结尾那句可能太直白” → 导演在动态分镜里试一版无台词的

## 循环 #2 — 观众漏掉了反转
- 症状：观众报告说“我以为信是她姐姐写的”
- 诊断：S01-04 里的埋点景别太宽，读不出来
- 负责人：film-directing（镜头 S01-04 → 插入特写）
- 计数：观众测试后 film-directing 回炉：1 / 1
```
