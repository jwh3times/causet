# causet

causet records causal facts about how changes move between histories and uses
them to plan, forecast, land, and verify that movement. It runs over Git today
and is to become a standalone, distributed version control system. This
glossary holds the terms accepted decisions have settled; it grows as terms are
resolved.

## The native system

**Native repository**:
A cst repository whose content, history and facts live in cst's own store, with
no Git repository beneath it. Every repository is wholly native or wholly
Git-backed, never a mix.
_Avoid_: standalone repository, cst-native repository

**Git-backed repository**:
A cst repository whose content, history and facts live in Git, with cst's
records as notes and refs.
_Avoid_: Git-hosted repository, N0 repository

**Import**:
The deterministic, repeatable conversion of a Git-backed repository's history
and records into a native repository; importing the same history again yields
the same native objects.
_Avoid_: conversion, sync, clone

**Switch-over**:
The point at which a repository stops being Git-backed and its native copy
becomes the original.
_Avoid_: cutover, flip

**Branch**:
A cheap, movable name for a line of history. It is never a directory in the
tree.
_Avoid_: line, stream, ref

**Workspace**:
One branch, one working copy, the actor who owns them, and its checkpoints,
taken together as the unit of work. A repository may have several.
_Avoid_: worktree, checkout, sandbox

**Actor**:
Whoever a recorded action names: a human, or an agent acting for a named human
or organisation.
_Avoid_: user, author, committer

**Acceptance point**:
A remote a repository designates, whose accepted state the other clones treat
as authoritative, and where policy is enforced against verified actors.
_Avoid_: server, central repository, origin

**Git bridge**:
The permanent, two-way, exact conversion between a native repository and a Git
repository, through which Git users and cst users work on one repository.
_Avoid_: importer, mirror, gateway, bridge (alone; see lineage bridge)

## History and facts

**Native commit**:
A point in a native repository's history: a snapshot, its parents, its message,
its actors, and the identity and lineage of the change it records. Every commit
in a native repository is one, whether it was made there or imported from Git.
_Avoid_: history object, changeset, revision

**Preserved Git object**:
The exact bytes of an imported Git commit or tag, kept only so the Git bridge
can reproduce its Git ID. No reader of native history reads it.
_Avoid_: raw commit, shadow commit

**Fact**:
A recorded claim about history that arrives after the commits it names, such as
an application, a landing, a review or a resolution. It is an object of its
own, never part of a commit, so recording it changes no commit's identity.
_Avoid_: note, annotation, metadata

**Fact log**:
The record of which facts a clone has learned, when it learned them, and which
are still current. Two copies of it join as the union of both, so no fact is
ever lost by joining.
_Avoid_: notes, fact store, ledger

**Parked fact**:
A fact a clone keeps for the bridge but no reader uses as a record: a note cst
cannot read, a note that holds no record, a record cst cannot take, a repeated
copy of a record, or a parked conflict. A record cst cannot take is parked with its
cause: why cst could not take it.
_Avoid_: quarantined fact, invalid fact

**Operation log**:
A clone's own record of every operation that moved its names or added facts:
who ran it, what it ran, and the names it left behind. It belongs to one clone
and is never exchanged.
_Avoid_: reflog, journal, history

**Conflicted name**:
A name that concurrent operations moved to different places. It names every
side until someone chooses.
_Avoid_: diverged branch, ref conflict

## Forecasting and application

**Target overlay**:
An immutable checkpoint of the target workspace's uncommitted work, pinned by
commit identity and carried through an application as uncommitted context,
never as a causal change.
_Avoid_: target draft commit, autostash

**Excluded-by-range commit**:
A commit between a branch's physical merge base and an explicitly named range
base; it is listed and recorded but neither replayed, absorbed, nor covered.
_Avoid_: skipped commit, dropped commit

## Rebase and rewriting

**Recreated merge**:
A merge commit a merge-preserving rebase creates to join rewritten parents. It
claims nothing about the changes beneath it and carries only the resolutions
that made the join.
_Avoid_: replayed merge, preserved merge

**Parent mapping**:
The correspondence a rewrite maintains from each original commit to the commit
that replaced it. A linear replay never needs to name it; a recreated merge
does, because a join must name two parents that do not exist until the rewrite
makes them. A commit the plan omits maps to whatever replaced the commit
beneath it, so omitting a change collapses it out of the line rather than
stranding anything that named it.
_Avoid_: commit map, rewrite table

**Amendment**:
A recorded divergence between what a logical change contained before an
interactive edit and what it contains after, under the same identity. It is what
stops a bare identity match proving content nobody reviewed.
_Avoid_: rewrite, fixup

**Interactive absorption**:
A squash or fixup that folds one change into another, leaving one surviving
identity and naming the absorbed ones in a record, as a landing does.
_Avoid_: merge, collapse

## Lineage and exchange

**Lineage bridge**:
A declared record mapping every commit of a rewritten history to its image,
which lets facts cross between two lineages that share no root once a clone has
accepted it.
_Avoid_: graft, replacement, lineage override

**Carried record**:
A new fact on a destination commit that restates a fact from its source commit
through an exact mapping, with every claim re-derived on the destination side.
_Avoid_: migrated record, rewritten record

**Conflicted fact**:
A fact whose identity names different content in two places; neither copy
contributes evidence until a disposition exists.
_Avoid_: duplicate, competing receipt

**Parked conflict**:
An incoming conflicted fact held aside, inspectable but used by no reader,
instead of refusing the exchange or overwriting the local copy.
_Avoid_: rejected record, overwritten record

**Disposition**:
A person's recorded, local decision on a conflicted fact: keep the local copy or
replace it with the parked one.
_Avoid_: resolution (that word names conflict-resolution memory)

**Reduced evidence**:
The state of a conclusion reached while a reachable fact was excluded; the
conclusion names what it could not use, and can only be weaker than one reached
with the whole record.
_Avoid_: partial proof, degraded coverage

**Capability document**:
A build's statement of the record versions, profiles, algorithms, features, and
bounds it reads and writes; two documents alone decide what an exchange may
carry.
_Avoid_: handshake, server capabilities

## Verification

**Bound source inventory**:
The raw commit objects of a proof bundle's source range, which bind its change
list to Git object identities a verifier recomputes.
_Avoid_: change list digest

**Anchor**:
An identity a proof bundle's carried proofs end at (target head, source head,
notes tip, lineage roots), which the bundle states but cannot prove.
_Avoid_: trust root, checkpoint

**Suggested resolution**:
Proposed text for a conflicted path, addressed to a person and produced with
lower confidence than an exact or deterministic result. It is never a decision:
it lives outside the resolution family, never travels between clones, and
becomes evidence only once a person has resolved and the ordinary capture path
records what they left.
_Avoid_: resolution candidate, inferred resolution

**Verification tier**:
How far a verifier's conclusion reaches: self-consistent with the bundle, bound
to its stated anchors, anchored to independently obtained anchors, or
unavailable from the carried material.
_Avoid_: confidence level
