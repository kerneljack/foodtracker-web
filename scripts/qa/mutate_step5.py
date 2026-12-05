"""Mutation harness for the sign-in, session and request-handling code (see scripts/qa/README.md).

Each mutation edits one source file under src/server/, runs the relevant test files, reports whether
the suite noticed (some test failed), and restores the original source. A mutation that SURVIVES means
a test is missing (or the mutant is equivalent - read it and decide).

Usage (from anywhere; needs `node` 24 and `pnpm` on PATH):
    python3 scripts/qa/mutate_step5.py                  # all mutations (~10 minutes)
    python3 scripts/qa/mutate_step5.py cookie csrf      # only mutations whose name contains a word

It refuses to run unless src/server/ is committed and unmodified, so that if it is ever interrupted
(Ctrl-C, killed process) `git checkout -- src/server` puts everything back exactly.
"""
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # the repository root
BACKUP = os.path.join(tempfile.mkdtemp(prefix='ft-mutation-'), 'server-orig')
os.chdir(ROOT)

FAST = ['tests/api/auth.test.ts', 'tests/api/cli.test.ts', 'tests/api/config.test.ts',
        'tests/api/rateLimit.test.ts', 'tests/api/sessions-data.test.ts']
PASSWORD = ['tests/api/password.test.ts']


def restore():
    shutil.rmtree('src/server')
    shutil.copytree(BACKUP, 'src/server')


def run(name, path, old, new, files=FAST):
    src = open(path).read()
    if old not in src:
        print(f'!! [{name}] TARGET NOT FOUND: {old[:70]!r}')
        return 'missing'
    open(path, 'w').write(src.replace(old, new, 1))
    try:
        out = subprocess.run(['pnpm', 'exec', 'vitest', 'run', *files], capture_output=True, text=True, timeout=300).stdout
    finally:
        restore()
    tests = [l.strip() for l in out.splitlines() if l.strip().startswith('Tests')]
    summary = tests[0] if tests else out[-200:]
    caught = 'failed' in summary
    print(f"{'caught  ' if caught else 'SURVIVED'} [{name}] {summary}")
    return 'caught' if caught else 'survived'


S = 'src/server/'
M = [
    # --- login ---------------------------------------------------------------------------------
    ('login: skip the dummy verify for unknown users', S + 'app.ts',
     "const ok = await hasher.verify(password, user ? user.passwordHash : await hasher.dummy());",
     "if (!user) return error(c, 401, 'Invalid username or password.');\n    const ok = await hasher.verify(password, user.passwordHash);"),
    ('login: different message for an unknown user', S + 'app.ts',
     "    if (!user || !ok) return error(c, 401, 'Invalid username or password.');",
     "    if (!user || !ok) return error(c, 401, user ? 'Invalid username or password.' : 'No such user.');"),
    # The review's race: counting a failure only AFTER the ~260 ms hash let simultaneous guesses through.
    ('login: attempt counted only after the hash', S + 'app.ts',
     "    const ok = await hasher.verify(password, user ? user.passwordHash : await hasher.dummy());",
     "    limiters.ip.forgive(ip); limiters.username.forgive(username);\n    const ok = await hasher.verify(password, user ? user.passwordHash : await hasher.dummy());\n    if (!user || !ok) { limiters.ip.recordFailure(ip); limiters.username.recordFailure(username); }"),
    ('login: a success stays charged to the address', S + 'app.ts',
     "    limiters.ip.forgive(ip);\n", ""),
    ('login: success also resets the per-IP counter', S + 'app.ts',
     '    limiters.username.reset(pairKey);\n',
     '    limiters.username.reset(pairKey);\n    limiters.ip.reset(ip);\n'),
    ('login: success does not reset the per-username counter', S + 'app.ts',
     '    limiters.username.reset(pairKey);\n',
     ''),
    ('login: lockout checked only AFTER verifying', S + 'app.ts',
     '    const blocked = [limiters.ip.check(ip), limiters.username.check(pairKey), limiters.account.check(username)].find((r) => !r.allowed);\n    if (blocked && !blocked.allowed) {',
     '    const blocked = undefined as ({ allowed: false; retryAfterSeconds: number } | undefined);\n    if (blocked) {'),
    ('login: ignore the per-username limiter', S + 'app.ts',
     '[limiters.ip.check(ip), limiters.username.check(pairKey), limiters.account.check(username)]',
     '[limiters.ip.check(ip), limiters.account.check(username)]'),
    ('login: ignore the per-IP limiter', S + 'app.ts',
     '[limiters.ip.check(ip), limiters.username.check(pairKey), limiters.account.check(username)]',
     '[limiters.username.check(pairKey), limiters.account.check(username)]'),
    ('login: username not lower-cased', S + 'app.ts',
     "const username = rawUsername.trim().toLowerCase();", "const username = rawUsername.trim();"),
    ('login: failures are not recorded', S + 'app.ts',
     '    limiters.ip.recordFailure(ip);\n    limiters.username.recordFailure(pairKey);\n    limiters.account.recordFailure(username);\n',
     ''),
    ('login: no re-hash of weak hashes', S + 'app.ts',
     '      if (upgraded) data.users.updatePasswordHash(user.id, upgraded);\n',
     ''),
    ('login: password length not capped', S + 'app.ts', "password.length > MAX_PASSWORD) {\n      return error(c, 400, 'Enter a username and password.');", "false) {\n      return error(c, 400, 'Enter a username and password.');"),
    # --- cookie --------------------------------------------------------------------------------
    ('cookie: not HttpOnly', S + 'app.ts', "    httpOnly: true,\n", "    httpOnly: false,\n"),
    ('cookie: SameSite=Lax', S + 'app.ts', "sameSite: 'Strict' as const", "sameSite: 'Lax' as const"),
    ('cookie: lifetime 1 day instead of 90', S + 'app.ts',
     "...cookieOptions(SESSION_TTL_MS / 1000)", "...cookieOptions(86400)"),
    ('cookie: no __Host- prefix when secure', S + 'app.ts',
     "setCookie(c, COOKIE_NAME, token, { ...cookieOptions(SESSION_TTL_MS / 1000), ...(config.cookieSecure ? { prefix: 'host' as const } : {}) });",
     "setCookie(c, COOKIE_NAME, token, { ...cookieOptions(SESSION_TTL_MS / 1000) });"),
    ('cookie: reads the un-prefixed name even when secure', S + 'app.ts',
     "const token = config.cookieSecure ? getCookie(c, COOKIE_NAME, 'host') : getCookie(c, COOKIE_NAME);",
     "const token = getCookie(c, COOKIE_NAME) ?? getCookie(c, COOKIE_NAME, 'host');"),
    ('session: stores the raw token, not its hash', S + 'app.ts',
     "data.sessions.create({ tokenHash: sha256(token),", "data.sessions.create({ tokenHash: token,"),
    ('session: accepts any token shape', S + 'app.ts', "return token && SESSION_TOKEN.test(token) ? token : null;", "return token ?? null;"),
    # --- session lifetime ----------------------------------------------------------------------
    ('session: touches the database on EVERY request', S + 'app.ts',
     "if (now - session.lastUsedAt >= SESSION_TOUCH_INTERVAL_MS) {", "if (true) {"),
    ('session: never slides', S + 'app.ts',
     "if (now - session.lastUsedAt >= SESSION_TOUCH_INTERVAL_MS) {", "if (false) {"),
    ('session: cookie not re-sent when touched', S + 'app.ts',
     "      data.sessions.touch(tokenHash, now, now + SESSION_TTL_MS);\n      writeSessionCookie(c, token);", "      data.sessions.touch(tokenHash, now, now + SESSION_TTL_MS);"),
    ('session: expiry ignored (data layer)', S + 'data/sessions.ts', "if (row.expiresAt <= now) {", "if (false) {"),
    ('session: expiry off by one (data layer)', S + 'data/sessions.ts', "if (row.expiresAt <= now) {", "if (row.expiresAt < now) {"),
    ('session: user deleted but session still honoured', S + 'app.ts',
     "    if (!user) {\n      data.sessions.delete(tokenHash);\n      return unauthorized();\n    }", "    if (!user) { return c.json({ error: 'ghost' }, 200); }"),
    ('logout: does not delete the session', S + 'app.ts', "if (token) data.sessions.delete(sha256(token));", ""),
    ('logout: does not clear the cookie', S + 'app.ts', "    clearSessionCookie(c);\n    return c.body(null, 204);", "    return c.body(null, 204);"),
    # --- CSRF / headers ------------------------------------------------------------------------
    ('csrf: Origin check skipped', S + 'app.ts', "if (!isSafeMethod(c.req.method) && !isSameOriginRequest(c, config)) return error(c, 403, 'Cross-origin request blocked.');", ""),
    ('csrf: a missing Origin is accepted', S + 'auth/request.ts',
     "return origin !== undefined && expected !== null && origin === expected;", "return (origin === undefined || origin === expected) && expected !== null;"),
    ('csrf: Sec-Fetch-Site ignored', S + 'auth/request.ts', "if (c.req.header('sec-fetch-site') === 'cross-site') return false;", ""),
    ('csrf: origin compared by prefix', S + 'auth/request.ts', "origin === expected;", "origin?.startsWith(expected) === true;"),
    ('csrf: GET treated as unsafe', S + 'auth/request.ts', "const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);", "const SAFE_METHODS = new Set<string>([]);"),
    ('input: content-type not enforced', S + 'app.ts', "if (!isJsonRequest(c)) return error(c, 415, 'Send JSON (Content-Type: application/json).');", ""),
    ('input: no request size limit at all', S + 'app.ts',
     "app.use('/api/*', (c, next) => (isImportPath(c.req.path) ? limitImport : limitDefault)(c, next));",
     "app.use('/api/*', (c, next) => next());"),
    ('input: size limit is the big import limit for every route', S + 'app.ts',
     "const limitDefault = bodyLimit({ maxSize: MAX_BODY_BYTES.default, onError: tooLarge });",
     "const limitDefault = bodyLimit({ maxSize: MAX_BODY_BYTES.import, onError: tooLarge });"),
    ('input: the import route gets the small limit', S + 'app.ts',
     "const limitImport = bodyLimit({ maxSize: MAX_BODY_BYTES.import, onError: tooLarge });",
     "const limitImport = bodyLimit({ maxSize: MAX_BODY_BYTES.default, onError: tooLarge });"),
    ('headers: CSP allows inline scripts', S + 'auth/headers.ts',
     '"script-src \'self\' \'wasm-unsafe-eval\'",',
     '"script-src \'self\' \'wasm-unsafe-eval\' \'unsafe-inline\'",'),
    ('headers: framing allowed', S + 'auth/headers.ts', "\"frame-ancestors 'none'\",", "\"frame-ancestors 'self'\","),
    ('headers: no nosniff', S + 'auth/headers.ts', "h.set('X-Content-Type-Options', 'nosniff');", ""),
    ('headers: API responses cacheable', S + 'auth/headers.ts', "if (c.req.path.startsWith('/api/')) h.set('Cache-Control', 'no-store');", ""),
    ('headers: no HSTS in production', S + 'auth/headers.ts', "if (config.production) h.set('Strict-Transport-Security', 'max-age=15552000');", ""),
    # --- the gate ------------------------------------------------------------------------------
    ('gate: /api/me bypasses authentication', S + 'app.ts',
     "    const token = readSessionToken(c);\n    const unauthorized = () => {", "    if (c.req.path === '/api/me') return next();\n    const token = readSessionToken(c);\n    const unauthorized = () => {"),
    ('gate: unknown /api paths bypass authentication', S + 'app.ts',
     "    if (!token) return unauthorized();\n\n    const tokenHash", "    if (!token) { if (!['/api/me', '/api/me/password'].includes(c.req.path)) return next(); return unauthorized(); }\n\n    const tokenHash"),
    # --- trusted proxy -------------------------------------------------------------------------
    ('proxy: X-Forwarded-For trusted from any peer', S + 'auth/request.ts',
     "  if (!fromTrustedProxy(c, config)) {\n    warnOnceIfForwarded(c, peer);\n    return peer;\n  }", "  if (false) return peer;"),
    ('proxy: first X-Forwarded-For entry used', S + 'auth/request.ts', ".split(',').at(-1);", ".split(',').at(0);"),
    ('proxy: forwarded value not validated', S + 'auth/request.ts', "return normalizeIp(last) ?? peer;", "return last?.trim() || peer;"),
    ('proxy: IPv4-mapped peer not normalised', S + 'config.ts', "  if (!mapped) return canonical;", "  return canonical;"),
    ('proxy: IPv6 not canonicalised', S + 'config.ts', "    canonical = new URL(`http://[${trimmed}]/`).hostname.slice(1, -1);", "    canonical = trimmed.toLowerCase();"),
    # --- password change -----------------------------------------------------------------------
    ('password: current password not checked', S + 'app.ts',
     "if (!record || !(await hasher.verify(currentPassword, record.passwordHash))) {", "if (!record) {"),
    ('password: other sessions survive a change', S + 'app.ts',
     "    data.sessions.deleteOthersForUser(me.id, c.get('sessionTokenHash')); // other devices must sign in again", ""),
    ('password: this session also killed by a change', S + 'app.ts',
     "data.sessions.deleteOthersForUser(me.id, c.get('sessionTokenHash'));", "data.sessions.deleteAllForUser(me.id);"),
    ('password: attempts not rate limited', S + 'app.ts', "const blocked = limiters.password.check(key);\n    if (!blocked.allowed) {", "const blocked = { allowed: true } as ReturnType<typeof limiters.password.check>;\n    if (!blocked.allowed) {"),
    ('password: failures not counted', S + 'app.ts', "    limiters.password.recordFailure(key); // counted before", "    // counted before"),
    ('password: attempt counted only after the hash', S + 'app.ts',
     "    if (!record || !(await hasher.verify(currentPassword, record.passwordHash))) {",
     "    limiters.password.forgive(key);\n    const okPw = record ? await hasher.verify(currentPassword, record.passwordHash) : false;\n    if (!okPw) limiters.password.recordFailure(key);\n    if (!okPw) {"),
    ('sessions: sign-out-others also ends this session', S + 'app.ts', "const signedOut = data.sessions.deleteOthersForUser(c.get('user').id, c.get('sessionTokenHash'));", "const signedOut = data.sessions.deleteAllForUser(c.get('user').id);"),
    ('password: no minimum length', S + 'app.ts', "newPassword.length < MIN_NEW_PASSWORD ||", "false ||"),
    ('password: may equal the current one', S + 'app.ts', "if (newPassword === currentPassword) return error", "if (false) return error"),
    ('password: may contain the username', S + 'app.ts', "if (newPassword.toLowerCase().includes(me.username)) return error", "if (false) return error"),
    # --- limiter -------------------------------------------------------------------------------
    ('limiter: never blocks', S + 'auth/rateLimit.ts', "if (entry.count >= this.maxFailures) return", "if (false) return"),
    ('limiter: blocks one failure too early', S + 'auth/rateLimit.ts', "if (entry.count >= this.maxFailures) return", "if (entry.count >= this.maxFailures - 1) return"),
    ('limiter: window slides with every failure', S + 'auth/rateLimit.ts', "      entry.count++;\n      return;", "      entry.count++;\n      entry.windowStart = now;\n      return;"),
    ('limiter: forgive takes back everything', S + 'auth/rateLimit.ts', "    if (entry.count <= 1) this.entries.delete(key);", "    if (true) this.entries.delete(key);"),
    ('limiter: unbounded memory', S + 'auth/rateLimit.ts', "if (this.entries.size > this.maxKeys) this.evict(now);", ""),
    # --- config --------------------------------------------------------------------------------
    ('config: production may start without TLS', S + 'config.ts',
     "if (production && !tls) throw", "if (false) throw"),
    ('config: production may start without PUBLIC_ORIGIN', S + 'config.ts', "if (production && !publicOrigin) throw", "if (false) throw"),
    ('config: production may use an insecure cookie', S + 'config.ts', "if (production && cookieSecureRaw?.toLowerCase() === 'false') throw", "if (false) throw"),
    ('config: production may start without a trusted-proxy decision', S + 'config.ts', "} else if (production && !proxyRaw) {", "} else if (false) {"),
    ('config: non-web origin scheme accepted', S + 'config.ts', "if (url.protocol !== 'https:' && url.protocol !== 'http:') {", "if (false) {"),
    # --- CLI -----------------------------------------------------------------------------------
    ('cli: remove works without --yes', S + 'cli.ts', "if (!flags.includes('--yes')) {", "if (false) {"),
    ('cli: reset-password leaves sessions alive', S + 'cli.ts',
     '        return data.sessions.deleteAllForUser(user.id);',
     '        return 0;'),
    ('cli: stores the password unhashed', S + 'cli.ts', "data.users.create({ username, passwordHash: await hasher.hash(password) });", "data.users.create({ username, passwordHash: password });"),
    ('cli: accepts any username', S + 'cli.ts', "if (!USERNAME.test(username)) {", "if (false) {"),
    ('cli: duplicate users overwrite instead of refusing', S + 'cli.ts', "if (data.users.findByUsername(username)) {", "if (false) {"),
    ('cli: password alphabet includes ambiguous characters', S + 'cli.ts', "const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';", "const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';"),
    ('cli: temporary password far too short', S + 'cli.ts', "const TEMP_PASSWORD_LENGTH = 20;", "const TEMP_PASSWORD_LENGTH = 6;"),
    ('cli: biased/low-entropy password source', S + 'cli.ts', "ALPHABET[randomInt(ALPHABET.length)]", "ALPHABET[Date.now() % ALPHABET.length]"),
    # --- sessions data -------------------------------------------------------------------------
    ('sessions: deleteOthers deletes the kept session too', S + 'data/sessions.ts', "and(eq(t.sessions.userId, userId), ne(t.sessions.tokenHash, keepTokenHash))", "eq(t.sessions.userId, userId)"),
    ('sessions: deleteAllForUser hits every user', S + 'data/sessions.ts', "db.delete(t.sessions).where(eq(t.sessions.userId, userId)).run().changes;\n    },\n\n    /** Log a user out everywhere EXCEPT", "db.delete(t.sessions).run().changes;\n    },\n\n    /** Log a user out everywhere EXCEPT"),
    ('sessions: no per-user cap', S + 'app.ts', "    data.sessions.trimForUser(userId, MAX_SESSIONS_PER_USER);\n", ""),
    ('sessions: cap trims by creation, not by last use', S + 'data/sessions.ts', ".orderBy(desc(t.sessions.lastUsedAt), desc(t.sessions.createdAt))", ".orderBy(desc(t.sessions.createdAt))"),
    ('sessions: purge removes live sessions', S + 'data/sessions.ts', "lt(t.sessions.expiresAt, now + 1)", "lt(t.sessions.expiresAt, now + 1e15)"),
    # --- password hashing ----------------------------------------------------------------------
    ('password: fixed salt', S + 'auth/password.ts', "const salt = randomBytes(SALT_BYTES);", "const salt = Buffer.alloc(SALT_BYTES, 7);"),
    ('password: no unicode normalisation', S + 'auth/password.ts', "Buffer.from(password.normalize('NFKC'), 'utf8')", "Buffer.from(password, 'utf8')"),
    ('password: needsRehash never true', S + 'auth/password.ts', "return parsed.memory < CURRENT_PARAMS.memory || parsed.passes < CURRENT_PARAMS.passes || parsed.tag.length < CURRENT_PARAMS.tagLength;", "return false;"),
    ('password: cost far too low', S + 'auth/password.ts', "export const CURRENT_PARAMS = { memory: 65536, passes: 3,", "export const CURRENT_PARAMS = { memory: 1024, passes: 1,"),
    ('password: any parallelism accepted', S + 'auth/password.ts', "parallelism < 1 || parallelism > MAX_PARALLELISM)", "parallelism < 1)"),
    ('password: tag length not checked', S + 'auth/password.ts', "if (salt.length < 8 || tag.length < 16 || tag.length > 64) return null;", ""),
    ('password: verify always true for same-length tags', S + 'auth/password.ts', "return tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);", "return tag.length === parsed.tag.length;"),
    # independent audit 2026-12-01
    ('login: session created although the password changed while it was being checked', S + 'app.ts',
     '      if (!current || current.passwordHash !== verifiedHash) return null;',
     '      if (!current) return null;'),
    ('password: change written although the password changed meanwhile', S + 'app.ts',
     '      if (!current || current.passwordHash !== verifiedHash) return false;',
     '      if (!current) return false;'),
    ('login: no account-wide limit', S + 'app.ts',
     '[limiters.ip.check(ip), limiters.username.check(pairKey), limiters.account.check(username)]',
     '[limiters.ip.check(ip), limiters.username.check(pairKey)]'),
    ('login: failures counted per username only, not per username and address', S + 'app.ts',
     'const pairKey = `${username}\\u0000${ip}`;',
     'const pairKey = username;'),
    ('login: a success wipes the account-wide counter', S + 'app.ts',
     '    limiters.account.forgive(username);',
     '    limiters.account.reset(username);'),
    ('input: body limit runs before the sign-in gate', S + 'app.ts',
     "app.use('/api/*', (c, next) => (isPublic(c) ? limitDefault(c, next) : next()));",
     "app.use('/api/*', (c, next) => (isImportPath(c.req.path) ? limitImport : limitDefault)(c, next));"),
    ('import: no one-at-a-time lock', S + 'app.ts',
     '    if (importing) return c.json',
     '    if (false) return c.json'),
]

# Mutations that need the slow password tests instead of the fast set.
SLOW = {n for n, *_ in M if n.startswith('password: ') and n not in {
    'password: current password not checked', 'password: other sessions survive a change', 'password: this session also killed by a change',
    'password: attempts not rate limited', 'password: failures not counted', 'password: attempt counted only after the hash', 'password: no minimum length', 'password: may equal the current one',
    'password: may contain the username', 'password: change written although the password changed meanwhile'}}

if __name__ == '__main__':
    only = sys.argv[1:]
    dirty = subprocess.run(['git', 'status', '--porcelain', '--', 'src/server'], capture_output=True, text=True).stdout.strip()
    if dirty:
        sys.exit('Refusing to run: src/server/ has uncommitted changes, so a restore could not be trusted.\n'
                 'Commit or stash them first.\n' + dirty)
    node = subprocess.run(['node', '--version'], capture_output=True, text=True).stdout.strip()
    if not node.startswith('v24'):
        sys.exit(f'Needs Node 24 on PATH (found {node or "no node"}). ')
    shutil.copytree('src/server', BACKUP)
    results = {'caught': 0, 'survived': 0, 'missing': 0}
    survivors = []
    for name, path, old, new in M:
        if only and not any(o in name for o in only):
            continue
        r = run(name, path, old, new, PASSWORD if name in SLOW else FAST)
        results[r] += 1
        if r != 'caught':
            survivors.append(name)
    restore()
    shutil.rmtree(os.path.dirname(BACKUP), ignore_errors=True)
    print()
    print(results)
    if survivors:
        print('NOT CAUGHT:')
        for s in survivors:
            print('  -', s)
