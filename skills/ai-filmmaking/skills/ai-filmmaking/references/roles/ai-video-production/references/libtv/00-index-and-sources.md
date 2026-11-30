# LibTV 实地手册——索引、方法与来源登记

调研日期：2026-11-24。范围：在 LibTV（哩布哩布的图层式视频平台 liblib.tv）上做片的创作者公开发布的作品、提示词和工作流，外加少量明确标注的跨平台旁证。

## 文件

| 文件 | 内容 |
|---|---|
| `01-case-studies.md` | 代表性作品与创作者方法，跨类型比较 |
| `02-prompt-patterns.md` | 可复用的提示词模式，附标注示例和它为什么有效 |
| `03-production-methods.md` | 画布工作流：资产先行、九宫格、首尾帧、拆片、预演、确认 |
| `04-style-playbooks.md` | 分风格的技法（国风纸材质、志怪、写实剧情、王家卫、是枝裕和、竖屏奇幻、奇观 CG、产品／TVC、MV） |
| `05-directing-principles.md` | 从案例里提炼的原则，对应到我们的 skill |
| `06-templates.md` | 实用模板（T1–T8 为我们重建，D 级；T9–T10 来自桃园画布，结构为 A 级） |
| `08-cross-case-study.md` | 六个精选画布横向比较（《一路往南走》《回西井》《芒耀之夜》《有妖请上报》《归灯夜》《桃园四结义》）：故事、资产、镜头、提示词解剖 |
| `07-case-taoyuan.md` | 《桃园四结义》画布（327 个节点）完整拆解：剧本迭代、角色卡、空间锚点帧、七段式视频提示词、表演写法、声音 |

## 证据等级（适用于每一条提示词和每一个说法）

| 等级 | 含义 | 怎么用 |
|---|---|---|
| **A —— 创作者一手** | 由创作者本人在自己的帖子／文章／画布里发布 | 当作那件作品的事实基准 |
| **B —— 第三方引用的创作者提示词** | 具名创作者的提示词或方法，被访谈或报道引用 | 可靠但是二手；可能被删节 |
| **C —— 教程／评测者提示词** | 教程作者或产品测试者的原文提示词，不绑定知名作品 | 反映正在用的实践，不证明质量 |
| **D —— 重建** | 我们根据 A–C 里观察到的模式写的 | 是一个待验证的假设，绝不要当作创作者的提示词引用 |

**版权处理：** 这里只引用创作者提示词的短句；全文留在来源链接。转述的结构会明确标注。

**互动量和获奖数据** 只按具名来源的报道给出，并带时间语境。没有独立核实，而且有几个来源互相矛盾（矛盾处已注明）。很多来源是关于 LibTV 的宣传文章；请相应加权。

## 未能核实的部分

- LibTV 自己的精选作品库（创作精选）列出作品和创作者，但抓取时公开页面没有暴露提示词或工作流链接。在那里看到的标题包括《镜屋 HOUSE OF MIRRORS》、王者无界剧场条目、《长城之下》、《CYBER ECHO｜赛博回响》等——留给已登录的人做 A 级分析。
- 《起风之时》（陈困困）据报道在 LibTV 上开源，但它的画布无法访问。
- 《脚步》（与野山坡共创）有报道的传播数据，但没有公开方法。
- 没有找到任何知名 LibTV 作品的 A 级完整提示词。最强的提示词证据是 B 级（《牡丹记》）和 C 级（教程）。

## 来源登记

| # | 来源 | 用于 | 等级 |
|---|---|---|---|
| S1 | [36Kr/深氪 经投资界：中专生拍出破亿爆款…](https://news.pedaily.cn/202607/566611.shtml) | 《牡丹记》提示词结构、关键帧方法、时间线 | B |
| S2 | [网易：中专生拍出破亿爆款…（同一报道）](https://www.163.com/dy/article/L1VR6UVF05118DFD.html) | 《牡丹记》美术方向来源（宣纸材质）、成本 | B |
| S3 | [刘雨晴作品集：牡丹记](https://liuyuqing19990831.github.io/works.html) | 《牡丹记》梗概、获奖 | A |
| S4 | [短剧自习室：3个人，7000块…](https://duanju007.com/post/26146) | 《阿黄》团队分工与成本；《牡丹记》团队分工 | B |
| S5 | [澎湃：一个月合作300家短剧公司…](https://m.thepaper.cn/newsDetail_forward_33229819) | 平台功能、作品列表、报道数据 | C（宣传） |
| S6 | [澎湃：菲菲飞 专访](https://m.thepaper.cn/newsDetail_forward_33803822) | 菲菲飞的编剧与人物原则；第二季在小云雀上制作 | B |
| S7 | [新浪：被裁掉的女孩](https://ent.sina.cn/2026-08-04/detail-inimcatr5815900.d.html) | 团队结构、"AIGC角色造型师"、单集周期 | B |
| S8 | [南都：被裁掉的女孩爆火背后](https://m.mp.oeeee.com/a/BAAFRD0000202607311636196.html) | 生成之前先做视觉开发 | B |
| S9 | [新京报：非妖哉 / 不吃榨菜](https://www.bjnews.com.cn/detail/1788235554169732.html) | 构图、空间分层、慢运镜、成本 | B |
| S10 | [腾讯新闻/AIGC新知：实测LibTV Skill](https://news.qq.com/rain/a/20260714A09O9600) | 王家卫／是枝裕和／狼人 Skill 测试；自定义 Skill 规则 | C |
| S11 | [格隆汇：1小时…LibTV1.5…科幻大片](https://m.gelonghui.com/p/6803296) | 身份卡、锚点、3D-BOX 预演 | C |
| S12 | [网易：LibTV上新 seedance2.0](https://www.163.com/dy/article/KPGE0ACG0556KT58.html) | 剧本转分镜教程；"每段不加 BGM"提示 | C |
| S13 | [知乎：在LibTV上把Seedance 2.0玩疯了（John 的提示词）](https://zhuanlan.zhihu.com/p/2023127072881550861) | 奇观奇幻 CG 多镜头提示词（仅见搜索摘要） | C |
| S14 | [腾讯新闻/蔚公子说AI：12大实战玩法](https://news.qq.com/rain/a/20260403A0826600) | 11 个类型案例（宠物、喜剧、动作、新闻、辩论、产品） | C |
| S15 | [知乎：Seedance 2.0 提示词官方指南（转载）](https://zhuanlan.zhihu.com/p/2050274027709768829) | 时间线式镜头结构（仅见搜索摘要） | C |
| S16 | [新浪科技：LibTV 0积分…](https://finance.sina.com.cn/tech/roll/2026-10-29/doc-iniwwaxc8942211.shtml) | 复用公开画布；MV 歌词分段法 | C |
| S17 | [澎湃：LibTV Agent 一句话出成片](https://m.thepaper.cn/newsDetail_forward_33604553) | Skill Hub 领域；60 秒拆成 4×15 秒 | C |
| S18 | [智源社区：视频 Agent 其实是一张明牌](https://hub.baai.ac.cn/view/56358) | Skill 设计哲学（抬高下限／抬高上限） | C |
| S19 | [钛媒体：LibTV Skill 测试](https://www.tmtpost.com/8064076.html) | 韦斯·安德森 Skill 产出；自动 BGM | C |
| S20 | [塔猴：LibTV完全使用教程手册](https://www.tahou.com/article/201152834749168645) | 三视图设置技巧；9/25 宫格 | C |
| S21 | [skills.volces.com 的 libtv-skills 列表](https://skillselion.com/skills/skills.volces.com/libtv-skills) / [libtv-advanced](https://www.skills.sh/carollili/libtv-advanced/libtv-advanced) | 规则：把意图原样传给 LibTV agent | C |
| S22 | 抖音教程文字稿：[TVC](https://www.douyin.com/shipin/7639572301503137844)、[服装](https://www.douyin.com/shipin/7644744470101346354)、[去油帧](https://www.douyin.com/shipin/7638792616557152256) | 参考视频拆解、服装工作流、瑕疵修复 | C |
| S23 | [文学城（转载）：被裁掉的女孩 播放量2亿](https://www.wenxuecity.com/news/2026/08/04/126731580.html) | 方桃子的皮肤质感、雀斑、痣 | B |
| S24 | [腾讯新闻：我手搓了一个Seedance 2.0分镜Skill](https://news.qq.com/rain/a/20260210A02M0G00) | 水墨与时尚片分镜示例（跨平台） | C |
| A2 | LibTV 精选画布"查看制作过程"：《一路往南走》（阿飞AI）、《回西井》第一集（HP天理）、《芒耀之夜》TVC（油条）、《有妖请上报》（茶壶方方OwO）、《归灯夜》（kiki）；2026-11-25 读取 | 完整生成记录 | A |
| A1 | 《桃园四结义》LibTV 画布（用户提供的副本，作者未知），2026-11-25 读取 | 完整生成记录 | A |
| X1 | [中新网：北影节 AI 创作者（刘驰）](https://www.chinanews.com.cn/cj/2026/04-30/10614096.shtml) | *跨平台（可灵）*：用身体行为代替情绪词 | B |
| X2 | [数英：对话B站AI获奖创作者（邵凡）](https://www.digitaling.com/articles/1498328.html) | *跨平台*：情绪词要收着写 | B |
