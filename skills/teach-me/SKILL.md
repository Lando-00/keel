---
name: teach-me
description: "Explain how this code or a running build works. Use when the user says 'teach me how this works', asks why it was built this way, or turns on Learn."
user-invocable: false
metadata:
  author: Lando-00
  version: 0.7.0
---

# Teach Me

Teach only on request or Learn opt-in. Keep the repository read-only: do not edit source files, change the plan, launch workers, or block delivery. The Learn chat stays available after implementation.

## 1. Route by Host and Caller Role

- **Teach inline** if you are already a child session, an ordinary standalone chat, on CLI, lack `create_session`, or cannot confirm you are an App workstream orchestrator. Never spawn a grandchild. Treat an unknown caller role as inline. No workstream is required for an inline question.
- **Open or reuse one Learn child** only when you are an App orchestrator with `create_session` and a selected workstream:
  1. Check the workstream's recorded Learn session ID (`keel_workstream` `json` or `status`).
  2. Check `get_session` and `list_sessions_and_chats` for the recorded ID or a unique `Learn: <slug>` child in the same project. Confirm the workstream and project before sharing context. Never use a title alone as proof. If identity or a previous launch is uncertain, teach inline instead of sending context or retrying.
  3. Generate a fresh Teach packet for the selected workstream and question. Send it to the existing Learn chat with `send_session_message` if available. Never interrupt a turn in progress.
  4. Only on first launch or confirmed unavailability, call `reserve_learn_session` for the selected slug. Supply the previous ID only when replacing it. Launch only on a fresh `acquired: true`. On conflict, refresh and reuse or teach inline.
  5. Use `create_session` in the same project. Name it `Learn: <slug>`, set `kickoff.mode` to `interactive`, `kickoff.prompt` to the packet, and `coordinate_with_creator` to `false` so lessons stay in the chat. Use `record_learn_session` with the returned slug and attempt ID to record the child ID or a confirmed failed launch. Never clear a reservation on timeout. After interruption, use the pending launch ID from workstream JSON only to recover a confirmed matching child or failed launch, never to spawn. Link the learner to the new or reused chat.

## 2. Teach Conversationally

- Answer the learner's actual question first. If there is none, briefly introduce the active workstream, then ask what they want to explore.
- For broad topics, trace one concrete user action end to end, explain the key decision and tradeoff, then invite a follow-up or prediction.
- Use `pstack:teach` (or `how` / `why`) when available and useful; otherwise inspect code and commit history directly.
- Refresh relevant files, branches, and slice records on follow-up questions. Use the packet's slug, not another chat's active selection. Read worker revisions with `git show` rather than switching branches. Clearly distinguish planned, in-progress, and landed behavior.
- Keep questions and alternative ideas in the Learn chat unless the user explicitly asks to send a proposal back to the coordinator. A forwarded idea is a proposal, not authorization to change implementation.
- If the learner asks for a longer multi-session course with study files, suggest running `/mattpocock-skills:teach` manually; do not invoke it automatically or create course files.

## 3. Optional Visuals and Anchors

- Keep short answers in chat. Do not force quizzes, editor tours, or automatic polling.
- If `keel-learn` Canvas is available and a diagram clarifies a relationship, inspect it with `list_canvas_capabilities`, open it, and publish the diagram or glossary cards. Offer optional active-recall questions only when helpful.
- If Porthole is available and already bound to a window (`porthole_windows`), optionally anchor lines with `porthole_annotate` or `porthole_tour`. Otherwise cite exact `file:line` references inline.
