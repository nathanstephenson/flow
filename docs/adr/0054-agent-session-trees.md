# 54. Agent Sessions form trees of Parent and Child Agent Sessions

## Status

Accepted.

## Decision

An Agent Session can have one Parent Agent Session. The Session Host keeps one parent link for each
Agent Session and keeps it across a restart. A tree has at most three levels. The Session Host
refuses a link that makes a cycle, that names an Ended Parent, or that makes the tree deeper than
three levels. A move carries the subtree of the moved Agent Session.

To settle an Agent Session also settles all of its descendants. To end or reap an Agent Session does
not end or reap its Children. They move up to its Parent, or to the top level.

A Child can be in a different Project from its Parent, because one goal can span repositories.

The rail puts a tree in the section of its most urgent member, and a Child stays under its Parent.

An agent can make Children and settle its descendants with the agent session tools. By default, an
Agent Session that an agent creates is a Child of that agent's Agent Session.

## Considered options

- **Unlimited depth.** It allows any structure, but the rail becomes hard to read and to move
  through.
- **End and Reap cascade too.** It is consistent with Settle, but these actions cannot be undone, so
  one action could remove work that is still in progress. Settle can be undone with a Revive, so it
  cascades.
- **Sort each member of a tree on its own.** The rail then splits a tree across sections, and a Child
  that needs input is far from its Parent.

## Consequences

- Reviving a Child does not Revive its Parent.
- A Fork of a Child is a sibling of that Child.
- A Parent does not get a message when a Child finishes. The tool descriptions tell it to check its
  Children before it ends a turn that started them.
