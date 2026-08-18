# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A TypeScript implementation of the Rete algorithm (production/rule matching), originally a faithful port of a
C++ implementation (`rete0.cpp`/`rete1.cpp`, based on Doorenbos' thesis, `CMU-CS-95-113.pdf`), since extended with
many features beyond the original: partial matches, arithmetic/equality tests, WME removal with re-match, fuzzy
inference, NCCs (negated conjunctive conditions), Positive Conjunctive Conditions, a simple truth-maintenance layer,
nested search contexts ("validity"), production removal, querying, aggregates, and a Cypher-subset condition syntax.
Nearly the entire matcher lives in one file, `index.ts` (~2100 lines) — see Architecture below before navigating it.

Read `README.md` first; it links out to feature-specific docs: `README-fuzzy.md`, `README-agg.md`,
`README-cypher.md`, `README-nested.md`.

## Commands

```bash
npm test           # run the Mocha/ts-node test suite (spec/**/*.spec.ts)
npm run compile    # tsc build to ./dist
npm run lint       # eslint .
```

Run a single test file or a specific test with Mocha directly:

```bash
npx mocha spec/productions0.spec.ts
npx mocha spec/index.spec.ts --grep "some test name"
```

Test config note: `package.json` declares a `mocha` block (spec glob `spec/**/*.spec.ts`, `tsx` loader), and
`spec/config/.mocharc.jsonc` + `spec/config/init.cjs` provide an alternate ts-node-based setup for the same specs.
If `npm test` fails with an esbuild "wrong platform" error (e.g. after copying `node_modules` between Windows and
WSL), reinstall dependencies for the current platform (`npm install`) rather than treating it as a code bug.

There is no separate lint/type-check config beyond `tsconfig.json` (strict mode is on) — `npm run compile` doubles
as the type-check step.

## Architecture

### Single-file matcher (`index.ts`)

The whole Rete network is implemented as one graph of node classes, all in `index.ts`:

- **`WME`** — a working-memory element, a 3-field `(id, attr, val)` triple; a field can itself be a `WME`
  (reified relations, e.g. `(x rel y)` used as an atom in `((x rel y) date d)`). `FuzzyWME` extends it with a
  membership value `μ`.
- **Alpha side** — `AlphaMemory` holds WMEs matching a pattern; `TestNode` (and subclasses `ConstTestNode`,
  `IntraTestNode`, `ArithTestNode`, `FuzzyTestNode`, `NeverTestNode`, `DummyTestNode`) form the discrimination
  network that filters WMEs into alpha memories. `FuzzyTestNode` is unusual: it's the only TestNode that emits a
  *different* WME than it received (it wraps the numeric value into a `FuzzyWME` with a fuzzified membership).
- **Beta side** — `BetaMemory` holds `Token`s (partial matches); `JoinNode` connects a `BetaMemory` to an
  `AlphaMemory` and performs join tests (`TestAtJoinNode`, `TokenTest`, `ExistTest`). `Token` is a linked structure
  (`parent` + `wme`) plus optional `owner`/`nccResults` fields used by NCC bookkeeping.
- **Production side** — `ProductionNode extends BetaMemory` is the terminal node holding complete matches (tokens)
  for a named production.
- **`Rete`** — the top-level facade (`implements Restorable` for JSON export/import of working memory). Public API:
  `add`/`addWME`/`removeWME`, `addProduction`/`removeProduction`, `query`, `addWMEsFromConditions`,
  `addFuzzyVariable`, `getIncompleteTokensForProduction`. Network construction/removal and propagation live in
  free functions below the classes (`add_production`, `build_networks_for_conditions`,
  `build_or_share_alpha_memory_dataflow`, `remove_production`, `addWME`, `alpha_memory_activation`,
  `const_test_node_activation`, etc.) rather than as methods — the classes are largely data holders, the functions
  do the graph wiring/traversal, mirroring the thesis' pseudocode structure.

### NCC (negation) and PCC (positive existential) branches

Both are implemented as a coordinated pair of beta-memory-derived nodes representing a sub-branch of the network
rooted at the *previous* join in the LHS:

- **NCC** (`-{...}`, negative): `NccNode` + `NccPartnerNode`. The `NccPartnerNode` collects "negative" tokens
  (matches inside the negated branch); `NccNode` only releases a token downstream while its partner has no matches
  for it. Syntax is compiled from `NegativeCondition.negativeConditions`.
- **PCC** (`+{...}`, positive/existential): compiled via `AggregateExist`/`ExistTest`, reusing the aggregate
  machinery — one token flows downstream per distinct match set instead of one per match.
- **Aggregates** (`(<n> <- #SUM(<c>)) from {...}`): `AggregateNode` (a `BetaMemory` subclass) groups branch tokens
  by "owner token" (the token excluding the aggregate branch) and maintains a synthetic `AlphaMemory` of
  `(value #token ownerToken)` WMEs that the outer join node matches against via a correlating join test. Custom
  aggregates subclass `AggregateComputation<T>` (`variables`/`init`/`mapper`/`reducer`/`finalizer`); built-ins are
  `AggregateCount`, `AggregateSum`, `AggregateExist`.

Both mechanisms extend the `Token` with `owner`/`nccResults` and rely on re-match-based removal (see below) to stay
consistent when underlying WMEs are retracted.

### Removal semantics

WME removal (`removeWME`) is **re-match based**, not reference-counted at the token level: retracting a WME
re-derives which tokens/matches should still exist rather than doing incremental delta-removal bookkeeping. Numeric
WME matching (`Rete.findWME`) tolerates floating point drift (`1e-6`) so re-added computed values compare as equal.

### Condition/grammar layer (`productions0.*`)

`productions0.ohm` (mirrored as a JS string in `productions0-ohm.ts`, generated from the `.ohm` file — keep them in
sync when editing grammar) defines an [Ohm](https://ohmjs.org/) grammar for the textual production/query/assert
syntax, including the Cypher subset (`MATCH`/`CREATE` clauses) described in `README-cypher.md`. `productions0.ts`
holds the Ohm semantics (`ActionDict`) that walks parse trees into the `Condition`/`GenericCondition` object graph
(`Condition`, `NegativeCondition`, `PositiveCondition`, `AggregateCondition`, `ConditionArithTest`, etc., all
defined in `index.ts`) that `Rete.addProduction`/`add_wmes_from_conditions` consume. Cypher patterns are desugared
into ordinary conditions with generated variables (`gensym-NNNN` / `<_N>`).

### Validity / nested search contexts (`validity.ts`)

A standalone, Rete-independent module modeling "contexts" as tree paths (`Context = string[]`) and validity
intervals over them (`ValidityLeftClosed`, `ValidityLeftOpen`). This underpins the nested-search-context design
described in `README-nested.md` (branching hypotheses, fact validity across a context tree); it is exercised
together with the matcher in `spec/truth-maint-validity.spec.ts`, but `validity.ts` itself has no dependency on
`index.ts`.

### Truth maintenance

There is no dedicated TMS module — `spec/truth-maint.spec.ts` and `spec/truth-maint-validity.spec.ts` demonstrate
the pattern (WME justifications tracked per-production, retraction cascades when a WME's last justification is
removed) at the test/consumer level, on top of the plain matcher API. Cycles are not detected.

## Tests

Spec files under `spec/` map roughly to the areas above: `index.spec.ts` (core matcher), `internals.spec.ts`,
`productions0.spec.ts` (grammar/condition parsing), `knowledge-graphs.spec.ts` (Cypher), `validity.spec.ts`,
`truth-maint.spec.ts`, `truth-maint-validity.spec.ts`.
