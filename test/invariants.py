"""Run with Python and z3-solver. See CONTRIBUTING.md for the model assumptions and limitations."""
from z3 import And, Bools, If, Implies, Ints, Not, Or, Solver, sat, unsat


def check(name, domain, claim, *, witness=False):
    solver = Solver()
    solver.set(timeout=10000)
    solver.add(*domain)
    if solver.check() != sat:
        raise RuntimeError(f'{name} has an empty or undecidable domain')
    solver.add(Not(claim))
    result = solver.check()
    if result != (sat if witness else unsat):
        detail = solver.model() if result == sat else solver.reason_unknown()
        raise RuntimeError(f'{name} unexpected {result}: {detail}')
    print(name, 'counterexample ' + str(solver.model()) if witness else 'proved')


# nextIndex, manageParent. Induction over successful allocations of one role.
LIMIT = 2**53 - 1
base, count, previous, j = Ints('base count previous j')
domain = [base >= 0, count >= 0, previous == base + count, previous < LIMIT]
allocated = If(count == 0, base + 1, previous + 1)
check('I01 fresh slot', domain + [j >= 0, j <= previous],
      And(allocated == base + count + 1, allocated > j, allocated <= LIMIT))
check('I02 exhaustion', [base >= 0, count >= 0, base + count == LIMIT], base + count + 1 > LIMIT)
check('C01 unchecked increment', [previous > 0, previous <= LIMIT], previous + 1 <= LIMIT, witness=True)

# resolveMaterials. An arbitrary other version must precede the selected one.
current_count, current, other = Ints('current_count current other')
valid = [current_count >= 0, current > 0, other > 0, current <= LIMIT, other <= LIMIT]
conflict = Or(current_count == 0, current_count > 1, current == other,
              And(current_count == 1, other > current))
check('I03 unconflicted versions', valid + [Not(conflict)],
      And(current_count == 1, other < current))
check('C02 omitting stale-current', valid + [current_count == 1, other != current],
      other < current, witness=True)
# makeCurrent switches from a single stale current to the latest saved version.
# All other versions stay unselected, and both flag changes commit or roll back together.
commit, old_written, chosen_written = Bools('commit old_written chosen_written')
unique = If(old_written, 0, 1) + If(chosen_written, 1, 0) == 1
check('I04 atomic current selection', [old_written == commit, chosen_written == commit], unique)
check('C03 interrupted current selection', [old_written], unique, witness=True)

# SequenceMap, shiftPages, shiftRef. Prefix sums define half-open spans.
offset, length, local, right, width, block = Ints('offset length local right width block')
page = offset + local
span = [offset >= 0, length > 0, local >= 0, local < length, offset + length <= 100000]
check('I05 page round trip and five digits', span,
      And(page >= offset, page < offset + length, page <= 99999, page - offset == local))
check('I06 unique owner', span + [right >= offset + length, width > 0],
      Not(And(page >= right, page < right + width)))
check('I07 nextPageRects', span, (page + 1 < offset + length) == (local < length - 1))
# SDT ranges also allow the exclusive upper bound. Only the first reference index shifts.
start, end = Ints('start end')
refs = [block >= 0, width > 0, start >= 0, end >= start, end <= width, block + width <= LIMIT]
check('I08 SDT range', refs, And(block + start <= block + end, block + end <= LIMIT,
                               block + end - (block + start) == end - start))
check('C04 substituting a page offset for a block offset', refs + span,
      offset + start - block == start, witness=True)

# notify/mutate. A pending add survives arbitrary modify events and regrouping of notifications.
a, b, c, opt_in = Bools('a b c opt_in')
check('I10 notification fold', [], And(Or(Or(a, b), c) == Or(a, Or(b, c)), Or(a, a) == a,
      And(opt_in, Or(a, b)) == Or(And(opt_in, a), And(opt_in, b))))
# enqueue uses promise identity. A finishing predecessor cannot erase the current tail.
tail, finished, captured, live, target = Ints('tail finished captured live target')
check('I11 queue cleanup', [tail > 0, finished > 0, tail != finished],
      If(tail == finished, 0, tail) == tail)
active, deleted, file, excluded, editable = Bools('active deleted file excluded editable')
material = And(live > 0, file, Not(deleted), Not(excluded))
write = And(active, material, live == captured, editable)
check('I12 classification write guard', [captured > 0, write],
      Not(Or(captured != live, deleted, excluded, Not(active), Not(editable), Not(file))))
check('C05 checking ownership only before awaiting', [captured > 0, active, material, editable],
      live == captured, witness=True)
# A live child can be assigned to at most one in-scope row, independently of host return order.
check('I13 unique join', [material, target > 0, captured > 0, captured != target],
      If(live == captured, 1, 0) + If(live == target, 1, 0) <= 1)

# filterRows first intersects scope, type and search. Only the hide-main check has an exception.
scope, kind, query, hide, failed, unknown, non_main = Bools('scope kind query hide failed unknown non_main')
visible = And(scope, kind, query, Not(And(hide, Not(failed), Not(unknown), Not(non_main))))
check('I16 filter intersection', [], visible == And(scope, kind, query, Or(Not(hide), failed, unknown, non_main)))

# Outline generations increase on replacement, even when the original view is reused.
started, replacements, now = Ints('started replacements now')
same_view, same_document = Bools('same_view same_document')
epochs = [started >= 0, replacements >= 0, now == started + replacements, now <= LIMIT]
publish = And(active, same_view, same_document, started == now)
check('I18 outline generation', epochs, Implies(publish, And(active, replacements == 0)))
check('C08 trusting a reused view and document', epochs + [active, same_view, same_document, replacements >= 2],
      replacements == 0, witness=True)

# Applying a role to distinct material identities, independent of the number of historical versions.
distinct, versions = Ints('distinct versions')
main, previously_numbered = Bools('main previously_numbered')
slots = [versions >= distinct, distinct >= 1]
numbered = And(Not(main), distinct > 1)
check('I19 removal of a sibling', slots + [distinct == 1, previously_numbered], Not(numbered))
check('C09 counting versions as siblings', slots + [Not(main)], numbered == (versions > 1), witness=True)

# makeCurrent mutates a prefix, including the failed write. Only that prefix is reloaded.
size, failure, pos, draft, saved = Ints('size failure pos draft saved')
repair = [size > 0, failure >= 0, failure < size, pos >= 0, pos < size, draft != saved]
reloaded = pos < failure + 1
after = If(reloaded, saved, draft)
check('I20 repair rollback', repair, And((after == draft) == (pos > failure),
                                       (after == saved) == (pos <= failure)))
check('C10 reloading the whole group', repair + [pos > failure], saved == draft, witness=True)

# Snapshot a later item before doing any work on the first item in the selection.
at_start, at_turn = Ints('at_start at_turn')
batch = [at_start > 0, at_turn > 0, at_start != at_turn, live == at_turn, active, material, editable]
check('I21 selection snapshot', batch + [captured == at_start], Not(write))
check('C11 late capture', batch + [captured == at_turn], Not(write), witness=True)

# fromJSON succeeds with a new record or restores the old one after a synchronous exception.
ok, before, incoming, identified, parented = Bools('ok before incoming identified parented')
indexed = And(identified, parented)
cached = If(ok, incoming, before)
membership = If(ok, And(indexed, incoming), And(indexed, before))
check('I22 conversion index', [], membership == And(indexed, cached))
check('C12 updating the object cache alone', [ok, indexed, Not(before), incoming],
      And(indexed, before) == And(indexed, cached), witness=True)


# For one normalized key and an arbitrary material q, project the input onto this key.
# Empty prefix: no owners, neither flag set. Appending a different key has no effect.
n, q, first, incoming_group = Ints('n q first incoming_group')
seen_q, seen_other = Bools('seen_q seen_other')
prefix = [n >= 0, (n > 0) == Or(seen_q, seen_other), Implies(And(seen_q, seen_other), n >= 2),
          Implies(n > 0, If(first == q, seen_q, seen_other))]
arrives = incoming_group == q
has_q, has_other = Or(seen_q, arrives), Or(seen_other, Not(arrives))
pair = And(n > 0, Or(first == q, arrives))
uid_after = Or(And(seen_q, n >= 2), pair)
slot_after = Or(And(seen_q, seen_other), And(pair, first != incoming_group))
check('I23 UID owner induction', prefix, uid_after == And(has_q, n + 1 >= 2))
check('I24 role-index owner induction', prefix, slot_after == And(has_q, has_other))
check('C13 marking only the newcomer', prefix + [n == 1, seen_q, Not(arrives)],
      arrives == And(has_q, has_other), witness=True)
check('C14 treating a slot as a UID', prefix + [n == 1, seen_q, arrives],
      uid_after == And(has_q, has_other), witness=True)

# Restore the same source key with a different prefix sum. The saved page must still exist.
new_offset, new_length = Ints('new_offset new_length')
reopen = span + [new_offset >= 0, local < new_length, new_offset + new_length <= 100000]
restored = new_offset + (page - offset)
check('I25 reading position after reorder', reopen,
      And(restored >= new_offset, restored < new_offset + new_length, restored - new_offset == local))
check('C15 restoring an absolute page', reopen + [offset != new_offset], page == restored, witness=True)

# Ordinary PDF text after higher-priority roles have been ruled out. Inputs denote parsed evidence.
title, doi, abstract, later_title, later_abstract = Bools('title doi abstract later_title later_abstract')
article = Or(And(abstract, Or(title, doi)), And(title, doi))
signals = sum(If(value, 1, 0) for value in (title, doi, abstract))
check('I27 independent cover evidence', [], article == (signals >= 2))
merged = And(Or(abstract, later_abstract), Or(title, later_title, doi))
check('C18 combining evidence across pages', [Not(abstract), Not(title), Not(later_title), later_abstract],
      Implies(merged, article), witness=True)

# classifySelected counts parents. A nonempty failure list and a thrown error both fail one action.
done, skipped, errors, processed, issues = Ints('done skipped errors processed issues')
skip, threw = Bools('skip threw')
progress = [done >= 0, skipped >= 0, errors >= 0, done + skipped + errors == processed,
            issues >= 0, Implies(Or(skip, threw), issues == 0), Not(And(skip, threw))]
success = And(Not(skip), Not(threw), issues == 0)
failed_action = Or(threw, issues > 0)
updated = done + If(success, 1, 0) + skipped + If(skip, 1, 0) + errors + If(failed_action, 1, 0)
check('I28 one outcome per selected parent', progress,
      And(updated == processed + 1, Implies(issues > 0, And(Not(success), failed_action))))
check('C19 counting resolved calls as successes', progress + [Not(skip), Not(threw)], success, witness=True)
