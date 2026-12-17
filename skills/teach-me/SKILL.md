---
name: teach-me
description: "Conversational codebase teaching via /keel-teach or /keel:teach-me. Routes App coordinators to one Learn child and teaches inline elsewhere."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.3.0
---

# Teach Me

Teach only on request or Learn opt-in. Keep the repository read-only: do not edit source files, change the plan, launch workers, or block delivery. The Learn chat stays available after implementation.

## 1. Route by Host and Caller Role

- **Teach inline** if you are already a child session, an ordinary standalone chat, on CLI, lack `create_session`, or cannot confirm you are an App workstream orchestrator. Never spawn a grandchild. Treat an unknown caller role as inline. No workstream is required for an inline question.
- **Open or reuse one Learn child** only when you are an App orchestrator with `create_session` and a selected workstream:
  1. Check the workstream's recorded Learn session ID (`keel_workstream` `json` or `status`).
  2. If an ID is recorded, verify with `get_session` or `list_sessions_and_chats` that it belongs to this workstream and is available. If available, forward the learner's question (or refreshed Teach packet) with `send_session_message` and link the user to that chat.
  3. Replace a recorded ID only after confirming that session is unavailable. If a prior launch is uncertain, inspect existing sessions before creating another; do not retry blindly.
  4. When creating a new Learn child, generate the Teach packet (`keel_workstream` `packet` for `teach` with the learner's question), start one interactive child (`create_session` with `mode: "interactive"`, `coordinate_with_creator: false`), record its ID via `keel_workstream` `record_learn_session`, and link the user to it.

## 2. Teach Conversationally

- Answer the learner's actual question first.
- For broad topics, trace one concrete user action end to end, explain the key decision and tradeoff, then invite a follow-up or prediction.
- Use `pstack:teach` (or `how` / `why`) when available and useful; otherwise inspect code and commit history directly.
- Refresh relevant files, branches, and slice records on follow-up questions. Clearly distinguish planned, in-progress, and landed behavior.
- Keep questions and alternative ideas in the Learn chat unless the user explicitly asks to send a proposal back to the coordinator. A forwarded idea is a proposal, not authorization to change implementation.
- If the learner asks for a longer multi-session course with study files, suggest running `/mattpocock-skills:teach` manually; do not invoke it automatically or create course files.

## 3. Optional Visuals and Anchors

- Keep short answers in chat. Do not force quizzes, editor tours, or automatic polling.
- If `keel-learn` Canvas is available and a diagram clarifies a relationship, inspect it with `list_canvas_capabilities`, open it, and publish the diagram or glossary cards. Offer optional active-recall questions only when helpful.
- If Porthole is available and already bound to a window (`porthole_windows`), optionally anchor lines with `porthole_annotate` or `porthole_tour`. Otherwise cite exact `file:line` references inline.
