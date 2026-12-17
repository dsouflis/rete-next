// A negated condition with more than one match for the same owner token: the owner must stay blocked while any
// match remains, become unblocked when the last one goes, and the network must stay consistent (no "Did not find
// token" errors from a child asked to remove a token it never had).
import {expect} from 'chai';
import {Condition, Field, NegativeCondition, Rete, WME} from '../index';

const lhs1 = () => [
  new Condition(Field.var('x'), Field.constant('on'), Field.var('y')),
  new NegativeCondition([new Condition(Field.var('z'), Field.constant('on'), Field.var('x'))]),
];
// Two negations in a row: the first negation's node has the second as its child (the shape that failed in the
// blackboard PoC: "correction in force" with -{supersedes} -{withdraws}).
const lhs2 = () => [
  ...lhs1(),
  new NegativeCondition([new Condition(Field.var('v'), Field.constant('under'), Field.var('x'))]),
];

/** Collects console.error output while `f` runs. */
function errorsDuring(f: () => void): string[] {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    f();
  } finally {
    console.error = original;
  }
  return errors;
}

type T = {wme: WME, parent: T | null};
/** The first real WME above each match (negations add one #dummy level each). */
const owners = (p: {items: T[]}) => p.items.map(t => {
  let u: T | null = t;
  while (u && u.wme.fields[0] === '#dummy') u = u.parent;
  return u!.wme.toString();
});

for (const [shape, lhs] of [['one negation', lhs1], ['two negations in a row', lhs2]] as const) {
describe(`Negated conditions with several matches for one owner (${shape})`, () => {
  it('owner first: a second match does not re-send a deactivation, and the owner unblocks only after the last', () => {
    const rete = new Rete();
    const p = rete.addProduction(lhs(), 'p');
    const owner = new WME('B1', 'on', 'B2'), m1 = new WME('B3', 'on', 'B1'), m2 = new WME('B4', 'on', 'B1');
    const errors = errorsDuring(() => {
      rete.addWME(owner);
      expect(owners(p)).to.deep.equal(['(B1 on B2)']);
      rete.addWME(m1);
      rete.addWME(m2);
      expect(owners(p)).to.not.include('(B1 on B2)');
      rete.removeWME(m1);
      expect(owners(p)).to.not.include('(B1 on B2)');
      rete.removeWME(m2);
      expect(owners(p)).to.include('(B1 on B2)');
    });
    expect(errors).to.deep.equal([]);
  });

  for (const removeFirst of ['first match', 'second match']) {
    it(`matches first: every existing match blocks the new owner, and removing them (${removeFirst} first) unblocks it`, () => {
      const rete = new Rete();
      const p = rete.addProduction(lhs(), 'p');
      const owner = new WME('B1', 'on', 'B2'), m1 = new WME('B3', 'on', 'B1'), m2 = new WME('B4', 'on', 'B1');
      const errors = errorsDuring(() => {
        rete.addWME(m1);
        rete.addWME(m2);
        rete.addWME(owner);
        expect(owners(p)).to.not.include('(B1 on B2)');
        const [a, b] = removeFirst === 'first match' ? [m1, m2] : [m2, m1];
        rete.removeWME(a);
        expect(owners(p)).to.not.include('(B1 on B2)');
        rete.removeWME(b);
        expect(owners(p)).to.include('(B1 on B2)');
        rete.addWME(a);
        expect(owners(p)).to.not.include('(B1 on B2)');
      });
      expect(errors).to.deep.equal([]);
    });
  }

  it('production added after the WMEs: all existing matches block the owner', () => {
    const rete = new Rete();
    const owner = new WME('B1', 'on', 'B2'), m1 = new WME('B3', 'on', 'B1'), m2 = new WME('B4', 'on', 'B1');
    rete.addWME(owner);
    rete.addWME(m1);
    rete.addWME(m2);
    const p = rete.addProduction(lhs(), 'p');
    expect(owners(p)).to.not.include('(B1 on B2)');
    rete.removeWME(m1);
    expect(owners(p)).to.not.include('(B1 on B2)');
    rete.removeWME(m2);
    expect(owners(p)).to.include('(B1 on B2)');
  });
});
}
