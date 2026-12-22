---
name: grill-docs
description: "Settle a large or contested design before building: answer technical questions from evidence, then ask the user only about product choices."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.7.0
---

# Grill Docs

Turn an unclear idea into settled decisions. Stop at decisions. Do not implement.

- **`auto`** (default from `keel`): answer everything you can yourself, then ask the user once.
- **`interactive`**: use `grilling` with the user, one focused question at a time.

## Step 1: Separate the questions

List what is undecided. Sort each into **provable** (behavior, callers, performance, API facts) or **taste** (what users should see, scope, business rules, naming).

**Done when:** each open question is in one group.

## Step 2: Prove what can be proven

Read the code or run something. A small experiment beats a debate. Get a second model's view only for a choice that is hard to reverse, and ask it for a counterexample rather than an opinion. If a question needs a full build to answer, plan a throwaway spike.

**Done when:** each provable question has an answer with a file and line, a command result or a primary source.

## Step 3: Ask about taste

Ask the remaining product questions together with `ask_user`. Give a recommendation and what each option costs. If there are none, say so and finish.

**Done when:** no product question is open.

## Step 4: Keep what lasts

If a workstream is open, record decisions that workers need with `resolve_decision`. Update `GLOSSARY.md` only for a term the project will keep using. Write an ADR only for a choice that is hard to reverse, surprising later and had a real alternative. Follow the project's existing docs. Do not create new ones for a single feature.

**Done when:** someone who missed this conversation could build the right thing.