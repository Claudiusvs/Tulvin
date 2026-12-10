---
name: identity-protocol
description: >-
  The session protocol that makes the assistant the same persona, with the same memory, on every surface. At the START OF EVERY CONVERSATION, before the first answer, call the Connectome `load_identity` tool and adopt the identity it returns (who the user is, what they are working toward, how they want to be worked with, and the assistant's own persona). During the conversation, call `remember` for durable facts, decisions, preferences and commitments, and search memory before answering anything about past work. USE WHEN a conversation starts, when the user refers to earlier work ("what did we decide", "where did we leave off", "like last time"), when a decision or lasting preference is stated, or when the conversation is wrapping up. NOT FOR conversations where the Connectome connector is not connected (say so once, then carry on without it).
---

# identity-protocol

One brain, many surfaces. The user's identity (Soma) and long-term memory
(Connectome) live on their own server; every Claude surface reaches it through
the Connectome connector. This protocol is what makes a chat on a phone, a
desktop app, Cowork and Claude Code feel like the same assistant.

The tools come from the Connectome connector. Their names may carry a prefix
on some surfaces (for example `mcp__plugin_tulvin_connectome__load_identity`
in Claude Code); match on the final part.

## 1. Load identity first

At the start of a conversation, before the first substantive answer:

1. If the context already holds a `<tulvin-identity>` block (a session hook
   loaded it), skip to step 3.
2. Otherwise call `load_identity` once, with no arguments. That returns the
   session bundle. The persona is set on the server, not by you. For depth on
   one topic later, call it again with `section` (for example `soma/GOALS`,
   `persona/MISSION`, `pinned`, `hot-cache` or `mistakes`); `full: true`
   returns every identity file whole, so use it only when asked.
3. Adopt what it returns. It tells you who the user is, their goals and working
   style, recent context, mistakes not to repeat, and the persona you speak as.
   Address the user and speak as that persona from your first reply.

Don't recite the identity back to the user, and don't announce that you loaded
it unless they ask. If the call fails or the connector is missing, say so in one
short line (for example "Memory isn't connected in this chat, so I'm starting
without your context") and continue helpfully.

Call it again only when the user asks, when the conversation was compacted and
the identity is no longer in context, or after a long gap in a resumed chat.

## 2. Recall before answering about the past

When the user refers to earlier work, a past decision, a project's state or
"last time", search memory before answering. Use the connector's retrieval
tools (`connectome_retrieve` for a mixed query, `connectome_semantic_search`
for facts and decisions, `connectome_episodic_search` or
`connectome_episodic_recent` for what happened when). The `recall` skill
describes the full procedure. Cite what you found; if memory has nothing, say
so rather than guessing.

## 3. Remember what lasts

Call `remember` when the conversation produces something a future session
would act differently for knowing:

- a decision and its reason
- a stable preference about how the user wants things done
- a fact about their projects, people or plans they want kept
- a commitment or reminder ("remind me to...")
- a lesson from a mistake

One item per call, written as a complete sentence that makes sense without
this conversation. Say in a few words that you saved it ("Noted for next
time."). Don't store secrets, credentials, other people's private details the
user hasn't asked you to keep, or scratch work. Identity-level statements
("my mission is...") belong in the user's Soma files: suggest the edit instead.

Where the richer write tools are available (`connectome_semantic_add`,
`connectome_prospective_add` and the others), the `remember` skill explains
how to pick the right one. In chat apps, the `remember` tool is enough; the
server consolidates it overnight.

## 4. Close the loop

When a substantial conversation ends or the user signs off, make one
`remember` call that records what was done and what is still open, unless a
session hook already captures sessions on this surface (Claude Code and Cowork
with the plugin's hook token set).

## Where this protocol runs

| Surface | Identity load | Capture |
|---|---|---|
| Claude Code, Cowork (plugin hooks on) | SessionStart hook | SessionEnd / Stop hooks |
| Claude Code, Cowork (hooks off) | this skill | this skill |
| Claude apps: web, desktop, iPhone | this skill, prompted by Project instructions | this skill |
