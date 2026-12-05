"""Mutation harness for the data API code: routes, validation, the data layer (see scripts/qa/README.md). Same mechanics as mutate_step5.py.

Each mutation edits one file under src/server/, runs the API test files, reports whether a test failed,
and restores the source. SURVIVED = a test is missing (or the mutant is equivalent: read it and decide).

    python3 scripts/qa/mutate_step6.py              # all
    python3 scripts/qa/mutate_step6.py import copy  # only names containing a word

Refuses to run unless src/server/ is committed and unmodified (so `git checkout -- src/server` always recovers).
"""
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # the repository root
BACKUP = os.path.join(tempfile.mkdtemp(prefix='ft-mutation6-'), 'server-orig')
os.chdir(ROOT)

TESTS = ['tests/api/routes-behaviour.test.ts', 'tests/api/routes-validation.test.ts', 'tests/api/routes-isolation.test.ts',
         'tests/api/import-export.test.ts', 'tests/api/data-isolation.test.ts', 'tests/api/data-behavior.test.ts', 'tests/api/import-limits.test.ts', 'tests/api/import-merge.test.ts']


def restore():
    shutil.rmtree('src/server')
    shutil.copytree(BACKUP, 'src/server')


def run(name, path, old, new):
    src = open(path).read()
    if old not in src:
        print(f'!! [{name}] TARGET NOT FOUND: {old[:70]!r}')
        return 'missing'
    open(path, 'w').write(src.replace(old, new, 1))
    try:
        out = subprocess.run(['pnpm', 'exec', 'vitest', 'run', *TESTS], capture_output=True, text=True, timeout=600).stdout
    finally:
        restore()
    tests = [l.strip() for l in out.splitlines() if l.strip().startswith('Tests')]
    summary = tests[0] if tests else out[-200:]
    caught = 'failed' in summary
    print(f"{'caught  ' if caught else 'SURVIVED'} [{name}] {summary}")
    return 'caught' if caught else 'survived'


S = 'src/server/'
R = S + 'routes/'
D = S + 'data/'
V = S + 'validation/'
M = [
    # --- the merge import (src/server/data/merge.ts) -------------------------------------------------------
    ('merge: categories not recognised by name', D + 'merge.ts', "const sameName = categoryByName.get(lowerKey(c.name));", "const sameName = undefined;"),
    ('merge: matched category takes the file\'s position', D + 'merge.ts', ".set({ name: c.name, isCustom: c.isCustom })", ".set({ name: c.name, isCustom: c.isCustom, sortOrder: c.sortOrder })"),
    ('merge: new category keeps the file\'s position', D + 'merge.ts', "sortOrder: nextSort++, createdDate: c.createdDate }).run();", "sortOrder: c.sortOrder, createdDate: c.createdDate }).run();"),
    ('merge: foods not recognised by name', D + 'merge.ts', "const sameNameId = !sameId && !f.isDeleted ? activeFoodByName.get(lowerKey(f.name)) : undefined;", "const sameNameId = undefined as string | undefined;"),
    ('merge: an archived file food matches an active one by name', D + 'merge.ts', "const sameNameId = !sameId && !f.isDeleted ? activeFoodByName", "const sameNameId = !sameId ? activeFoodByName"),
    ('merge: a matched food keeps ours (existing wins)', D + 'merge.ts', "carbsPer100g: f.carbsPer100g,\n          fatPer100g: f.fatPer100g,\n          proteinPer100g: f.proteinPer100g,\n          fiberPer100g: f.fiberPer100g,\n          isDeleted: f.isDeleted,\n          // the file may not carry", "carbsPer100g: existing.carbsPer100g,\n          fatPer100g: f.fatPer100g,\n          proteinPer100g: f.proteinPer100g,\n          fiberPer100g: f.fiberPer100g,\n          isDeleted: f.isDeleted,\n          // the file may not carry"),
    ('merge: a matched food keeps its old facts as well', D + 'merge.ts', "tx.delete(t.nutrientFact).where(and(eq(t.nutrientFact.userId, userId), eq(t.nutrientFact.foodId, targetId))).run();", ""),
    ('merge: a fact id used by another food is reused', D + 'merge.ts', "const id = factIds.has(n.id) ? clock.newId() : n.id;", "const id = n.id;"),
    ('merge: ingredients keep the file\'s food id', D + 'merge.ts', "const foodId = foodMap.get(i.foodID);", "const foodId = i.foodID;"),
    ('merge: an entry keeps the file\'s category id', D + 'merge.ts', "const categoryId = categoryMap.get(e.categoryID);", "const categoryId = e.categoryID;"),
    ('merge: an entry keeps the file\'s food id', D + 'merge.ts', "const foodId = e.foodID ? foodMap.get(e.foodID) : null;", "const foodId = e.foodID ?? null;"),
    ('merge: a matched entry is not updated', D + 'merge.ts', "tx.update(t.mealEntry).set(fields)", "tx.update(t.mealEntry).set({ updatedDate: e.updatedDate })"),
    ('merge: not validated', D + 'transfer.ts', "validateExport(dto);\n      return translateConstraintErrors(() => db.transaction((tx) => mergeIntoUser", "return translateConstraintErrors(() => db.transaction((tx) => mergeIntoUser"),
    ('merge: not in a transaction', D + 'transfer.ts', "db.transaction((tx) => mergeIntoUser(tx, userId, dto, clock))", "mergeIntoUser(db, userId, dto, clock)"),
    ('merge: route skips the size limits', R + 'transfer.ts', "checkImportLimits(dto);\n    return c.json({ merged", "return c.json({ merged"),
    ('merge: route has the small body limit', S + 'app.ts',
     "path === '/api/import' || path === '/api/import/merge'",
     "path === '/api/import'"),
    ('merge: counts not scoped to the user', D + 'transfer.ts', "db.select({ n: count() }).from(table).where(eq(table.userId, userId)).get()?.n ?? 0", "db.select({ n: count() }).from(table).get()?.n ?? 0"),
    # --- user scoping in the new data-layer code ---------------------------------------------------
    ('transfer: export categories not filtered by user', D + 'transfer.ts',
     "          .from(t.mealCategory)\n          .where(eq(t.mealCategory.userId, userId))\n          .orderBy",
     "          .from(t.mealCategory)\n          .orderBy"),
    ('transfer: export entries not filtered by user', D + 'transfer.ts',
     ".from(t.mealEntry).where(eq(t.mealEntry.userId, userId)).orderBy(asc(t.mealEntry.date)",
     ".from(t.mealEntry).orderBy(asc(t.mealEntry.date)"),
    ('transfer: import deletes every user\'s entries', D + 'transfer.ts',
     "tx.delete(t.mealEntry).where(eq(t.mealEntry.userId, userId)).run();", "tx.delete(t.mealEntry).run();"),
    ('transfer: import deletes every user\'s foods', D + 'transfer.ts',
     "tx.delete(t.foodItem).where(eq(t.foodItem.userId, userId)).run();", "tx.delete(t.foodItem).run();"),
    ('transfer: import deletes every user\'s categories', D + 'transfer.ts',
     "tx.delete(t.mealCategory).where(eq(t.mealCategory.userId, userId)).run();", "tx.delete(t.mealCategory).run();"),
    ('transfer: import deletes every user\'s recipes', D + 'transfer.ts',
     "tx.delete(t.recipe).where(eq(t.recipe.userId, userId)).run();", "tx.delete(t.recipe).run();"),
    ('transfer: import deletes every user\'s facts', D + 'transfer.ts',
     "tx.delete(t.nutrientFact).where(eq(t.nutrientFact.userId, userId)).run();", "tx.delete(t.nutrientFact).run();"),
    ('transfer: import skips validateExport', D + 'transfer.ts', "      validateExport(dto);\n", ""),
    ('transfer: import not in a transaction (deletes then inserts)', D + 'transfer.ts',
     "        db.transaction((tx) => {\n          tx.delete(t.mealEntry)", "        ((fn: (tx: typeof db) => void) => fn(db))((tx) => {\n          tx.delete(t.mealEntry)"),
    ('transfer: archived ingredient foods left out of the partial export', D + 'transfer.ts',
     "!f.isDeleted || usedFoodIds.has(f.id)", "!f.isDeleted"),
    ('transfer: partial export includes entries', D + 'transfer.ts', "scope === 'full'\n            ? hydrateEntries", "true\n            ? hydrateEntries"),
    ('transfer: partial export includes archived recipes', D + 'transfer.ts',
     "scope === 'full' ? allRecipes : allRecipes.filter((r) => !r.isDeleted)", "allRecipes"),
    ('transfer: import loses gramsPerCup', D + 'transfer.ts', "gramsPerCup: f.gramsPerCup ?? 0", "gramsPerCup: 0"),
    ('transfer: import loses enteredUnit', D + 'transfer.ts', "enteredUnit: portionUnitFromRaw(e.enteredUnit),", "enteredUnit: 'g',"),
    ('transfer: import loses notes', D + 'transfer.ts', "notes: e.notes ?? null,", "notes: null,"),
    ('transfer: no default categories after an empty import', D + 'transfer.ts',
     "if (dto.mealCategories.length === 0) ensureDefaultCategories", "if (false) ensureDefaultCategories"),
    ('entries.copy: source not filtered by user', D + 'entries.ts',
     "                eq(t.mealEntry.userId, userId),\n                eq(t.mealEntry.categoryId, input.sourceCategoryId),",
     "                eq(t.mealEntry.categoryId, input.sourceCategoryId),"),
    ('entries.copy: source category ignored', D + 'entries.ts',
     "                eq(t.mealEntry.categoryId, input.sourceCategoryId),\n", ""),
    ('entries.copy: range end inclusive', D + 'entries.ts', "lt(t.mealEntry.date, input.toMs),\n              ),\n            )\n            // The order", "lt(t.mealEntry.date, input.toMs + 1),\n              ),\n            )\n            // The order"),
    ('entries.copy: target category not checked up front', D + 'entries.ts', "if (!target) throw new DataError", "if (false) throw new DataError"),
    ('entries.copy: time of day lost', D + 'entries.ts', "date: input.targetDayStartMs + (row.date - input.fromMs),", "date: input.targetDayStartMs,"),
    ('entries.copy: notes dropped', D + 'entries.ts', "                notes: row.notes,\n                createdDate,", "                notes: null,\n                createdDate,"),
    ('entries.copy: entered unit dropped', D + 'entries.ts',
     '                enteredUnit: row.enteredUnit,\n                enteredServings',
     "                enteredUnit: 'g',\n                enteredServings"),
    ('entries.copy: recipe dropped', D + 'entries.ts', "recipeId: row.recipeId,\n              })", "recipeId: null,\n              })"),
    ('entries.copy: no cap on how many are copied', D + 'entries.ts', "if (source.length > MAX_COPY_ENTRIES) {", "if (false) {"),
    ('entries.copy: cap off by one', D + 'entries.ts', "if (source.length > MAX_COPY_ENTRIES) {", "if (source.length >= MAX_COPY_ENTRIES) {"),
    ('entries.copy: order not kept', D + 'entries.ts', "const createdDate = now + index;", "const createdDate = now;"),
    ('entries.search: oldest instead of newest', D + 'entries.ts', ".orderBy(desc(t.mealEntry.date), desc(t.mealEntry.createdDate)", ".orderBy(asc(t.mealEntry.date), desc(t.mealEntry.createdDate)"),
    ('entries.search: case-sensitive', D + 'entries.ts', "const needle = lowerKey(query);", "const needle = query;"),
    ('entries.search: recipes not searched', D + 'entries.ts', "names.set(`r:${r.id}`, lowerKey(r.name));", ""),
    ('entries.search: foods not filtered by user', D + 'entries.ts',
     ".from(t.foodItem).where(eq(t.foodItem.userId, userId)).all()) {\n        names.set(`f:", ".from(t.foodItem).all()) {\n        names.set(`f:"),
    ('entries.search: entries not filtered by user', D + 'entries.ts',
     ".from(t.mealEntry)\n        .where(eq(t.mealEntry.userId, userId))\n        .orderBy(desc", ".from(t.mealEntry)\n        .orderBy(desc"),
    ('foods.update: not translated again', D + 'foods.ts', "      return translateConstraintErrors(() =>\n        db.transaction((tx) => {\n          const set:", "      return ((f) => f())(() =>\n        db.transaction((tx) => {\n          const set:"),
    # --- routes ---------------------------------------------------------------------------------------
    ('route: PATCH category lets built-ins be renamed', R + 'categories.ts', "if (!existing.isCustom) throw", "if (false) throw"),
    ('route: category name conflict ignored on create', R + 'categories.ts', "if (data.categories.isNameTaken(userId, input.name)) throw", "if (false) throw"),
    ('route: no-fallback delete answers 204', R + 'categories.ts', "      case 'no-fallback':\n        throw", "      case 'no-fallback':\n        return c.body(null, 204);\n        throw"),
    ('route: food GET by id not 404 for unknown', R + 'foods.ts', "    if (!food) throw notFound('That food');\n    return c.json(food);", "    return c.json(food);"),
    ('route: food q filter case-sensitive', R + 'foods.ts', "lowerKey(f.name).includes(needle)", "f.name.includes(q ?? '')"),
    ('route: food duplicate name allowed', R + 'foods.ts', "if (data.foods.isNameTaken(userId, input.name)) throw", "if (false) throw"),
    ('route: archive of unknown food answers 204', R + 'foods.ts', "if (!data.foods.archive(userIdOf(c), pathId(c))) throw notFound('That food');", "data.foods.archive(userIdOf(c), pathId(c));"),
    ('route: recipe totals use the wrong weight', R + 'recipes.ts',
     'recipeScaledNutrientFacts(recipe, recipeCookedWeightGrams(recipe))',
     'recipeScaledNutrientFacts(recipe, 100)'),
    ('route: recipe list shows archived', R + 'recipes.ts', "data.recipes.listActive(userIdOf(c))", "data.recipes.listAll(userIdOf(c))"),
    ('route: entries list uses user id from the query', R + 'entries.ts', "data.entries.listBetween(userIdOf(c), from, to)", "data.entries.listBetween(c.req.query('user') ?? userIdOf(c), from, to)"),
    ('route: entry range check removed', R + 'entries.ts', "checkRange(from, to, LIMITS.maxRangeMs, 'The date range');", ""),
    ('route: search blank allowed', R + 'entries.ts', "if (q.length === 0) throw badRequest('Enter something to search for.');", ""),
    ('route: copy skips the category 404 check', R + 'entries.ts', "if (!data.categories.get(userId, input.sourceCategoryId) || !data.categories.get(userId, input.targetCategoryId)) {", "if (false) {"),
    ('route: entry delete of unknown answers 204', R + 'entries.ts', "if (!data.entries.delete(userIdOf(c), pathId(c))) throw notFound('That entry');", "data.entries.delete(userIdOf(c), pathId(c));"),
    ('route: import skips the size limits', R + 'transfer.ts', "    checkImportLimits(dto);\n", ""),
    ('route: import skips the content-type check', R + 'transfer.ts', "if (!isJsonRequest(c)) throw", "if (false) throw"),
    ('route: export scope defaults to full', R + 'transfer.ts', "if (scope === undefined || !EXPORT_SCOPES", "if (!EXPORT_SCOPES"),
    ('route: import mutation as GET', R + 'transfer.ts', "app.post('/api/import'", "app.get('/api/import'"),
    ('route: archive food as GET', R + 'foods.ts', "app.post('/api/foods/:id/archive'", "app.get('/api/foods/:id/archive'"),
    ('route: routes registered before the gate', S + 'app.ts',
     "  // ---- authentication gate: EVERYTHING else under /api",
     "  registerUserDataRoutes(app, data, clock.now);\n  // ---- authentication gate: EVERYTHING else under /api"),
    # --- validation -----------------------------------------------------------------------------------
    ('validation: non-finite numbers pass', V + 'primitives.ts', "typeof value !== 'number' || !Number.isFinite(value)", "typeof value !== 'number'"),
    ('validation: number range unchecked', V + 'primitives.ts', "if (value < min || value > max) throw", "if (false) throw"),
    ('validation: NUL allowed in text', V + 'primitives.ts', "  if (value.includes('\\0')) throw badRequest(`${label} contains an invalid character.`);\n  const trimmed = value.trim();\n  if (trimmed.length === 0) throw", "  const trimmed = value.trim();\n  if (trimmed.length === 0) throw"),
    ('validation: text length unchecked', V + 'primitives.ts', "  if (trimmed.length > max) throw badRequest(`${label} must be at most ${max} characters.`);\n  return trimmed;", "  return trimmed;"),
    ('validation: notes length unchecked', V + 'primitives.ts', "  if (trimmed.length > max) throw badRequest(`${label} must be at most ${max} characters.`);\n  return trimmed.length === 0", "  return trimmed.length === 0"),
    ('validation: uuid not canonical', V + 'primitives.ts', "const id = typeof value === 'string' ? normalizeUuid(value) : null;", "const id = typeof value === 'string' ? value.toLowerCase() : null;"),
    ('validation: instant not integer', V + 'primitives.ts', "const n = integer(value, label, MIN_INSTANT, MAX_INSTANT);", "const n = number(value, label, MIN_INSTANT, MAX_INSTANT);"),
    ('validation: instant range widened', V + 'primitives.ts', "export const MAX_INSTANT = Date.UTC(2999, 11, 31);", "export const MAX_INSTANT = Number.MAX_SAFE_INTEGER;"),
    ('validation: query instant allows junk', V + 'primitives.ts', "/^\\d{1,16}$/.test(raw)", "true"),
    ('validation: array length unchecked', V + 'primitives.ts', "if (value.length > maxItems) throw", "if (false) throw"),
    ('validation: nutrient unit unchecked', V + 'inputs.ts', "typeof unit !== 'string' || !NUTRIENT_UNIT_OPTIONS.includes(unit)", "typeof unit !== 'string'"),
    ('validation: food macros may be omitted', V + 'inputs.ts', "number(field(body, 'fiberPer100g'), 'Fiber', 0, LIMITS.per100g)", "(field(body, 'fiberPer100g') as number) ?? 0"),
    ('validation: zero portion allowed', V + 'inputs.ts', "if (grams <= 0) throw", "if (grams < 0) throw"),
    ('validation: entry XOR dropped', V + 'inputs.ts', "if (hasFood === hasRecipe) throw", "if (false) throw"),
    ('validation: range order unchecked', V + 'inputs.ts', "if (fromMs >= toMs) throw", "if (false) throw"),
    ('validation: range width unchecked', V + 'inputs.ts', "if (toMs - fromMs > maxMs) throw", "if (false) throw"),
    ('validation: copy range uses wide limit', V + 'inputs.ts', "checkRange(fromMs, toMs, LIMITS.maxCopyRangeMs, 'The source day');", "checkRange(fromMs, toMs, LIMITS.maxRangeMs, 'The source day');"),
    ('validation: body copies the client\'s id', V + 'inputs.ts', "    name: text(field(body, 'name'), 'The name', LIMITS.name),\n    carbsPer100g", "    ...(body as object),\n    name: text(field(body, 'name'), 'The name', LIMITS.name),\n    carbsPer100g"),
    ('limits: entry count unchecked', V + 'importLimits.ts', "checkCount(dto.mealEntries.length, L.entries, 'diary entries');", ""),
    ('limits: facts per food unchecked', V + 'importLimits.ts', "checkCount(f.nutrientFacts.length, L.factsPerFood", "checkCount(0, L.factsPerFood"),
    ('limits: notes length unchecked', V + 'importLimits.ts', "checkLength(e.notes, L.notes,", "checkLength('', L.notes,"),
    ('limits: food name length unchecked', V + 'importLimits.ts', "checkLength(f.name, L.name,", "checkLength('', L.name,"),
    ('app: RequestError status ignored', S + 'app.ts', "return c.json({ error: err.message }, err.status);", "return c.json({ error: err.message }, 400);"),
    ('app: DataError becomes 500', S + 'app.ts', "if (err instanceof DataError) {", "if (false as boolean) {"),
]

if __name__ == '__main__':
    only = sys.argv[1:]
    dirty = subprocess.run(['git', 'status', '--porcelain', '--', 'src/server'], capture_output=True, text=True).stdout.strip()
    if dirty:
        sys.exit('Refusing to run: src/server/ has uncommitted changes.\n' + dirty)
    node = subprocess.run(['node', '--version'], capture_output=True, text=True).stdout.strip()
    if not node.startswith('v24'):
        sys.exit(f'Needs Node 24 on PATH (found {node or "no node"}).')
    shutil.copytree('src/server', BACKUP)
    results = {'caught': 0, 'survived': 0, 'missing': 0}
    survivors = []
    for name, path, old, new in M:
        if only and not any(o in name for o in only):
            continue
        r = run(name, path, old, new)
        results[r] += 1
        if r != 'caught':
            survivors.append(name)
    restore()
    shutil.rmtree(os.path.dirname(BACKUP), ignore_errors=True)
    print()
    print(results)
    for s in survivors:
        print('  NOT CAUGHT -', s)
