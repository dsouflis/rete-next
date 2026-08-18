# Network Snapshots

## Rationale
Building up a Rete network's state from scratch means two costs: constructing the alpha/beta
network from the productions, and then replaying every WME one by one through the live matcher so
that alpha memories, beta memories, and tokens end up populated correctly. For a knowledge base
with a large working memory, or one that took a long interactive session to reach a particular
state, that replay cost (and, outside of a `.rete`-file-driven setup, the fact that interactive
mutations are not recorded anywhere to replay in the first place) can be significant or simply
impossible to reproduce.

`Rete.exportNetwork()`/`Rete.restoreNetwork()` let you snapshot a live network - productions, and
every WME/token currently held by it - and prime a fresh `Rete` instance back into that exact state
without going through the matcher's incremental-update machinery at all.

## Usage

```typescript
const snapshot = rete.exportNetwork(); // JSON-serializable

// ...persist snapshot somewhere, or send it elsewhere...

const rete2 = new Rete();
rete2.restoreNetwork(snapshot);
```

`rete2` ends up in exactly the same state as `rete` was in when snapshotted - same productions,
same working memory, same matched tokens per production, same intermediate alpha/beta memory
contents - and is fully live afterward: further `add`/`removeWME`/`addProduction` calls behave
identically to how they would have on the original instance.

`restoreNetwork` requires `rete2` to be **fresh** (no productions, no working memory) and throws
immediately otherwise, since replaying `exportNetwork`'s production list onto a network that
already has state would silently produce something inconsistent with the snapshot.

## What has to be re-registered before restoring

A snapshot only contains data, not code. Two things a network can depend on are supplied as
*names* in the snapshot and must be re-registered on the fresh `Rete` **before** calling
`restoreNetwork`, exactly as they were originally registered:

- **Fuzzy variables**: call `addFuzzyVariable` with the same-named `FuzzyVariable` implementation(s)
  the original network used (see [README-fuzzy.md](./README-fuzzy.md)). This isn't optional
  bookkeeping - a condition whose fuzzy variable isn't registered doesn't fail to compile, it
  silently falls back to treating the attribute/value as plain constants, which would produce a
  *different, smaller* network than the one the snapshot's content was captured from.
  `restoreNetwork` checks the snapshot's required fuzzy variable names up front and throws a clear
  error naming whichever one is missing, rather than letting that mismatch happen silently.
- **Custom aggregate computations**: the built-in `#SUM`/`#COUNT`/`#EXIST` (see
  [README-agg.md](./README-agg.md)) round-trip automatically. A custom `AggregateComputation`
  subclass needs a codec registered via `registerAggregateComputationCodec` (matched by
  `instanceof`, so register it once, anywhere before the first `exportNetwork`/`restoreNetwork`
  call that needs it) - otherwise serialization fails immediately, at export time, with an error
  naming the offending computation's constructor.

## What a snapshot does *not* include

`exportNetwork` captures exactly what `Rete` itself knows about. Anything a consumer layers on top
externally - a truth-maintenance/justification structure like the one sketched in
[truth-maint.spec.ts](./spec/truth-maint.spec.ts), RHS actions tied to a production's name, query
definitions, schema checks - is outside `Rete`'s model and needs its own serialization alongside
the network snapshot. The pieces used internally to build `SerializedNetwork` are themselves public
and reusable for exactly this: `serializeCondition`/`deserializeCondition` for arbitrary
`GenericCondition` trees (RHS-assert clauses, query LHS patterns, ...), and `findWME`/
`Token.toArray()` for resolving a live `WME`/`Token` you're holding onto against an already-restored
network by value, without needing any snapshot-internal indices.

## Lower-level pieces

`exportNetwork`/`restoreNetwork` are a thin pairing of two independently usable halves, exported
in case you need finer control:

- `serializeProductionDefinition`/`deserializeProductionDefinition` (and the `Rete.
  productionDefinitions` list they operate on) capture just the production *structure* - the LHS
  condition trees and RHS names - the cheap part to rebuild.
- `exportNetworkContent`/`loadNetworkContent` capture just the *content* - working memory, and
  every alpha/beta memory's current items - and bulk-load it directly into an already-structurally-
  rebuilt network, bypassing `alpha_memory_activation`/`join_activation` entirely. This is what
  actually avoids the replay cost; restoring requires replaying the exact same production
  definitions, in the exact same order, into an empty working memory first, since that's what makes
  the node enumeration on load line up with the one captured on export.

`restoreNetwork` is exactly: replay `productionDefinitions` via `addProduction`, then call
`loadNetworkContent`. `exportNetwork` is exactly: `serializeProductionDefinition` over
`productionDefinitions`, plus `exportNetworkContent`.
