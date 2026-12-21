---
title: Daily Notes
slug: dailynote-model
summary: Find daily notes by notebook and date, append to today or resolve another day's document.
---

# Daily notes

Daily notes are per notebook. Confirm the notebook before writing; ask if unclear. Titles and directories follow configurable templates, so neither paths nor creation timestamps identify the note's date.

- **Find:** `siyuan-cli tool list-dailynote --notebookId <id> --atDate YYYY-MM-DD`. For an inclusive range replace `--atDate` with `--afterDate` and/or `--beforeDate`. Results are capped at 200; narrow the range if needed.
- **Today:** `siyuan-cli api block.appendDailyNoteBlock --notebook <id> --data @stdin`. To create or get today's document ID separately, use `api filetree.createDailyNote --notebook <id>`.
- **Another date:** resolve the document with `list-dailynote`, then use `api block.appendBlock` with its ID. To create it if absent on SiYuan >=3.8.7, use `api filetree.createDailyNote --notebook <id> --date YYYY-MM-DD`; explicit dates reuse the daily-note date attribute even if the note was moved or renamed. Omitted dates retain kernel template-path reuse for today. Existing notes are not overwritten or re-templated. The daily append endpoint only targets today.
- **Ambiguous template paths:** on SiYuan >=3.8.10, `createDailyNote` errors can return visible document candidates and revision data. Retry with the `selection` object described in command help; do not guess or permanently change notebook settings.

For custom queries, join `attributes.block_id` to `blocks.id` and filter `blocks.type='d'` and `blocks.box`. The marker for 2025-12-01 is `name='custom-dailynote-20251201'`, `value='20251201'`. For ranges match `name LIKE 'custom-dailynote-%'` and compare `value` as `YYYYMMDD`.
