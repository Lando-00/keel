---
name: grill-docs
description: "Settle a large or contested design before building: subagents answer what evidence can settle, and the user is asked only what is left."
user-invocable: false
metadata:
  author: Lando-00
  version: 0.7.0
---

# Grill Docs

Turn an unclear idea into settled decisions. Stop at decisions. Do not implement.

By default, answer everything you can and ask the user once at the end. If the user asked for an **interview**, use `grilling` with them instead, one question at a time.

## Step 1: Separate the questions

List what is undecided. Sort each into **provable** (behavior, callers, performance, API facts) or **the user's** (what people see, scope, business rules, money, access, anything hard to undo).

**Done when:** each open question is in one group.

## Step 2: Prove what can be proven

- **Quick questions:** answer them yourself by reading or running something. A small experiment beats a debate.
- **Separate questions that need real digging:** send one subagent each, in parallel. Give each the user's exact request, its one question, what is already decided and where to look. Ask for an answer with evidence, or "could not tell" and what would settle it.
- **An answer that is risky or hard to reverse:** ask a challenger to prove it wrong with a failing example. Use a challenger from a different company than your own model. If none is available, use a fresh agent and say so.

Accept an answer for its evidence, not its confidence. When two disagree, run something that tells them apart. Do not take a vote. If a question needs a full build to answer, plan a throwaway spike.

**Done when:** each provable question has an answer with a file and line, a command result or a primary source, or has moved to the user with the reason evidence could not settle it.

## Step 3: Ask only what is left

Ask the remaining questions together with `ask_user`. Give a recommendation and what each option costs. If the user is away, take the recommendation when it is easy to undo, say so, and leave the rest open. If nothing is left, do not ask.

**Done when:** every question is answered or stated as open.

## Step 4: Keep what lasts

If a workstream is open, record decisions that workers need with `resolve_decision`. Update `GLOSSARY.md` only for a term the project will keep using. Write an ADR only for a choice that is hard to reverse, surprising later and had a real alternative. Follow the project's existing docs. Do not create new ones for a single feature.

Finish with a short list of what you decided for the user and the evidence for each, so they can overrule any of it.

**Done when:** someone who missed this conversation could build the right thing.