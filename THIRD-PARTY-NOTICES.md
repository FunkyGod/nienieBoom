# 第三方声明 · THIRD-PARTY NOTICES

本项目 nienieBoom「电子捏捏」是 **二次开发（二开）作品**，在前人开源成果基础上修改、扩展而来。我们在此明确致谢并保留全部原有版权声明。

## 1. 上游项目：online-squishy-model「电子捏捏」

- 仓库：https://github.com/yangtianxu920-arch/online-squishy-model
- 许可证：MIT License，Copyright (c) 2026 Tianxu Yang
- 许可全文见本目录 `LICENSE`（即 `game/LICENSE`，保留原版权声明）
- 使用方式：以该项目 `index.html` / `sounds.js` 为基线，进行深度二次开发
- 本项目所做的修改/新增（均为在 MIT 许可下的修改与衍生）：
  - 面向移动端的交互与性能适配（本地化 three.js、触控/safe-area、细分与贴图尺寸约束）
  - 新增治愈系列捏捏（小熊、麻薯团子、小鳄梨、荷包蛋、汤圆）及 34 只捏捏图鉴校准
  - 扩展六档手感（新增记忆棉、麻薯、气球皮）、软体求解器抽离为 ES module
  - 互动特效（粒子迸发、挤压波纹、彩带庆祝、震感）与音频扩展
  - 塑性与流变表现、移动端透射降级、颜色/光泽校准与饱和度优化
  - Playwright 自动化验证套件（形变/回弹/体积守恒/光影/音频/材质）
- 说明：本项目不以上游项目或原作者名义作任何背书；上游名称仅用于标注来源。

## 2. three.js

- 仓库：https://github.com/mrdoob/three.js
- 许可证：MIT License，Copyright © 2010-2024 three.js authors
- 许可全文见 `game/vendor/three/LICENSE`
- 使用方式：本地化 vendor 目录（`game/vendor/three/three.module.js`、`game/vendor/addons/*`），版本 0.170.0

## 3. 音效素材

- 上游仓库 `sounds/*.mp3` 由 upstream 作者使用 ElevenLabs 音效生成工具制作；其使用授权遵循上游 MIT 许可证 / ElevenLabs 对应条款。如用于正式商用上架，建议替换为自有录制或 WebAudio 合成兜底（本仓库在 `game/js/sounds.js` 内含合成兜底实现）。

## 4. 本项目许可

- 本项目自身改动同样以 **MIT 许可证**发布；分发本项目（含衍生作品）时请同时保留：
  - `game/LICENSE`（上游 online-squishy-model 的 MIT 版权声明）
  - `game/vendor/three/LICENSE`（three.js 的 MIT 版权声明）
  - 本 `THIRD-PARTY-NOTICES.md`

**发行版说明**：本包不包含上游 MP3 或其编码副本。实际音效使用浏览器 Web Audio 在本地合成。以上 game/ 表示游戏根目录。
