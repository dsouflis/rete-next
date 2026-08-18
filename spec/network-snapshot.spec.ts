import {expect} from 'chai';
import {
  AggregateCondition,
  AggregateComputation,
  AggregateComputationCodec,
  AggregateSum,
  Condition,
  ConditionArithConst,
  ConditionArithTest,
  ConditionArithVar,
  deserializeProductionDefinition,
  exportNetworkContent,
  Field,
  FuzzyVariable,
  FuzzyWME,
  loadNetworkContent,
  NegativeCondition,
  PositiveCondition,
  registerAggregateComputationCodec,
  Rete,
  serializeProductionDefinition,
} from '../index';

function sigmoid(a: number, c: number, val: number) {
  return 1 / (1 + Math.exp(-a * (val - c)));
}

class ExcellentAndPoorFuzzyVariable implements FuzzyVariable {
  name: string;

  constructor(name: string) {
    this.name = name;
  }

  isFuzzyValue(fuzzyValue: string): boolean {
    return fuzzyValue === "excellent" || fuzzyValue === "poor";
  }

  computeMembershipValueForFuzzyValue(fuzzyValue: string, val: number): number {
    return fuzzyValue === "excellent" ? sigmoid(4, 0.7, val) : sigmoid(-4, 0.3, val);
  }

  computeValueForFuzzyMembershipValue(fuzzyValue: string, μ: number): number {
    return 0; //dummy
  }

  getName(): string {
    return this.name;
  }
}

function cond(id: string, attr: string, val: string) {
  return new Condition(Field.var(id), Field.constant(attr), Field.var(val));
}

function buildMixedProduction() {
  return [
    cond('x', 'on', 'y'),
    cond('y', 'color', 'z'),
    new NegativeCondition([cond('x', 'blocked', 'b')]),
    new PositiveCondition([cond('y', 'tagged', 't')]),
    new AggregateCondition('cn', new AggregateSum('c'), [cond('y', 'order', 'c')]),
  ];
}

function toStrings(arr: {toString(): string}[]) {
  return arr.map(x => x.toString()).sort();
}

describe('Production definition serialization', () => {
  it('round-trips a condition tree through JSON and rebuilds an equivalent, working production', () => {
    const c1 = cond('x', 'on', 'y');
    const c1b = cond('x', 'weight', 'w');
    c1b.extraArithTests.push(new ConditionArithTest(new ConditionArithVar('w'), '>', new ConditionArithConst(5)));
    const lhs = [c1, c1b, ...buildMixedProduction().slice(1)];

    const r = new Rete();
    r.addProduction(lhs, 'prod1');
    const def = r.productionDefinitions[0];

    const serialized = serializeProductionDefinition(def);
    const json = JSON.parse(JSON.stringify(serialized));
    const restored = deserializeProductionDefinition(json);

    expect(JSON.stringify(serializeProductionDefinition(restored))).to.equal(JSON.stringify(serialized));

    const r2 = new Rete();
    r2.addProduction(restored.lhs, restored.rhs);

    function populate(rete: Rete) {
      rete.add('x1', 'on', 'y1');
      rete.add('x1', 'weight', 10);
      rete.add('y1', 'color', 'red');
      rete.add('y1', 'tagged', 'ok'); // satisfies the PCC
      rete.add('y1', 'order', 10);
      rete.add('y1', 'order', 5);
    }
    populate(r);
    populate(r2);

    expect(r.productions[0].items.length).to.equal(1);
    expect(toStrings(r.productions[0].items)).to.deep.equal(toStrings(r2.productions[0].items));
  });

  it('rejects a custom AggregateComputation that has no registered codec, with a clear error', () => {
    class CustomMax extends AggregateComputation<number> {
      constructor(private variable: string) { super(); }
      init() { return -Infinity; }
      mapper(map: {[key: string]: string}): number { return +map[this.variable]; }
      reducer(v1: number, v2: number): number { return Math.max(v1, v2); }
      variables(): string[] { return [this.variable]; }
      toString() { return '#MAX(<' + this.variable + '>)'; }
    }

    const r = new Rete();
    r.addProduction(
      [cond('y', 'x', 'z'), new AggregateCondition('cn', new CustomMax('c'), [cond('y', 'order', 'c')])],
      'prod1'
    );

    expect(() => serializeProductionDefinition(r.productionDefinitions[0])).to.throw(/codec/);

    const codec: AggregateComputationCodec = {
      name: '#MAX',
      matches: a => a instanceof CustomMax,
      serializeArgs: a => ({variable: (a as any).variable}),
      deserialize: args => new CustomMax(args.variable),
    };
    registerAggregateComputationCodec(codec);
    expect(() => serializeProductionDefinition(r.productionDefinitions[0])).to.not.throw();
  });
});

describe('Rete.exportNetwork / Rete.restoreNetwork', () => {
  it('primes a fresh network without replaying any WMEs, matching the live original', () => {
    const r = new Rete();
    r.addProduction(buildMixedProduction(), 'prod1');
    r.addProduction([cond('p', 'likes', 'q')], 'prod2');

    r.add('x1', 'on', 'y1');
    r.add('y1', 'color', 'red');
    r.add('y1', 'tagged', 'ok');
    r.add('y1', 'order', 10);
    r.add('y1', 'order', 5);
    r.add('p1', 'likes', 'q1');

    const snapshot = JSON.parse(JSON.stringify(r.exportNetwork()));

    const r2 = new Rete();
    r2.restoreNetwork(snapshot);

    expect(toStrings(r2.working_memory)).to.deep.equal(toStrings(r.working_memory));
    for (let i = 0; i < r.productions.length; i++) {
      expect(r2.productions[i].rhs).to.equal(r.productions[i].rhs);
      expect(toStrings(r2.productions[i].items)).to.deep.equal(toStrings(r.productions[i].items));
    }
  });

  it('performs the structural rebuild before any content is loaded, with an empty working memory', () => {
    const r = new Rete();
    r.addProduction(buildMixedProduction(), 'prod1');
    r.add('x1', 'on', 'y1');
    r.add('y1', 'color', 'red');
    r.add('y1', 'tagged', 'ok');
    r.add('y1', 'order', 7);

    const defs = r.productionDefinitions.map(serializeProductionDefinition);
    const content = JSON.parse(JSON.stringify(exportNetworkContent(r)));

    const r2 = new Rete();
    for (const d of defs) {
      const {lhs, rhs} = deserializeProductionDefinition(d);
      r2.addProduction(lhs, rhs);
    }
    expect(r2.working_memory.length).to.equal(0, 'structure rebuild must not touch working memory');
    expect(r2.productions[0].items.length).to.equal(0);

    loadNetworkContent(r2, content);
    expect(toStrings(r2.productions[0].items)).to.deep.equal(toStrings(r.productions[0].items));
  });

  it('rejects restoring into a non-fresh Rete', () => {
    const r = new Rete();
    r.addProduction([cond('x', 'on', 'y')], 'prod1');
    r.add('x1', 'on', 'y1');
    const snapshot = r.exportNetwork();

    const dirty = new Rete();
    dirty.add('a', 'b', 'c');
    expect(() => dirty.restoreNetwork(snapshot)).to.throw(/fresh Rete/);
  });

  it('keeps the restored network fully live for further additions and removals', () => {
    const r = new Rete();
    r.addProduction(buildMixedProduction(), 'prod1');
    r.add('x1', 'on', 'y1');
    r.add('y1', 'color', 'red');
    r.add('y1', 'tagged', 'ok');
    r.add('y1', 'order', 10);

    const r2 = new Rete();
    r2.restoreNetwork(JSON.parse(JSON.stringify(r.exportNetwork())));

    r.add('y1', 'order', 100);
    r2.add('y1', 'order', 100);
    expect(toStrings(r2.productions[0].items)).to.deep.equal(toStrings(r.productions[0].items));

    const taggedWme1 = r.working_memory.find(w => w.fields[1] === 'tagged')!;
    const taggedWme2 = r2.working_memory.find(w => w.fields[1] === 'tagged')!;
    r.removeWME(taggedWme1);
    r2.removeWME(taggedWme2);
    expect(r.productions[0].items.length).to.equal(0, 'PCC requirement removed -> should not fire');
    expect(r2.productions[0].items.length).to.equal(0, 'PCC requirement removed -> should not fire (restored)');
  });

  it('requires FuzzyVariables to be re-registered by name before restoring', () => {
    const r = new Rete();
    r.addFuzzyVariable(new ExcellentAndPoorFuzzyVariable('food'));
    r.addProduction(
      [new Condition(Field.var('x'), Field.constant('food'), Field.constant('excellent'))],
      'large tip'
    );
    r.add('B1', 'food', '0.9');
    expect(r.productions[0].items.length).to.equal(1);
    expect((r.productions[0].items[0].wme as FuzzyWME).μ).to.be.closeTo(sigmoid(4, 0.7, 0.9), 1e-9);

    const snapshot = JSON.parse(JSON.stringify(r.exportNetwork()));

    // Registered correctly: behaves identically to the original.
    const r2 = new Rete();
    r2.addFuzzyVariable(new ExcellentAndPoorFuzzyVariable('food'));
    r2.restoreNetwork(snapshot);
    expect(toStrings(r2.productions[0].items)).to.deep.equal(toStrings(r.productions[0].items));

    // Not registered: the alpha network built for "food" is structurally different from the
    // exported snapshot (a plain constant test instead of a FuzzyTestNode branch), so the
    // positional content load must fail loudly rather than silently produce a wrong network.
    const r3 = new Rete();
    expect(() => r3.restoreNetwork(snapshot)).to.throw();
  });
});
