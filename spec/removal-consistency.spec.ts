// WME removal must leave the network as if the WME had never been added, with no "Did not find token" errors.
// Two shapes that failed in the blackboard PoC (rule files written by an LLM):
//  - a blocked NCC owner deleted while blocked: its descendants were already deactivated, and deleting it again
//    reached children that didn't hold it;
//  - one WME matching two conditions of a rule: the token holding it was deleted from both the alpha and the beta
//    side.
// Plus a differential check: random adds and removes, compared after every step with a network built from scratch.
import {expect} from 'chai';
import {Condition, Field, NegativeCondition, Rete, WME} from '../index';

const C = (a: string, b: string, c: string) =>
  new Condition(...[a, b, c].map(s => s.startsWith('?') ? Field.var(s.slice(1)) : Field.constant(s)) as [Field, Field, Field]);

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

const RULES: [string, () => any[]][] = [
  ['ncc then a condition', () => [C('f', 'content', '?k'), C('?g', 'gap', '?mo'),
    new NegativeCondition([C('?g', 'notfirst', '?mo')]), C('d', 'content', '?q')]],
  ['self join then a condition', () => [C('?g', 'gap', '?mo'), C('?g', 'gap', '?mo2'), C('?mo2', 'before', '?mo')]],
  ['two gaps, any regions', () => [C('?g', 'gap', '?mo'), C('?g2', 'gap', '?mo2'), C('?g2', 'before', '?g')]],
  ['self join under a negation', () => [C('?g', 'gap', '?mo'), new NegativeCondition([C('?g', 'gap', '?mo2'),
    C('?mo2', 'before', '?mo')]), C('d', 'content', '?q')]],
  ['plain self join', () => [C('?g', 'gap', '?mo'), C('?g', 'gap', '?mo2')]],
];

describe('WME removal', () => {
  it('deletes a blocked NCC owner without touching children that do not hold it', () => {
    const r = new Rete();
    const p = r.addProduction(RULES[0][1](), 'p');
    const f = new WME('f', 'content', 'k'), d = new WME('d', 'content', 'q');
    const g = new WME('a', 'gap', 'm1'), n = new WME('a', 'notfirst', 'm1');
    const errors = errorsDuring(() => {
      [f, d, g, n].forEach(w => r.addWME(w));
      expect(p.items).to.have.length(0);
      r.removeWME(g);
      r.removeWME(n);
      expect(p.items).to.have.length(0);
      r.addWME(g);
      expect(p.items).to.have.length(1);
    });
    expect(errors).to.deep.equal([]);
  });

  it('deletes a token holding one WME at two conditions only once', () => {
    const r = new Rete();
    const p = r.addProduction(RULES[1][1](), 'p');
    const g1 = new WME('a', 'gap', 'm1'), g2 = new WME('a', 'gap', 'm2'), b = new WME('m1', 'before', 'm1');
    const errors = errorsDuring(() => {
      [g1, g2, b].forEach(w => r.addWME(w));
      expect(p.items.map(t => t.toString())).to.deep.equal(['((m1 before m1)->(a gap m1)->(a gap m1))']);
      r.removeWME(g1);
      expect(p.items).to.have.length(0);
    });
    expect(errors).to.deep.equal([]);
  });

  it('leaves the same matches as a network built from scratch, over random adds and removes', () => {
    const pool = [
      ['f', 'content', 'k'], ['d', 'content', 'q'],
      ...['a', 'b'].flatMap(g => ['m1', 'm2'].flatMap(m => [[g, 'gap', m], [g, 'notfirst', m]])),
      ['m1', 'before', 'm2'], ['m1', 'before', 'm1'], ['b', 'before', 'a'],
    ];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const matches = (r: Rete, names: string[]) => names.map(name => {
      const p = r.productions.find(p => p.rhs === name)!;
      return p.items.map(t => t.toString().replace(/\| ncc:.*$/, '')).sort();
    });
    const build = (wmes: string[][]) => {
      const r = new Rete();
      RULES.forEach(([name, lhs]) => r.addProduction(lhs(), name));
      wmes.forEach(([a, b, c]) => r.addWME(new WME(a, b, c)));
      return r;
    };
    const names = RULES.map(([name]) => name);
    const live = build([]);
    const present = new Map<string, WME>();
    const errors = errorsDuring(() => {
      for (let step = 0; step < 400; step++) {
        const [a, b, c] = pool[random(pool.length)];
        const key = `${a} ${b} ${c}`;
        if (present.has(key)) {
          live.removeWME(present.get(key)!);
          present.delete(key);
        } else {
          const w = new WME(a, b, c);
          live.addWME(w);
          present.set(key, w);
        }
        const fresh = build([...present.keys()].map(k => k.split(' ')));
        expect(matches(live, names), `step ${step}`).to.deep.equal(matches(fresh, names));
      }
    });
    expect(errors).to.deep.equal([]);
  });
});
