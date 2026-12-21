---
name: beesk
description: "Run the dispatcher chat in Beesk. List threads that wait for the user, acknowledge them, group child tasks, hand the dispatcher over to a fresh chat, and open files in a thread's panel."
---

# Beesk dispatcher commands

Everything lives under `bb beesk dispatcher`. It does nothing until a dispatcher exists: Beesk creates a "Beesk" thread when its list is shown and there is no live dispatcher (not after an explicit `dispatcher clear`, until one is chosen again), or the user chooses one (`bb beesk dispatcher set [thread-id]`, or the palette command "Set this thread as the dispatcher"); a chosen dispatcher is pinned. Output is bounded: lists are capped and say how many rows were left out.

```sh
bb beesk dispatcher status            # JSON: dispatcher, phase, notice, usedTokens, window, dispatcherTokens, limit, workerTokens, fallbackMinutes, pending
bb beesk dispatcher pending           # JSON, up to 30 reminders (threads waiting for the user), newest first, each with an event id
bb beesk dispatcher ack <event-id>    # close one reminder; never close the others unless asked
bb beesk dispatcher show              # dispatcher, group names and explicit task groups (at most 200 lines)
bb beesk dispatcher show <thread-id> <relative-path>   # open a file in that thread's panel (no absolute paths, no `..`)
bb beesk dispatcher task-group <thread-id> work|personal|auto
bb beesk dispatcher transfer [<provider> <model>]
bb beesk dispatcher later
bb beesk dispatcher cancel
bb beesk dispatcher unsent            # JSON, up to 50 messages held during a transfer
```

## Task groups

Give each direct child task of the dispatcher a group with `task-group <thread-id> work` or `personal`. The group names are the user's; they are shown in Beesk settings. `auto` removes the explicit group, and the child falls back to the user's default group. Only direct, non-archived children of the current dispatcher can have a group; anything else exits 1. A group belongs to the thread, so it survives a handoff to a new dispatcher chat.

## Handoff to a fresh chat

When the dispatcher's context reaches the threshold, Beesk shows a popup with Transfer and Later. No model is called until the user accepts. Act on it only on the user's explicit request:

- `transfer` starts a fresh chat in the same workspace (the current dispatcher's provider and model unless settings or arguments say otherwise). It waits until this chat is idle. The new chat must confirm it read the handoff; then the child threads, the pin and the dispatcher role move to it.
- `later` declines the offer for this dispatcher.
- `cancel` abandons a transfer that has not started moving child threads.
- `unsent` lists messages held while a transfer runs; they are delivered to the new dispatcher afterwards.

## Reminders

`pending` lists threads that asked a question, failed, or finished with a reply and were not answered yet. A reminder closes by itself when the thread becomes active, is archived or deleted. Use `ack` only for the event the user names.
