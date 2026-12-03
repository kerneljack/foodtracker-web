// The deployment files (PLAN Step 11) cannot be BUILT here - this sandbox has no Docker - so these
// tests pin what they must say: the hardening in docker-compose.yml, the shape of the Dockerfile, the
// firewall rules (run in dry-run mode and replayed against sample packets), and the scripts' safety
// settings. Building and running them on the Pi is still the real test.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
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

  it('has exactly one writable mount (the data volume); the certificates are read-only', () => {
    const mounts = active.split('\n').filter((l) => /^\s+- .+:\/(data|certs)/.test(l));
    expect(mounts.map((m) => m.trim())).toEqual(['- foodtracker-data:/data', '- ${TLS_CERT_DIR:?set TLS_CERT_DIR in .env}:/certs:ro']);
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
    const missing = readdirSync('.', { withFileTypes: true })
      .filter((e) => !e.name.endsWith('.md') && !notNeeded.has(e.name))
      .map((e) => e.name)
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
    expect(restore).toContain('run this script with sudo'); // a file the user cannot see is explained, not met with the usage line
  });
});

describe('systemd units and scripts/install-units.sh', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'units-'));
  const install = (args: string[], systemd: string, sbin = tmp()) =>
    spawnSync('bash', ['scripts/install-units.sh', ...args], { env: { ...process.env, SYSTEMD_DIR: systemd, SBIN_DIR: sbin, SKIP_SYSTEMCTL: '1' }, encoding: 'utf8' });
  const owner = spawnSync('stat', ['-c', '%U', process.cwd()], { encoding: 'utf8' }).stdout.trim();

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
    expect(code).not.toMatch(/apt-get (dist-)?upgrade/); // never an open-ended upgrade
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
    expect(active).toMatch(/listen <tailnet-ip>:443/);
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
  const GATEWAY = '192.168.1.10';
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
    expect(verdict(chain, toApp('192.168.1.77'))).toBe('DROP'); // another LAN host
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
    const bad: Record<string, string>[] = [{}, { GATEWAY_IP: 'gateway.local' }, { GATEWAY_IP: '192.168.1.10; reboot' }, { GATEWAY_IP: '192.168.1.10', APP_PORT: '80; reboot' }];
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
    const dir = mkdtempSync(join(tmpdir(), 'restore-'));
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

describe('restore.sh: the script that runs inside the container', () => {
  it('is valid shell (bash -n only checks the outer script; the inner one is a quoted here-document)', () => {
    const text = read('scripts/restore.sh');
    const inner = /<<'SCRIPT'\n([\s\S]*?)\nSCRIPT\n/.exec(text)?.[1];
    expect(inner, 'could not find the inner script').toBeTruthy();
    const check = spawnSync('sh', ['-n'], { input: inner, encoding: 'utf8' });
    expect(check.status, check.stderr).toBe(0);
  });
});
