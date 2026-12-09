// The deployment files are not BUILT by the test suite (that needs Docker), so these
// tests pin what they must say: the hardening in docker-compose.yml, the shape of the Dockerfile, the
// firewall rules (run in dry-run mode and replayed against sample packets), and the scripts' safety
// settings. Building and running them on the Pi is still the real test.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
/** Every temporary folder these tests make is inside this one, which is removed when the file's tests end. */
const scratch = mkdtempSync(join(tmpdir(), 'foodtracker-deploy-tests-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const compose = read('docker-compose.yml');
const dockerfile = read('Dockerfile');
const envExample = read('.env.example');
const nginx = read('deploy/nginx-foodtracker.conf');
const lines = (text: string) => text.split('\n').filter((l) => !l.trim().startsWith('#'));

describe('docker-compose.yml: the hardening from DEPLOYMENT-CHECKLIST.md', () => {
  const active = lines(compose).join('\n');

  it('runs unprivileged, read-only, with no capabilities and no escalation', () => {
    expect(active).toMatch(/^\s*user: "10001:10001"$/m);
    expect(active).toMatch(/^\s*read_only: true$/m);
    expect(active).toMatch(/^\s*cap_drop: \[ALL\]$/m);
    expect(active).toContain('no-new-privileges:true');
    expect(active).not.toMatch(/privileged:|network_mode:|pid: host|cap_add|devices:/);
  });

  it('publishes the port on the Pi\'s LAN address only, never on every interface', () => {
    const ports = active.split('\n').filter((l) => /^\s+- ".*APP_PORT.*"\s*$/.test(l));
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatch(/- "\$\{PI_LAN_IP:\?[^}]+\}:\$\{APP_PORT:-8443\}:\$\{APP_PORT:-8443\}"/); // address:port:port, address required
    expect(active).not.toContain('0.0.0.0');
    expect(active.split('\n').filter((l) => /^\s+- "?\d+:\d+"?\s*$/.test(l))).toEqual([]); // no bare "8443:8443"
  });

  it('has exactly one writable mount (the data volume); the certificates and the resolver file are read-only', () => {
    const service = active.slice(active.indexOf('\n    volumes:\n'));
    const mounts = service.slice(0, service.indexOf('\n\n', 1)).split('\n').filter((l) => /^\s+- /.test(l));
    expect(mounts.map((m) => m.trim())).toEqual([
      '- foodtracker-data:/data',
      '- ${TLS_CERT_DIR:?set TLS_CERT_DIR in .env}:/certs:ro',
      '- ./deploy/container-resolv.conf:/etc/resolv.conf:ro',
    ]);
  });

  it("blocks name lookups from the container: its resolv.conf points only at its own loopback (Docker's resolver would pass them on)", () => {
    const resolv = lines(read('deploy/container-resolv.conf')).filter((l) => l.trim() !== '');
    expect(resolv.filter((l) => l.startsWith('nameserver'))).toEqual(['nameserver 127.0.0.1']);
    expect(resolv.join('\n')).not.toMatch(/^(search|domain)\b/m);
    expect(active).not.toMatch(/^\s+dns(_search|_opt)?:/m); // Compose's own DNS settings would bring Docker's resolver back
  });

  it("the server makes no outbound requests or name lookups (what makes blocking the container's DNS safe)", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : []));
    const outbound = /\bfetch\(|['"]node:dns['"]|['"]dns['"]|\bhttps?\.(request|get)\(|\bnet\.connect|\btls\.connect|\bcreateConnection\(|['"]undici['"]/; // node:net's isIP and types are fine
    const offenders = [...files('src/server'), ...files('src/domain')].flatMap((f) =>
      read(f).split('\n').flatMap((l, i) => (!/^\s*(\/\/|\*)/.test(l) && outbound.test(l) ? [`${f}:${i + 1}: ${l.trim()}`] : [])),
    );
    expect(offenders).toEqual([]);
  });

  it('sets the production environment the server insists on, and takes the gateway from GATEWAY_IP', () => {
    for (const setting of ['NODE_ENV: production', 'DATA_DIR: /data', 'TLS_CERT_FILE: /certs/app.crt', 'TLS_KEY_FILE: /certs/app.key']) expect(active).toContain(setting);
    expect(active).toMatch(/PUBLIC_ORIGIN: \$\{PUBLIC_ORIGIN:\?/);
    expect(active).toMatch(/TRUSTED_PROXY_IP: \$\{GATEWAY_IP:\?/);
    expect(active).not.toMatch(/COOKIE_SECURE/); // forbidden in production
  });

  it('tags the image with IMAGE_TAG, limits memory and process count, and caps the logs', () => {
    expect(active).toContain('image: foodtracker-web:${IMAGE_TAG:-dev}');
    expect(active).toMatch(/mem_limit: \$\{MEM_LIMIT:-1g\}/);
    expect(active).toMatch(/pids_limit: \d+/);
    expect(active).toMatch(/max-size: "10m"/);
  });

  it('names the bridge exactly as the firewall script expects, and .env.example covers every required variable', () => {
    const bridge = /com\.docker\.network\.bridge\.name: (\S+)/.exec(active)![1];
    expect(read('scripts/firewall.sh')).toContain(`BRIDGE="\${BRIDGE:-${bridge}}"`);
    for (const [, name] of compose.matchAll(/\$\{([A-Z_]+):\?/g)) expect(envExample, `${name} missing from .env.example`).toMatch(new RegExp(`^${name}=`, 'm'));
  });

  it('uses the same user id as the image', () => {
    expect(dockerfile).toMatch(/USER 10001:10001/);
    expect(dockerfile).toMatch(/--uid 10001/);
  });
});

/**
 * The names at the project root that belong to the project. In a git checkout: what git tracks, so a local `.env`, an editor folder
 * or other untracked files never count. Inside the image build there is no `.git` (and `.dockerignore` has already filtered
 * the build context), so everything there counts.
 */
function rootEntries(): string[] {
  if (!existsSync('.git')) return readdirSync('.');
  const tracked = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  if (tracked.status !== 0) throw new Error(`git ls-files failed: ${tracked.stderr}`);
  return [...new Set(tracked.stdout.split('\0').filter(Boolean).map((path) => path.split('/')[0]!))];
}

describe('Dockerfile', () => {
  const stage = (name: string) => dockerfile.split(/^FROM /m).find((s) => s.includes(` AS ${name}\n`)) ?? '';
  const runtime = stage('runtime');

  it('is multi-stage: install, check, test and build in a throwaway stage; production dependencies only at runtime', () => {
    expect(dockerfile.match(/^FROM /gm)).toHaveLength(3);
    expect(stage('build')).toMatch(/pnpm install --frozen-lockfile\n/);
    expect(stage('build')).toMatch(/pnpm typecheck && pnpm test && pnpm exec vite build/);
    expect(stage('deps')).toMatch(/pnpm install --frozen-lockfile --prod/);
    expect(stage('deps')).toContain('better-sqlite3'); // proves the driver loads on this CPU
  });

  it('copies every build or config file AND folder at the project root into the build stage (a missing one only fails inside the image build)', () => {
    // vite.config.ts imports ./vite-ocr-plugin.ts: tests and typecheck passed here, and the image build failed because the
    // Dockerfile copies files by name. Any new root file or folder the build needs must be named in a COPY line, or be listed here as
    // not needed.
    const notNeeded = new Set(['.gitignore', '.dockerignore', 'LICENSE', 'docs', 'node_modules', 'dist', 'test-results', 'playwright-report', 'data', '.git']); // plus documents (*.md), which the build does not read
    const copied = [...stage('build').matchAll(/^COPY (.+)$/gm)].flatMap((m) => (m[1] as string).split(/\s+/).slice(0, -1)); // the last word is the destination
    const covers = (name: string) => copied.some((pattern) => new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(name));
    const missing = rootEntries()
      .filter((name) => !name.endsWith('.md') && !notNeeded.has(name))
      .filter((name) => !covers(name));
    expect(missing, 'root files or folders the Dockerfile build stage does not COPY').toEqual([]);
  });

  it('keeps tests, dev tools and the package manager out of the runtime image', () => {
    expect(runtime).not.toMatch(/pnpm|COPY tests|COPY src\/client|playwright|vitest/);
    expect(runtime).toMatch(/COPY --from=deps \/app\/node_modules/);
    expect(runtime).toMatch(/COPY --from=build \/app\/dist\/client/);
    expect(runtime).toMatch(/COPY drizzle \.\/drizzle/); // migrations run at start
    expect(runtime).toMatch(/COPY src\/domain/);
    expect(runtime).toMatch(/COPY src\/server/);
  });

  it('deletes npm, corepack and Yarn from the runtime image (never run there; scanners report their packages)', () => {
    expect(runtime).toMatch(/rm -rf [^\n]*\/usr\/local\/lib\/node_modules\/npm [^\n]*\/usr\/local\/lib\/node_modules\/corepack [^\n]*\/opt\/yarn-v\*/);
    expect(runtime).toMatch(/rm -f [^\n]*\/usr\/local\/bin\/npm [^\n]*\/usr\/local\/bin\/npx [^\n]*\/usr\/local\/bin\/corepack [^\n]*\/usr\/local\/bin\/yarn /);
    expect(runtime).not.toMatch(/docker-entrypoint\.sh *(\n|&|\\)/); // the entrypoint stays
    expect(runtime.indexOf('node_modules/npm')).toBeLessThan(runtime.indexOf('USER 10001:10001')); // done as root, before dropping to the unprivileged user
    // and nothing that runs in the container needs them
    const compose = read('docker-compose.yml');
    expect(compose).not.toMatch(/\bnpm\b|\bnpx\b|corepack|\byarn\b/);
    expect(runtime).not.toMatch(/CMD[^\n]*(npm|npx|yarn|corepack)/);
  });

  it('runs the server directly, as the unprivileged user, with a private data directory', () => {
    expect(runtime).toMatch(/CMD \["node", "src\/server\/main\.ts"\]/);
    expect(runtime).toMatch(/chmod 700 \/data/);
    expect(runtime).toMatch(/--shell \/usr\/sbin\/nologin/);
    expect(runtime.indexOf('USER 10001:10001')).toBeGreaterThan(runtime.indexOf('COPY src/server')); // everything copied as root, run as nobody
  });

  it('downloads nothing but pnpm (hash-checked by `npm ci`, scripts off) and never pipes a download into a shell', () => {
    const code = dockerfile.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    expect(code).not.toMatch(/curl|wget|\bADD https?:|\| *(ba)?sh/);
    expect(code.match(/npm ci --ignore-scripts/g)).toHaveLength(2);
    expect(read('package.json')).toContain('"packageManager": "pnpm@12.9.1"');
  });
});

describe('scripts', () => {
  for (const file of ['deploy.sh', 'scripts/firewall.sh', 'scripts/backup.sh', 'scripts/restore.sh', 'scripts/audit.sh', 'scripts/trivy.sh', 'scripts/install-units.sh']) {
    it(`${file} is executable, stops on the first error, and has valid syntax`, () => {
      expect(statSync(file).mode & 0o111, 'not executable').not.toBe(0);
      expect(read(file)).toMatch(/^set -euo pipefail$/m);
      expect(spawnSync('bash', ['-n', file]).status).toBe(0);
    });
  }

  it('deploy.sh builds with the commit as the tag, waits for health and prints the rollback command', () => {
    const script = read('deploy.sh');
    expect(script).toContain('git pull --ff-only');
    expect(script).toContain('git rev-parse --short=12 HEAD');
    expect(script).toMatch(/export IMAGE_TAG=/);
    expect(script).toContain('docker compose build');
    expect(script).toContain('docker compose up -d');
    expect(script).toMatch(/IMAGE_TAG=\$\{PREVIOUS\} docker compose up -d --no-build/);
  });

  it('backup.sh uses the online backup and warns when nothing leaves the Pi; restore.sh asks first and keeps a copy', () => {
    const backup = read('scripts/backup.sh');
    expect(backup).toContain('src/server/backup.ts');
    expect(backup).not.toMatch(/cp .*foodtracker\.db(?!\w)/); // never a plain copy of the live file
    expect(backup).toContain('WARNING: BACKUP_RSYNC_DEST is not set');
    const restore = read('scripts/restore.sh');
    expect(restore).toContain("Type 'restore' to continue");
    expect(restore).toContain('before-restore-');
    expect(restore).not.toMatch(/-v "\$FILE/); // the backup is private to root: mounting it would be unreadable to the container's user
    expect(restore).toMatch(/< "\$FILE"/); // it goes in on standard input
    expect(restore).toContain('node src/server/restoreCheck.ts /data/restore-incoming.db'); // checked (tests/api/restore-check.test.ts) before the current database is touched
    expect(restore.indexOf('restoreCheck.ts')).toBeLessThan(restore.indexOf('rm -f /data/foodtracker.db'));
    expect(restore.indexOf('DELETE FROM sessions')).toBeGreaterThan(restore.indexOf('restoreCheck.ts')); // after the checks...
    expect(restore.indexOf('DELETE FROM sessions')).toBeLessThan(restore.indexOf('rm -f /data/foodtracker.db')); // ...and before the current database is replaced
    expect(restore).toContain('docker compose stop app');
    expect(restore).toContain('run this as the user who owns them'); // a file the user cannot see is explained, not met with the usage line
    // it restores with the image that is actually running (deploy.sh tags builds with the commit; .env's IMAGE_TAG would be 'dev')
    expect(restore).toContain("docker inspect --format '{{.Config.Image}}' foodtracker");
    expect(restore).toMatch(/export IMAGE_TAG="\$running"/);
    expect(restore.indexOf('export IMAGE_TAG')).toBeLessThan(restore.indexOf('docker compose stop app'));
  });
});

/**
 * A folder holding a stand-in `stat` that reports `owner` as the owner of any folder (`stat -c %U`) and is the real `stat` otherwise.
 * Who owns the checkout decides who the backup runs as, so the installer tests must not depend on who runs them: the image build
 * runs them as root, where every folder belongs to root (a refusal of root-owned checkouts once broke the image build that way).
 */
function ownerStub(owner: string): string {
  const bin = mkdtempSync(join(scratch, 'stat-'));
  const real = spawnSync('sh', ['-c', 'command -v stat'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'stat'), `#!/bin/sh\nif [ "$1" = "-c" ] && [ "$2" = "%U" ]; then echo ${owner}; exit 0; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  return bin;
}

describe('systemd units and scripts/install-units.sh', () => {
  const tmp = () => mkdtempSync(join(scratch, 'units-'));
  const owner = 'alice'; // what the stand-in stat reports
  const install = (args: string[], systemd: string, sbin = tmp()) =>
    spawnSync('bash', ['scripts/install-units.sh', ...args], {
      env: { ...process.env, PATH: `${ownerStub(owner)}:${process.env['PATH']}`, SYSTEMD_DIR: systemd, SBIN_DIR: sbin, SKIP_SYSTEMCTL: '1' },
      encoding: 'utf8',
    });

  it('the unit files are templates: no hard-coded path; the root firewall service never runs a file from the checkout', () => {
    const firewall = lines(read('deploy/foodtracker-firewall.service')).join('\n');
    expect(firewall).toContain('ExecStart=@FIREWALL@ apply');
    expect(firewall).toContain('ExecStop=@FIREWALL@ remove');
    expect(firewall).not.toContain('@APP_DIR@'); // (independent audit 2026-12-01: root ran the checkout's script)
    expect(firewall).not.toMatch(/^User=/m); // root, for iptables
    const backup = lines(read('deploy/foodtracker-backup.service')).join('\n');
    expect(backup).toContain('ExecStart=@APP_DIR@/scripts/backup.sh');
    expect(backup).toMatch(/^User=@APP_USER@$/m); // the checkout's owner, never root
    for (const text of [firewall, backup]) expect(text).not.toMatch(/\/opt\/|\/home\//);
  });

  it('installs the firewall unit for the checkout it is in, with the gateway and port as a drop-in', () => {
    const dir = tmp();
    const sbin = tmp();
    const result = install(['firewall', '--gateway', '192.0.2.10', '--port', '9443'], dir, sbin);
    expect(result.status, result.stderr).toBe(0);
    const unit = readFileSync(join(dir, 'foodtracker-firewall.service'), 'utf8');
    expect(unit).toContain(`ExecStart=${sbin}/foodtracker-firewall apply`);
    expect(unit).toContain(`ExecStop=${sbin}/foodtracker-firewall remove`);
    expect(unit).not.toContain(process.cwd()); // nothing from the checkout
    expect(unit).not.toMatch(/@[A-Z_]+@/);
    expect(readFileSync(join(sbin, 'foodtracker-firewall'), 'utf8')).toBe(read('scripts/firewall.sh')); // an exact copy
    expect(statSync(join(sbin, 'foodtracker-firewall')).mode & 0o777).toBe(0o755);
    expect(result.stdout).toContain(`sudo ${sbin}/foodtracker-firewall status`); // points at the copy the service really runs
    expect(result.stdout).not.toContain(`${process.cwd()}/scripts/firewall.sh status`);
    const dropin = readFileSync(join(dir, 'foodtracker-firewall.service.d', '10-foodtracker.conf'), 'utf8');
    expect(dropin).toContain('[Service]');
    expect(dropin).toContain('Environment=GATEWAY_IP=192.0.2.10');
    expect(dropin).toContain('Environment=APP_PORT=9443');
  });

  it('installs the backup service and timer, with the rsync destination when given', () => {
    const dir = tmp();
    const result = install(['backup', '--rsync', 'user@nas:/backups/foodtracker'], dir);
    expect(result.status, result.stderr).toBe(0);
    const backup = readFileSync(join(dir, 'foodtracker-backup.service'), 'utf8');
    expect(backup).toContain(`ExecStart=${process.cwd()}/scripts/backup.sh`);
    expect(backup).toMatch(new RegExp(`^User=${owner}$`, 'm'));
    expect(backup).not.toMatch(/@[A-Z_]+@/);
    expect(readFileSync(join(dir, 'foodtracker-backup.timer'), 'utf8')).toContain('OnCalendar=');
    expect(readFileSync(join(dir, 'foodtracker-backup.service.d', '10-foodtracker.conf'), 'utf8')).toContain('Environment=BACKUP_RSYNC_DEST=user@nas:/backups/foodtracker');
    const without = install(['backup'], tmp());
    expect(without.status).toBe(0);
    expect(without.stderr).toContain('backups stay on this machine only'); // a warning, not an error
  });

  it('refuses a missing or invalid gateway, a folder that is not a checkout, a path with a space, and does nothing in --dry-run', () => {
    expect(install(['firewall', '--gateway', 'none'], tmp()).status).toBe(2);
    expect(install(['firewall', '--gateway', 'example.com'], tmp()).status).toBe(2);
    expect(install(['firewall', '--gateway', '192.0.2.10', '--port', 'abc'], tmp()).status).toBe(2);
    const notCheckout = tmp();
    expect(install(['firewall', '--gateway', '192.0.2.10', '--dir', notCheckout], tmp()).stderr).toContain('does not look like a FoodTracker checkout');
    const spaced = join(tmp(), 'a b');
    mkdirSync(join(spaced, 'scripts'), { recursive: true });
    mkdirSync(join(spaced, 'deploy'));
    writeFileSync(join(spaced, 'scripts', 'firewall.sh'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(spaced, 'docker-compose.yml'), '');
    expect(install(['firewall', '--gateway', '192.0.2.10', '--dir', spaced], tmp()).stderr).toContain('contains a space');
    const dry = tmp();
    const result = spawnSync('bash', ['scripts/install-units.sh', '--dry-run', 'firewall', '--gateway', '192.0.2.10'], { env: { ...process.env, SYSTEMD_DIR: dry }, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('+ write');
    expect(readdirSync(dry)).toEqual([]);
  });
});

describe('scripts/install-units.sh: .env, --help and who the backup runs as', () => {
  const tmp = () => mkdtempSync(join(scratch, 'units-'));
  /** A minimal checkout (what the installer looks for) with the given .env. */
  const checkout = (env: string) => {
    const dir = tmp();
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'deploy'));
    copyFileSync('scripts/firewall.sh', join(dir, 'scripts', 'firewall.sh'));
    chmodSync(join(dir, 'scripts', 'firewall.sh'), 0o755);
    for (const f of readdirSync('deploy')) if (f.startsWith('foodtracker-')) copyFileSync(join('deploy', f), join(dir, 'deploy', f));
    writeFileSync(join(dir, 'docker-compose.yml'), '');
    writeFileSync(join(dir, '.env'), env, { mode: 0o600 });
    return dir;
  };
  const install = (args: string[], owner = 'alice') => {
    const systemd = tmp();
    const result = spawnSync('bash', ['scripts/install-units.sh', ...args], {
      env: { ...process.env, PATH: `${ownerStub(owner)}:${process.env['PATH']}`, SYSTEMD_DIR: systemd, SBIN_DIR: tmp(), SKIP_SYSTEMCTL: '1' },
      encoding: 'utf8',
    });
    return { result, systemd };
  };

  it('reads GATEWAY_IP, APP_PORT and BACKUP_RSYNC_DEST from .env with comments after them (it once glued the comment onto the address)', () => {
    const dir = checkout('GATEWAY_IP=192.0.2.10   # the Nginx machine\nAPP_PORT="9443" # quoted\nBACKUP_RSYNC_DEST=user@nas:/backups/ft  # off-site\n');
    const { result, systemd } = install(['--dir', dir, 'all']);
    expect(result.status, result.stderr).toBe(0);
    const firewall = readFileSync(join(systemd, 'foodtracker-firewall.service.d', '10-foodtracker.conf'), 'utf8');
    expect(firewall).toContain('Environment=GATEWAY_IP=192.0.2.10\n');
    expect(firewall).toContain('Environment=APP_PORT=9443\n');
    expect(readFileSync(join(systemd, 'foodtracker-backup.service.d', '10-foodtracker.conf'), 'utf8')).toContain('Environment=BACKUP_RSYNC_DEST=user@nas:/backups/ft\n');
  });

  it('leaves the firewall settings readable by the ordinary user even under a strict umask (deploy.sh compares them with .env)', () => {
    const dir = checkout('GATEWAY_IP=192.0.2.10\n');
    const systemd = tmp();
    const result = spawnSync('bash', ['-c', 'umask 077; exec bash scripts/install-units.sh --dir "$1" firewall', 'x', dir], {
      env: { ...process.env, PATH: `${ownerStub('alice')}:${process.env['PATH']}`, SYSTEMD_DIR: systemd, SBIN_DIR: tmp(), SKIP_SYSTEMCTL: '1' },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(statSync(join(systemd, 'foodtracker-firewall.service.d')).mode & 0o777).toBe(0o755);
    expect(statSync(join(systemd, 'foodtracker-firewall.service.d', '10-foodtracker.conf')).mode & 0o777).toBe(0o644);
  });

  it('refuses to install the backup for a checkout that belongs to root (the backup would run as root)', () => {
    const dir = checkout('GATEWAY_IP=192.0.2.10\n');
    const refused = install(['--dir', dir, 'backup'], 'root');
    expect(refused.result.status).toBe(2);
    expect(refused.result.stderr).toContain('belongs to root, so the backup would run as root');
    expect(readdirSync(refused.systemd)).toEqual([]); // nothing written
    // the firewall does not care who owns the checkout (it runs a root-owned copy), so it still installs
    expect(install(['--dir', dir, 'firewall'], 'root').result.status).toBe(0);
    // and an ordinary owner gets the backup
    expect(install(['--dir', dir, 'backup'], 'alice').result.status).toBe(0);
  });

  it('prints its whole header for --help', () => {
    const result = spawnSync('bash', ['scripts/install-units.sh', '--help'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const header = read('scripts/install-units.sh').split('\n').slice(1).filter((_, i, all) => all.slice(0, i + 1).every((l) => l.startsWith('#')));
    expect(result.stdout.trimEnd().split('\n')).toEqual(header);
    expect(result.stdout).toContain('SKIP_SYSTEMCTL=1'); // the last line, once cut off
  });

  it('deploy.sh and install-units.sh share one .env reader, which reads values the way Docker Compose does', () => {
    const block = (file: string) => /# --- env_file_value[\s\S]*?# --- end env_file_value ---\n/.exec(read(file))?.[0];
    expect(block('deploy.sh')).toBeTruthy();
    expect(block('scripts/install-units.sh')).toBe(block('deploy.sh'));
    const dir = tmp();
    const env = join(dir, '.env');
    writeFileSync(env, ['A=/etc/x', 'B=/etc/x   # a comment', 'C="/etc/x" # quoted', "D='/etc/y z'", 'E=  /etc/x  ', 'F=a#b', 'G=1', 'G=2', '# H=commented out', 'XI=no'].join('\n') + '\n');
    const values = spawnSync('bash', ['-c', `${block('deploy.sh')}\nfor k in A B C D E F G H I; do printf '%s=[%s]\\n' "$k" "$(env_file_value "$1" "$k")"; done`, 'x', env], { encoding: 'utf8' });
    expect(values.status, values.stderr).toBe(0);
    expect(values.stdout).toBe(['A=[/etc/x]', 'B=[/etc/x]', 'C=[/etc/x]', 'D=[/etc/y z]', 'E=[/etc/x]', 'F=[a#b]', 'G=[2]', 'H=[]', 'I=[]', ''].join('\n'));
  });
});

describe('the Node version is stated the same way everywhere', () => {
  it('.nvmrc, the Dockerfile, the compose file and the checklist name one version, and the README and CLAUDE.md give both it and the minimum in engines', () => {
    const nvmrc = read('.nvmrc').trim();
    expect(nvmrc).toMatch(/^24\.\d+\.\d+$/);
    for (const [file, text] of [['Dockerfile', dockerfile], ['docker-compose.yml', compose], ['DEPLOYMENT-CHECKLIST.md', read('DEPLOYMENT-CHECKLIST.md')]] as const) {
      const versions = new Set([...text.matchAll(/node:(\d+\.\d+\.\d+)-/g)].map((m) => m[1]));
      expect([...versions], file).toEqual([nvmrc]);
    }
    const minimum = /^>=(\d+\.\d+\.\d+) <25$/.exec(JSON.parse(read('package.json')).engines.node)?.[1];
    expect(minimum).toBeTruthy();
    // README.md and CLAUDE.md are not copied into the image build, where these tests also run: there, only the files above are checked.
    for (const file of ['README.md', 'CLAUDE.md'].filter((f) => existsSync(f) || existsSync('.git'))) {
      expect(read(file), file).toContain(nvmrc);
      expect(read(file), file).toContain(`${minimum} or later`);
    }
  });
});

describe('scripts/audit.sh says where it connects', () => {
  it('names every host the audit scripts it runs contact (it once left out api.osv.dev)', () => {
    const header = read('scripts/audit.sh').split('\nset -euo')[0]!;
    const hosts = new Set(['scripts/qa/audit.mjs', 'scripts/qa/provenance.mjs'].flatMap((f) => [...read(f).matchAll(/(?:fetchImpl|getJson)\(\s*[`'"]https:\/\/([^/`'"]+)/g)].map((m) => m[1]!)));
    expect(hosts.size).toBeGreaterThan(0);
    for (const host of hosts) expect(header, host).toContain(host);
  });
});

describe('scripts/audit.sh (docker replaced by a stub)', () => {
  it('says "Both checks passed." only when it ran both', () => {
    const bin = mkdtempSync(join(scratch, 'audit-'));
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const run = (...args: string[]) => spawnSync('bash', ['scripts/audit.sh', ...args], { env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` }, encoding: 'utf8' });
    expect(run().stdout).toContain('Both checks passed.');
    for (const one of ['deps', 'provenance']) {
      const result = run(one);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('The check passed.');
      expect(result.stdout).not.toContain('Both');
    }
  });
});

describe('changing .env after the first deploy', () => {
  it('the checklist and .env.example say how a change is applied, and that IMAGE_TAG in .env is not what deploy.sh runs', () => {
    expect(read('DEPLOYMENT-CHECKLIST.md')).toContain('apply it with `./deploy.sh` (`docker compose restart` does not re-read `.env`)');
    const tagComment = envExample.split('\n').find((_, i, all) => all[i + 1]?.startsWith('IMAGE_TAG='));
    expect(tagComment).toContain('deploy.sh neither reads nor changes it');
    expect(compose).toContain('`docker compose restart` does not re-read .env');
  });
});

describe('scripts/trivy.sh (docker replaced by a stub)', () => {
  const run = (env: Record<string, string | undefined>) => {
    const root = mkdtempSync(join(scratch, 'trivy-run-'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const log = join(root, 'calls.log');
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "docker $*" >> ${log}\nexit 0\n`, { mode: 0o755 });
    const result = spawnSync('bash', ['scripts/trivy.sh', 'abc123'], { env: { ...process.env, ...env, PATH: `${bin}:${process.env['PATH']}` }, encoding: 'utf8' });
    return { result, calls: readFileSync(log, 'utf8') };
  };

  it('saves the image tar under /var/tmp (on disk; /tmp is in memory on Debian 13), or under TMPDIR when set, and removes it', () => {
    const plain = run({ TMPDIR: undefined });
    expect(plain.result.status, plain.result.stderr).toBe(0);
    const saved = /^docker save foodtracker-web:abc123 -o (\S+)\/image\.tar$/m.exec(plain.calls)?.[1];
    expect(saved).toMatch(/^\/var\/tmp\//);
    expect(existsSync(saved!)).toBe(false);
    const own = mkdtempSync(join(scratch, 'trivy-tmp-'));
    const custom = run({ TMPDIR: own });
    expect(custom.result.status, custom.result.stderr).toBe(0);
    expect(custom.calls).toMatch(new RegExp(`^docker save foodtracker-web:abc123 -o ${own}/[^/]+/image\\.tar$`, 'm'));
    expect(readdirSync(own)).toEqual([]);
  });
});

describe('deploy.sh runs end to end (git and docker replaced by stubs)', () => {
  // Runs the real script in a scratch copy with fake `git` and `docker` commands on PATH, the way an operator would start it:
  // `./deploy.sh`, `bash deploy.sh`, and from another folder. (It once restarted itself with the relative `$0` after changing
  // directory, which failed for `bash deploy.sh` and `../deploy.sh`.)
  const setUp = (appName = 'app') => {
    const root = mkdtempSync(join(scratch, 'deploy-run-'));
    const app = join(root, appName);
    mkdirSync(join(app, 'scripts'), { recursive: true });
    copyFileSync('deploy.sh', join(app, 'deploy.sh'));
    chmodSync(join(app, 'deploy.sh'), 0o755);
    copyFileSync('scripts/firewall.sh', join(app, 'scripts', 'firewall.sh'));
    const certs = join(root, 'certs');
    mkdirSync(certs);
    writeFileSync(join(certs, 'app.crt'), 'cert');
    writeFileSync(join(certs, 'app.key'), 'key');
    writeFileSync(join(app, '.env'), `TLS_CERT_DIR=${certs}\n`, { mode: 0o600 });
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const log = join(root, 'calls.log');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "git $*" >> ${log}\ncase "$1" in rev-parse) echo 0123456789abcdef ;; esac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "docker $*" >> ${log}\ncase "$*" in *State.Health*) echo healthy ;; esac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // "is-enabled": the firewall service is on
    return { root, app, bin, log, env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` } };
  };

  for (const [how, command, args, cwd] of [
    ['./deploy.sh', './deploy.sh', ['--no-scan'], 'app'],
    ['bash deploy.sh', 'bash', ['deploy.sh', '--no-scan'], 'app'],
    ['from another folder', 'bash', ['../app/deploy.sh', '--no-scan'], 'certs'],
  ] as const) {
    it(`completes when started as ${how}: pulls once, builds, starts`, () => {
      const t = setUp();
      const result = spawnSync(command, args as unknown as string[], { cwd: join(t.root, cwd), env: t.env, encoding: 'utf8' });
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(result.stdout).toContain('== Deployed foodtracker-web:');
      const calls = readFileSync(t.log, 'utf8');
      expect(calls.match(/^git pull --ff-only$/gm)).toHaveLength(1); // the restart does not pull again
      expect(calls).toMatch(/^docker compose build --pull$/m);
      expect(calls).toMatch(/^docker compose up -d$/m);
    });
  }

  it('reads TLS_CERT_DIR the way Docker Compose does: with a comment after it, or in quotes', () => {
    for (const form of ['comment', 'double', 'single'] as const) {
      const t = setUp();
      const certs = join(t.root, 'certs');
      const value = { comment: `${certs}   # the certificates`, double: `"${certs}"`, single: `'${certs}' # quoted` }[form];
      writeFileSync(join(t.app, '.env'), `TLS_CERT_DIR=${value}\n`, { mode: 0o600 });
      const result = spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: t.env, encoding: 'utf8' });
      expect(result.status, `${form}: ${result.stderr}`).toBe(0);
    }
  });

  it('prints its whole header for --help, also when started from another folder', () => {
    const t = setUp();
    const result = spawnSync('bash', ['../app/deploy.sh', '--help'], { cwd: join(t.root, 'certs'), env: t.env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const header = read('deploy.sh').split('\n').slice(1).filter((_, i, all) => all.slice(0, i + 1).every((l) => l.startsWith('#')));
    expect(result.stdout.trimEnd().split('\n')).toEqual(header);
    expect(result.stdout).toContain('installing and building happen inside the Docker build'); // the last line, once cut off
    expect(existsSync(t.log)).toBe(false); // --help does nothing else
  });

  it('warns when the installed firewall lets in a different gateway or port than .env now names (it keeps the values it was installed with)', () => {
    const run = (env: string, dropin: string) => {
      const t = setUp();
      writeFileSync(join(t.app, '.env'), `TLS_CERT_DIR=${join(t.root, 'certs')}\n${env}`, { mode: 0o600 });
      const systemd = join(t.root, 'systemd');
      mkdirSync(join(systemd, 'foodtracker-firewall.service.d'), { recursive: true });
      writeFileSync(join(systemd, 'foodtracker-firewall.service.d', '10-foodtracker.conf'), `[Service]\n${dropin}`);
      return spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: { ...t.env, SYSTEMD_DIR: systemd }, encoding: 'utf8' });
    };
    const moved = run('GATEWAY_IP=192.0.2.99  # the new Nginx machine\n', 'Environment=GATEWAY_IP=192.0.2.10\n');
    expect(moved.status, moved.stderr).toBe(0); // a note, not a failure
    expect(moved.stderr).toContain('the firewall lets in gateway 192.0.2.10 on port 8443, but .env now says 192.0.2.99 on port 8443');
    expect(moved.stderr).toContain('sudo scripts/install-units.sh firewall');
    expect(run('GATEWAY_IP=192.0.2.10\nAPP_PORT=9443\n', 'Environment=GATEWAY_IP=192.0.2.10\n').stderr).toContain('but .env now says 192.0.2.10 on port 9443');
    expect(run('GATEWAY_IP=192.0.2.10\n', 'Environment=GATEWAY_IP=192.0.2.10\n').stderr).not.toContain('the firewall lets in');
    expect(run('GATEWAY_IP=192.0.2.10\nAPP_PORT=9443\n', 'Environment=GATEWAY_IP=192.0.2.10\nEnvironment=APP_PORT=9443\n').stderr).not.toContain('the firewall lets in');
  });

  /** deploy.sh with an installed firewall whose drop-in holds `dropin`, and a .env holding `env`. */
  const withFirewall = (env: string, dropin: string, prepare?: (t: ReturnType<typeof setUp>, systemd: string) => void) => {
    const t = setUp();
    writeFileSync(join(t.app, '.env'), `TLS_CERT_DIR=${join(t.root, 'certs')}\n${env}`, { mode: 0o600 });
    const systemd = join(t.root, 'systemd');
    mkdirSync(join(systemd, 'foodtracker-firewall.service.d'), { recursive: true });
    writeFileSync(join(systemd, 'foodtracker-firewall.service.d', '10-foodtracker.conf'), `[Service]\n${dropin}`);
    prepare?.(t, systemd);
    const result = spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: { ...t.env, SYSTEMD_DIR: systemd }, encoding: 'utf8' });
    if (prepare) chmodSync(join(systemd, 'foodtracker-firewall.service.d'), 0o755);
    return result;
  };

  it('with no gateway in .env any more, says to switch the firewall off (the installer cannot reinstall it without one)', () => {
    for (const env of ['GATEWAY_IP=none\n', 'GATEWAY_IP=\n', '']) {
      const result = withFirewall(env, 'Environment=GATEWAY_IP=192.0.2.10\n');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr, env).toContain('but .env has no gateway');
      expect(result.stderr).toContain('sudo systemctl disable --now foodtracker-firewall');
      expect(result.stderr).not.toContain('install-units.sh firewall');
    }
  });

  it('says nothing about a firewall that was switched off, even if its files are still there', () => {
    const result = withFirewall('GATEWAY_IP=192.0.2.99\n', 'Environment=GATEWAY_IP=192.0.2.10\n', (t) =>
      writeFileSync(join(t.bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 }), // is-enabled: not enabled
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain('firewall');
  });

  // Root reads any folder, so this only means something for an ordinary user (the image build runs the tests as root).
  it.skipIf(process.getuid?.() === 0)('says so when it cannot read the firewall settings, instead of skipping the check silently', () => {
    const result = withFirewall('GATEWAY_IP=192.0.2.99\n', 'Environment=GATEWAY_IP=192.0.2.10\n', (_t, systemd) =>
      chmodSync(join(systemd, 'foodtracker-firewall.service.d'), 0o000),
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("cannot read the firewall's settings");
  });

  it('every command it prints is complete: run from another folder, the printed rollback works even with a space and a $ in the checkout path', () => {
    const t = setUp("my $HOME app");
    writeFileSync(join(t.bin, 'docker'), `#!/bin/sh\necho "docker $*" >> ${t.log}\ncase "$*" in *State.Health*) echo healthy ;; *Config.Image*) echo foodtracker-web:00000000aaaa ;; esac\nexit 0\n`, { mode: 0o755 });
    const result = spawnSync('bash', [join(t.app, 'deploy.sh'), '--no-scan'], { cwd: tmpdir(), env: t.env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const command = /^ {4}(cd .+ && IMAGE_TAG=00000000aaaa docker compose up -d --no-build)$/m.exec(result.stdout)?.[1];
    expect(command, result.stdout).toBeTruthy();
    writeFileSync(t.log, '');
    const rolledBack = spawnSync('bash', ['-c', `${command!} && pwd`], { cwd: tmpdir(), env: t.env, encoding: 'utf8' });
    expect(rolledBack.status, rolledBack.stderr).toBe(0);
    expect(rolledBack.stdout.trim()).toBe(t.app); // it ran in the checkout
    expect(readFileSync(t.log, 'utf8')).toMatch(/^docker compose up -d --no-build$/m);
    // and the other printed commands use the same complete form
    const script = read('deploy.sh');
    expect(script).not.toMatch(/(Run|with|risk):\s+(\.\/deploy\.sh|sudo scripts|chmod)/);
    expect(script).not.toContain('cd $(pwd)');
  });

  it('a -dirty re-deploy of the running commit does not claim that only settings changed', () => {
    const t = setUp();
    writeFileSync(join(t.bin, 'git'), `#!/bin/sh\necho "git $*" >> ${t.log}\ncase "$1" in rev-parse) echo 0123456789abcdef ;; status) echo " M src/app.ts" ;; esac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(t.bin, 'docker'), `#!/bin/sh\necho "docker $*" >> ${t.log}\ncase "$*" in *State.Health*) echo healthy ;; *Config.Image*) echo foodtracker-web:0123456789abcdef-dirty ;; esac\nexit 0\n`, { mode: 0o755 });
    const result = spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: t.env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('This -dirty build replaced the -dirty image of the same commit');
    expect(result.stdout).not.toContain('only settings (.env) can have changed');
  });

  it('re-deploying the running version (to apply a changed .env) says how to undo a settings change, not that nothing ran before', () => {
    const t = setUp();
    writeFileSync(join(t.root, 'bin', 'docker'), `#!/bin/sh\necho "docker $*" >> ${t.log}\ncase "$*" in *State.Health*) echo healthy ;; *Config.Image*) echo foodtracker-web:0123456789abcdef ;; esac\nexit 0\n`, { mode: 0o755 });
    const result = spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: t.env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('The same version was running before; only settings (.env) can have changed.');
    expect(result.stdout).not.toContain('nothing to roll back to');
  });

  it('refuses a .env that other users can change, before doing anything', () => {
    const t = setUp();
    chmodSync(join(t.app, '.env'), 0o664);
    const result = spawnSync('bash', ['deploy.sh', '--no-scan'], { cwd: t.app, env: t.env, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('chmod 600 .env');
    expect(existsSync(t.log)).toBe(false);
  });
});

describe('docker-compose.yml is well-formed YAML (no parser is installed, so its structure is checked line by line)', () => {
  // A text edit once turned `context: .` into `context:.`, which every YAML parser rejects: all `docker compose` commands failed,
  // while the pattern checks above still passed. These rules catch that kind of damage.
  it('every mapping key is followed by a space or the end of the line, with two-space indentation and no tabs', () => {
    const problems: string[] = [];
    read('docker-compose.yml').split('\n').forEach((line, i) => {
      if (line.trim() === '' || line.trim().startsWith('#')) return;
      if (/\t/.test(line)) problems.push(`line ${i + 1}: tab`);
      const indent = line.length - line.trimStart().length;
      if (indent % 2 !== 0) problems.push(`line ${i + 1}: odd indentation`);
      const body = line.trimStart();
      if (body.startsWith('- ')) return; // a list item is a plain value (e.g. a volume `name:/path`), where a colon needs no space
      const key = /^([A-Za-z_][\w.-]*):(.?)/.exec(body);
      if (key && key[2] !== '' && key[2] !== ' ') problems.push(`line ${i + 1}: "${key[1]}:" not followed by a space`);
    });
    expect(problems).toEqual([]);
  });

  it('builds from the repository itself', () => {
    expect(compose).toMatch(/^ {6}context: \.$/m);
  });
});

describe('Dockerfile apt use', () => {
  it('installs only exact, named package versions, without recommends, and leaves no package lists behind', () => {
    const code = lines(read('Dockerfile')).join('\n').replace(/\\\n/g, ' ');
    const installs = [...code.matchAll(/apt-get install ([^&\n]*)/g)].map((m) => m[1] as string);
    for (const args of installs) {
      expect(args, 'use --no-install-recommends').toContain('--no-install-recommends');
      const packages = args.split(/\s+/).filter((word) => word !== '' && !word.startsWith('-'));
      expect(packages.length).toBeGreaterThan(0);
      for (const name of packages) expect(name, `${name} must be pinned as package=version`).toMatch(/^[a-z0-9.+-]+=[^\s=]+$/);
    }
    if (installs.length > 0) expect(code).toContain('rm -rf /var/lib/apt/lists/*');
    // one upgrade, of the runtime image only, for Debian's security fixes: it updates packages already there and installs nothing new
    // (dist-upgrade and full-upgrade can add and remove packages)
    expect(code).not.toMatch(/apt-get (dist-upgrade|full-upgrade)/);
    expect(code.match(/apt-get upgrade/g) ?? []).toHaveLength(1);
    const runtime = code.split(/^FROM /m).find((stage) => / AS runtime\b/.test(stage.split('\n')[0]!)) ?? '';
    expect(runtime).toMatch(/apt-get update\s+&&\s+DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends\s+&&\s+rm -rf \/var\/lib\/apt\/lists\/\*/);
    expect(code).not.toMatch(/apt-get install[^\n]*\blatest\b/);
  });
});

describe('deploy.sh gate', () => {
  const deploy = () => lines(read('deploy.sh')).join('\n');
  const at = (text: string, needle: string) => {
    const index = text.indexOf(needle);
    expect(index, `deploy.sh should contain ${needle}`).toBeGreaterThanOrEqual(0);
    return index;
  };

  it('checks the packages BEFORE building, and scans the image AFTER building and BEFORE starting it', () => {
    const script = deploy();
    expect(at(script, 'scripts/audit.sh')).toBeLessThan(at(script, 'docker compose build --pull'));
    expect(at(script, 'docker compose build --pull')).toBeLessThan(at(script, 'scripts/trivy.sh'));
    expect(at(script, 'scripts/trivy.sh')).toBeLessThan(at(script, 'docker compose up -d'));
  });

  it('reads .env without executing it, and refuses one that other users can change (independent audit 2026-12-01)', () => {
    const script = lines(read('deploy.sh')).join('\n');
    expect(script).not.toMatch(/(^|[;&|]\s*)(source|\.)\s+\.?\/?\.env\b/m);
    expect(script).toMatch(/stat -c '%a' \.env/);
    expect(script).toContain('chmod 600 .env');
  });

  it('starts again from the updated file after pulling, so a pull that changes deploy.sh never runs a mix of old and new lines', () => {
    const script = lines(read('deploy.sh')).join('\n');
    const pull = script.indexOf('git pull --ff-only');
    expect(pull).toBeGreaterThan(-1);
    expect(script.indexOf('exec bash "$SELF" --pulled "$@"')).toBeGreaterThan(pull);
    expect(script.indexOf('exec bash "$SELF" --pulled "$@"')).toBeLessThan(script.indexOf('docker compose build --pull'));
    expect(script).toMatch(/--pulled\)\s+PULLED=yes/);
  });

  it('says when a pull changed scripts/firewall.sh, so the installed copy can be updated', () => {
    const script = lines(read('deploy.sh')).join('\n');
    expect(script).toContain('cmp -s scripts/firewall.sh /usr/local/sbin/foodtracker-firewall');
    expect(script).toContain('sudo scripts/install-units.sh firewall');
  });

  it('stops without starting anything when a check fails, and says how to override it', () => {
    const script = read('deploy.sh');
    expect(script).toMatch(/scripts\/audit\.sh \|\| die/);
    expect(script).toMatch(/scripts\/trivy\.sh "\$TAG" \|\| die/);
    expect(script).toContain('--no-scan');
    expect(script).toContain('--scan-only');
  });

  it('scans the same image it built (the commit tag) and trivy.sh pins its scanner by version and digest', () => {
    const trivy = read('scripts/trivy.sh');
    expect(trivy).toMatch(/aquasec\/trivy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/);
    expect(lines(trivy).join('\n')).not.toMatch(/trivy:latest/); // (the comment in the script names it as a warning)
    expect(trivy).toContain('--exit-code 1');
    expect(read('DEPLOYMENT-CHECKLIST.md')).toContain(trivy.match(/sha256:[0-9a-f]{64}/)![0]); // the checklist and the script name the same digest
  });
});

describe('deploy.sh', () => {
  it('builds with --pull so the base image (Node and Debian security fixes) is refreshed on every deploy', () => {
    const deploy = lines(read('deploy.sh')).join('\n');
    expect(deploy).toMatch(/^docker compose build --pull$/m);
    expect(deploy).not.toMatch(/^docker compose build$/m);
  });
});

describe('nginx example', () => {
  it('verifies the Pi\'s certificate, overwrites X-Forwarded-For, and allows an import-sized body', () => {
    const active = lines(nginx).join('\n');
    expect(active).toMatch(/proxy_ssl_verify\s+on;/);
    expect(active).toMatch(/proxy_ssl_trusted_certificate\s/);
    expect(active).toMatch(/proxy_ssl_name\s/);
    expect(active).toMatch(/proxy_set_header X-Forwarded-For\s+\$remote_addr;/);
    expect(active).toMatch(/proxy_set_header Host\s+<public-name>;/); // a fixed name
    expect(active).not.toMatch(/proxy_set_header Host\s+\$(http_host|host)/); // never the client's own Host header
    expect(active).not.toContain('$proxy_add_x_forwarded_for');
    expect(active).toMatch(/proxy_pass https:\/\//);
    expect(active).toMatch(/listen <private-network-ip>:443/);
    const size = /client_max_body_size (\d+)m;/.exec(active);
    expect(Number(size![1])).toBeGreaterThanOrEqual(20);
  });
});

// ---- the firewall rules, replayed ------------------------------------------------------------------------

interface Rule {
  inIf?: string;
  outIf?: string;
  state?: string[];
  proto?: string;
  dport?: string;
  src?: string;
  target: string;
}

function dryRun(env: Record<string, string>, command = 'apply') {
  const result = spawnSync('bash', ['scripts/firewall.sh', command], { env: { PATH: process.env['PATH'] ?? '', DRY_RUN: '1', ...env }, encoding: 'utf8' });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

/** Reads the `iptables -A FOODTRACKER ...` lines of a dry run into rules. */
function parseChain(out: string): Rule[] {
  return out
    .split('\n')
    .filter((l) => l.startsWith('+ iptables -A FOODTRACKER '))
    .map((l) => {
      const a = l.replace('+ iptables -A FOODTRACKER ', '').split(' ');
      const value = (flag: string) => a[a.indexOf(flag) + 1];
      const rule: Rule = { target: value('-j')! };
      if (a.includes('-i')) rule.inIf = value('-i')!;
      if (a.includes('-o')) rule.outIf = value('-o')!;
      if (a.includes('--ctstate')) rule.state = value('--ctstate')!.split(',');
      if (a.includes('-p')) rule.proto = value('-p')!;
      if (a.includes('--dport')) rule.dport = value('--dport')!;
      if (a.includes('-s')) rule.src = value('-s')!;
      return rule;
    });
}

interface Packet {
  inIf: string;
  outIf: string;
  state: 'NEW' | 'ESTABLISHED';
  src: string;
  dport: string;
}

/** What the chain does with a packet: the first matching rule's target (RETURN = Docker's own accept). */
function verdict(chain: Rule[], p: Packet): string {
  for (const r of chain) {
    if (r.inIf && r.inIf !== p.inIf) continue;
    if (r.outIf && r.outIf !== p.outIf) continue;
    if (r.state && !r.state.some((s) => (s === 'ESTABLISHED' || s === 'RELATED' ? p.state === 'ESTABLISHED' : p.state === s))) continue;
    if (r.proto && r.proto !== 'tcp') continue;
    if (r.dport && r.dport !== p.dport) continue;
    if (r.src && r.src !== p.src) continue;
    return r.target;
  }
  return 'RETURN'; // end of chain: back to DOCKER-USER, i.e. Docker's default
}

describe('scripts/firewall.sh (dry run)', () => {
  const GATEWAY = '192.0.2.10';
  const BR = 'br-foodtracker';
  const applied = dryRun({ GATEWAY_IP: GATEWAY });
  const chain = parseChain(applied.out);

  it('creates its own chain and jumps to it FIRST in DOCKER-USER', () => {
    expect(applied.status).toBe(0);
    expect(applied.out).toContain('+ iptables -N FOODTRACKER');
    expect(applied.out).toContain('+ iptables -I DOCKER-USER 1 -j FOODTRACKER');
    expect(applied.out).not.toMatch(/ACCEPT/); // it only RETURNs to Docker's own rules or DROPs
  });

  it('lets the gateway reach the app port, and nobody else', () => {
    const toApp = (src: string, dport = '8443', state: Packet['state'] = 'NEW'): Packet => ({ inIf: 'eth0', outIf: BR, state, src, dport });
    expect(verdict(chain, toApp(GATEWAY))).toBe('RETURN');
    expect(verdict(chain, toApp(GATEWAY, '8443', 'ESTABLISHED'))).toBe('RETURN');
    expect(verdict(chain, toApp('192.0.2.77'))).toBe('DROP'); // another LAN host
    expect(verdict(chain, toApp('100.64.0.5'))).toBe('DROP'); // a tailnet address
    expect(verdict(chain, toApp(GATEWAY, '22'))).toBe('DROP'); // the gateway on another port
    expect(verdict(chain, toApp(GATEWAY, '8444'))).toBe('DROP');
  });

  it('blocks everything the container starts, and lets answers to allowed connections out', () => {
    const fromApp = (outIf: string, state: Packet['state'], dport = '443'): Packet => ({ inIf: BR, outIf, state, src: '172.30.0.2', dport });
    expect(verdict(chain, fromApp('eth0', 'NEW'))).toBe('DROP'); // the internet
    expect(verdict(chain, fromApp('eth0', 'NEW', '53'))).toBe('DROP'); // even DNS
    expect(verdict(chain, fromApp('eth0', 'ESTABLISHED', '40000'))).toBe('RETURN'); // the reply to the gateway
    expect(verdict(chain, fromApp(BR, 'NEW'))).toBe('RETURN'); // inside its own network
  });

  it('puts the outbound block before the inbound allow-list, and ends by dropping anything else entering', () => {
    expect(chain[0]).toMatchObject({ inIf: BR, state: ['ESTABLISHED', 'RELATED'], target: 'RETURN' });
    const outboundDrop = chain.findIndex((r) => r.inIf === BR && !r.outIf && !r.state && r.target === 'DROP');
    const allow = chain.findIndex((r) => r.src === GATEWAY);
    expect(outboundDrop).toBeGreaterThan(-1);
    expect(allow).toBeGreaterThan(outboundDrop);
    expect(chain.at(-1)).toMatchObject({ outIf: BR, target: 'DROP' });
    expect(chain.filter((r) => r.target !== 'DROP' && r.target !== 'RETURN')).toEqual([]);
  });

  it('follows APP_PORT and BRIDGE', () => {
    const custom = parseChain(dryRun({ GATEWAY_IP: GATEWAY, APP_PORT: '9443', BRIDGE: 'br-x' }).out);
    expect(verdict(custom, { inIf: 'eth0', outIf: 'br-x', state: 'NEW', src: GATEWAY, dport: '9443' })).toBe('RETURN');
    expect(verdict(custom, { inIf: 'eth0', outIf: 'br-x', state: 'NEW', src: GATEWAY, dport: '8443' })).toBe('DROP');
  });

  it('refuses to run without a valid gateway address, port or command (and does nothing)', () => {
    const bad: Record<string, string>[] = [{}, { GATEWAY_IP: 'gateway.local' }, { GATEWAY_IP: '192.0.2.10; reboot' }, { GATEWAY_IP: '192.0.2.10', APP_PORT: '80; reboot' }];
    for (const env of bad) {
      const r = dryRun(env);
      expect(r.status, JSON.stringify(env)).toBe(2);
      expect(r.out).not.toContain('iptables');
    }
    expect(dryRun({ GATEWAY_IP: GATEWAY }, 'frobnicate').status).toBe(2);
  });

  it('remove takes the jump out and deletes the chain', () => {
    const r = dryRun({}, 'remove');
    expect(r.status).toBe(0);
    expect(r.out).toContain('iptables -F FOODTRACKER');
    expect(r.out).toContain('iptables -X FOODTRACKER');
  });
});

describe('restore.sh clears saved sessions', () => {
  it('removes the sessions in the incoming file, so a token revoked since the backup stays revoked', () => {
    const line = read('scripts/restore.sh').split('\n').find((l) => l.includes('DELETE FROM sessions'))!;
    const dir = mkdtempSync(join(scratch, 'restore-'));
    const file = join(dir, 'incoming.db');
    const script = /node -e '(.*)'$/.exec(line)![1]!.replace('/data/restore-incoming.db', file);
    const require = createRequire(import.meta.url);
    const Database = require('better-sqlite3');
    const db = new Database(file);
    db.exec('CREATE TABLE sessions (id TEXT); INSERT INTO sessions VALUES (\'a\'), (\'b\'); CREATE TABLE users (id TEXT); INSERT INTO users VALUES (\'u\')');
    db.close();
    const run = spawnSync('node', ['-e', script], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('Signed out 2 saved session(s)');
    const after = new Database(file, { readonly: true });
    expect(after.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(after.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 }); // nothing else is touched
    after.close();
  });
});

describe('restore.sh runs end to end (docker replaced by a stub)', () => {
  // The real script, started the way an operator would, with a fake `docker` that records its calls and keeps what arrives on
  // standard input. (It once changed to the repository root before reading its argument, so a relative backup path failed with a
  // misleading "belongs to another user".)
  const setUp = () => {
    const root = mkdtempSync(join(scratch, 'restore-run-'));
    const app = join(root, 'app');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    copyFileSync('scripts/restore.sh', join(app, 'scripts', 'restore.sh'));
    const backups = join(root, 'backups');
    mkdirSync(backups);
    writeFileSync(join(backups, 'my-backup.db'), 'the backup');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const log = join(root, 'calls.log');
    const received = join(root, 'received');
    writeFileSync(
      join(bin, 'docker'),
      `#!/bin/sh\necho "docker $1 $2" >> ${log}\ncase "$*" in inspect*) echo foodtracker-web:abc123 ;; *" run "*) cat > ${received} ;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    return { root, app, backups, log, received, env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` } };
  };

  for (const [how, args] of [
    ['a relative path, from the backups folder', ['../app/scripts/restore.sh', 'my-backup.db', '--yes']],
    ['a relative path with a folder', ['../app/scripts/restore.sh', './my-backup.db', '--yes']],
  ] as const) {
    it(`restores from ${how}`, () => {
      const t = setUp();
      const result = spawnSync('bash', args as unknown as string[], { cwd: t.backups, env: t.env, encoding: 'utf8' });
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(readFileSync(t.received, 'utf8')).toBe('the backup');
      expect(result.stdout).toContain(`Restored from ${join(t.backups, 'my-backup.db')}`);
      expect(readFileSync(t.log, 'utf8')).toMatch(/docker compose stop[\s\S]*docker compose run[\s\S]*docker compose up/);
    });
  }

  it('restores from an absolute path started from anywhere, and explains a missing file without touching docker', () => {
    const t = setUp();
    const ok = spawnSync('bash', [join(t.app, 'scripts', 'restore.sh'), join(t.backups, 'my-backup.db'), '--yes'], { cwd: tmpdir(), env: t.env, encoding: 'utf8' });
    expect(ok.status, ok.stderr + ok.stdout).toBe(0);
    const t2 = setUp();
    const missing = spawnSync('bash', [join(t2.app, 'scripts', 'restore.sh'), 'nope.db', '--yes'], { cwd: t2.backups, env: t2.env, encoding: 'utf8' });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("cannot find or read 'nope.db'");
    expect(existsSync(t2.log)).toBe(false);
  });

  // Root reads any file, so this only means something for an ordinary user (the image build runs the tests as root).
  it.skipIf(process.getuid?.() === 0)('refuses a backup it cannot read BEFORE stopping the app (one copied back with sudo is root-only)', () => {
    const t = setUp();
    chmodSync(join(t.backups, 'my-backup.db'), 0o000);
    const result = spawnSync('bash', ['../app/scripts/restore.sh', 'my-backup.db', '--yes'], { cwd: t.backups, env: t.env, encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("exists but you cannot read it");
    expect(result.stderr).toContain('Nothing was changed.');
    expect(existsSync(t.log)).toBe(false); // docker was never called: the app was not stopped
  });

  it('after a failed restore, the two commands it prints work as printed, pasted from another folder, even with a space and a $ in the paths', () => {
    const t = setUp();
    const odd = join(t.root, "my $HOME 'backups");
    mkdirSync(odd);
    copyFileSync(join(t.backups, 'my-backup.db'), join(odd, 'my-backup.db'));
    writeFileSync(join(t.root, 'bin', 'docker'), `#!/bin/sh\necho "docker $*" >> ${t.log}\ncase "$*" in inspect*) echo foodtracker-web:abc123 ;; *" run "*) cat > /dev/null; exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
    const failed = spawnSync('bash', [join(t.app, 'scripts', 'restore.sh'), join(odd, 'my-backup.db'), '--yes'], { cwd: odd, env: t.env, encoding: 'utf8' });
    expect(failed.status).not.toBe(0);
    const start = /start the app again with {3}(.+)$/m.exec(failed.stderr)![1]!;
    const again = /run the same restore again \((.+)\)\. Your previous/.exec(failed.stderr)![1]!;
    writeFileSync(t.log, '');
    expect(spawnSync('bash', ['-c', start], { cwd: tmpdir(), env: t.env, encoding: 'utf8' }).status).toBe(0);
    expect(readFileSync(t.log, 'utf8')).toMatch(/^docker compose start app$/m);
    writeFileSync(join(t.root, 'bin', 'docker'), `#!/bin/sh\necho "docker $*" >> ${t.log}\ncase "$*" in inspect*) echo foodtracker-web:abc123 ;; *" run "*) cat > ${join(t.root, 'received')} ;; esac\nexit 0\n`, { mode: 0o755 });
    const second = spawnSync('bash', ['-c', `${again} --yes`], { cwd: tmpdir(), env: t.env, encoding: 'utf8' });
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(join(t.root, 'received'), 'utf8')).toBe('the backup');
  });

  it('when the restore inside the container fails, says the app is stopped and how to tell whether the data was changed', () => {
    const t = setUp();
    writeFileSync(join(t.root, 'bin', 'docker'), `#!/bin/sh\necho "docker $1 $2" >> ${t.log}\ncase "$*" in inspect*) echo foodtracker-web:abc123 ;; *" run "*) cat > /dev/null; echo "restore-check: not a FoodTracker database" >&2; exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
    const result = spawnSync('bash', ['../app/scripts/restore.sh', 'my-backup.db', '--yes'], { cwd: t.backups, env: t.env, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('the app is stopped');
    expect(result.stderr).toContain('Unless the line "Replacing the database now." appears above, your current data was not changed');
    // `start` restarts the stopped container as it was; a bare `up` would take IMAGE_TAG from .env ("dev"), not the running version
    expect(result.stderr).not.toContain('docker compose up');
    expect(result.stderr).toContain('If that line does appear, do not start the app');
    const q = (x: string) => spawnSync('bash', ['-c', 'printf %q "$1"', 'q', x], { encoding: 'utf8' }).stdout;
    expect(result.stderr).toContain(`start the app again with   cd ${q(t.app)} && docker compose start app`); // complete: works from any folder
    expect(result.stderr).toContain(`run the same restore again (cd ${q(t.app)} && scripts/restore.sh ${q(join(t.backups, 'my-backup.db'))})`); // a second run finishes the job
    expect(result.stderr).toContain('the backup you gave is unchanged');
    expect(readFileSync(t.log, 'utf8')).not.toMatch(/docker compose (up|start)/); // it does not restart on its own
  });
});

describe('restore.sh: the script that runs inside the container', () => {
  it('is valid shell (bash -n only checks the outer script; the inner one is a quoted here-document)', () => {
    const text = read('scripts/restore.sh');
    const inner = /<<'SCRIPT'\n([\s\S]*?)\nSCRIPT\n/.exec(text)?.[1];
    expect(inner, 'could not find the inner script').toBeTruthy();
    const check = spawnSync('sh', ['-n'], { input: inner, encoding: 'utf8' });
    expect(check.status, check.stderr).toBe(0);
  });

  /**
   * A /data folder as an unclean stop leaves it: rows that are only in the write-ahead log, never checkpointed into the main file,
   * and the script that runs inside the container pointed at it. The two checks of the incoming file (tested above and in
   * tests/api/restore-check.test.ts) are skipped; the step that folds the log into the safety copy runs for real.
   */
  const crashedData = () => {
    const data = mkdtempSync(join(scratch, 'restore-inside-'));
    const inner = /<<'SCRIPT'\n([\s\S]*?)\nSCRIPT\n/.exec(read('scripts/restore.sh'))![1]!
      .split('\n')
      .map((l) => (l.startsWith('node ') ? ':' : l))
      .join('\n')
      .replaceAll('/data', data);
    const Database = createRequire(import.meta.url)('better-sqlite3');
    const live = new Database(join(data, 'foodtracker.db'));
    live.pragma('journal_mode = WAL');
    live.pragma('wal_autocheckpoint = 0');
    live.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('before');");
    live.pragma('wal_checkpoint(TRUNCATE)');
    live.exec("INSERT INTO t VALUES ('only in the log')");
    const files = ['foodtracker.db', 'foodtracker.db-wal', 'foodtracker.db-shm'];
    const crashed = mkdtempSync(join(scratch, 'restore-crashed-'));
    for (const f of files) copyFileSync(join(data, f), join(crashed, f)); // copied while the connection is open: the crash
    live.close();
    for (const f of files) copyFileSync(join(crashed, f), join(data, f));
    const run = (env: Record<string, string> = {}) => spawnSync('sh', ['-c', inner], { input: 'the backup', encoding: 'utf8', env: { ...process.env, ...env } });
    return { data, run, Database };
  };
  const expectBackupInPlace = (data: string) => {
    expect(readFileSync(join(data, 'foodtracker.db'), 'utf8')).toBe('the backup');
    for (const f of ['foodtracker.db-wal', 'foodtracker.db-shm', 'restore-incoming.db']) expect(existsSync(join(data, f)), f).toBe(false);
  };

  it('keeps the current database as a complete safety copy (including what was still in its write-ahead log), then puts the backup in place', () => {
    const { data, run, Database } = crashedData();
    expect(existsSync(join(data, 'foodtracker.db-wal'))).toBe(true);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const kept = readdirSync(join(data, 'backups'));
    expect(kept).toHaveLength(1); // one self-contained file: no -wal beside it to lose
    expect(kept[0]).toMatch(/^before-restore-\d{8}T\d{6}Z\.db$/);
    const copy = new Database(join(data, 'backups', kept[0]!), { readonly: true });
    expect(copy.prepare('SELECT v FROM t ORDER BY rowid').all()).toEqual([{ v: 'before' }, { v: 'only in the log' }]);
    copy.close();
    expectBackupInPlace(data);
  });

  it('announces "Replacing the database now." right before the only step that changes the current data, and never after it', () => {
    const inner = /<<'SCRIPT'\n([\s\S]*?)\nSCRIPT\n/.exec(read('scripts/restore.sh'))![1]!;
    const marker = inner.indexOf('echo "Replacing the database now."');
    expect(marker).toBeGreaterThan(-1);
    expect(marker).toBeLessThan(inner.indexOf('rm -f /data/foodtracker.db '));
    // nothing before the marker removes, moves or writes to the current database files
    expect(inner.slice(0, marker)).not.toMatch(/(rm|mv)[^\n]*\/data\/foodtracker\.db|>\s*\/data\/foodtracker\.db/);
  });

  for (const which of ['the database', 'its write-ahead log'] as const) {
    it(`when the safety copy of ${which} fails halfway (a full volume), removes the half-written copy and stops with the current data untouched`, () => {
      const { data, run } = crashedData();
      const before = { db: readFileSync(join(data, 'foodtracker.db')), wal: readFileSync(join(data, 'foodtracker.db-wal')) };
      // A stand-in cp that, for the chosen copy into backups/, writes part of the file and then fails as a full disk would.
      const bin = mkdtempSync(join(scratch, 'cp-'));
      const failOn = which === 'the database' ? '*/backups/*.db' : '*/backups/*.db-wal';
      const realCp = spawnSync('sh', ['-c', 'command -v cp'], { encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(bin, 'cp'), `#!/bin/sh\nfor last; do :; done\ncase "$last" in ${failOn}) printf partial > "$last"; echo "cp: error writing '$last': No space left on device" >&2; exit 1 ;; esac\nexec ${realCp} "$@"\n`, { mode: 0o755 });
      const result = run({ PATH: `${bin}:${process.env['PATH']}` });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('No space left on device');
      expect(result.stderr).toContain('Could not make the safety copy (is the volume full?). Nothing was changed.');
      expect(result.stdout).not.toContain('Replacing the database now.');
      expect(readdirSync(join(data, 'backups'))).toEqual([]); // no half-written copy left behind
      expect(readFileSync(join(data, 'foodtracker.db'))).toEqual(before.db);
      expect(readFileSync(join(data, 'foodtracker.db-wal'))).toEqual(before.wal);
      expect(existsSync(join(data, 'restore-incoming.db'))).toBe(false);
    });
  }

  it('a second run after a replacement that failed halfway (the current database already removed) puts the backup in place', () => {
    const { data, run } = crashedData();
    for (const f of ['foodtracker.db', 'foodtracker.db-wal', 'foodtracker.db-shm']) rmSync(join(data, f));
    mkdirSync(join(data, 'backups'));
    writeFileSync(join(data, 'backups', 'before-restore-20261204T000000Z.db'), 'the safety copy from the first run');
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Replacing the database now.');
    expectBackupInPlace(data);
    expect(readdirSync(join(data, 'backups'))).toEqual(['before-restore-20261204T000000Z.db']); // the first run's safety copy is kept, nothing new
  });

  it('still restores when the current database is damaged (the safety copy then keeps its write-ahead log beside it)', () => {
    // An unclean stop is also how a database gets damaged, and a restore is what fixes that: it must not be blocked.
    const { data, run } = crashedData();
    const main = join(data, 'foodtracker.db');
    const bytes = readFileSync(main);
    bytes.fill(0x41, 0, 21); // a broken header: SQLite no longer recognises the file
    writeFileSync(main, bytes);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('could not be opened (it may be damaged)');
    const kept = readdirSync(join(data, 'backups')).filter((f) => !f.endsWith('-shm')).sort();
    expect(kept).toHaveLength(2);
    expect(kept[1]).toBe(`${kept[0]}-wal`); // the log is not lost
    expectBackupInPlace(data);
  });
});
