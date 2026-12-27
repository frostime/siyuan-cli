# Markdown / block editing research

- **工作规范**：`change-based-development` SKILL。
- **状态**：研究阶段快照；本目录只记录调研、实验和材料，未修改仓库源码。
- **创建 / 更新**：2026-12-26 / 2026-12-27（UTC+08:00）。
- **相关 change**：后续实现与验收见 [block-patch](../block-patch/README.md)；其 handover `## Extra` 和 [独立核查](../block-patch/audit/R1-edit-acceptance.AUDIT.md) 记录了本预调研之后的核查结果。
- **环境**：dev workspace（`H:\Project_Active\SiYuanDevSpace`），SiYuan `3.8.10`，Lute `v1.7.9-0.20261109055119-18fb7e8f8a9f`（commit `18fb7e8f8a9f`）。
- **范围**：
  - SiYuan Markdown（`md` / `textmark` / `blocks.markdown` / DOM / `.sy`）与块结构的映射。
  - IAL、callout、tabs、custom block、superblock、数据库引用、富表格单元格、嵌套表格、查询嵌入、HTML 块、脑图的行为。
  - `createDocWithMd` / `appendBlock` / `insertBlock` / `prependBlock` / `updateBlock` / `batchUpdateBlock` 的输入格式与 ID/属性行为。
  - `siyuan-cli` 当前编辑链路使用的格式，以及 `brute-edit` 的实测风险面。
  - 官方 SiYuan MCP / CLI 对复杂结构（tabs/mindmap/DOM/database/attr 等）的处理方式。
  - 外部实验项目 `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit` 的代码结构、测试和真实内核联调结果。
- **入口**：[阶段报告](markdown-block-editing-research.REPORT.md)。

报告只记录已执行的实验、观察到的结果、读取的源码/文档路径，以及明确的未验证项。报告中的每项结论都标注了来源是源码阅读、真实内核实测还是外部项目测试；没有把推测写成已确认事实。
