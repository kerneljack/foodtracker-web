// The build's own supply-chain controls: pnpm is installed from a lockfile whose hashes equal pnpm-lock.yaml's, the base images are
// pinned by digest (and the Dockerfile and compose file agree), the build step has no network, and the Trivy command is pinned.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const dockerfile = read('Dockerfile');
const dockerfileCode = dockerfile.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
const compose = read('docker-compose.yml');

describe('pnpm bootstrap (deploy/pnpm-bootstrap)', () => {
  const lock = JSON.parse(read('deploy/pnpm-bootstrap/package-lock.json')) as {
    packages: Record<string, { version?: string; integrity?: string; resolved?: string }>;
  };
  const pnpmLock = read('pnpm-lock.yaml');
  const version = (JSON.parse(read('package.json')) as { packageManager: string }).packageManager.replace('pnpm@', '');
  const entries = Object.entries(lock.packages).filter(([key]) => key !== '');

  it('names exactly the pnpm that package.json names, and nothing else', () => {
    expect(JSON.parse(read('deploy/pnpm-bootstrap/package.json')).dependencies).toEqual({ pnpm: version });
    expect(entries.every(([key, entry]) => (key === 'node_modules/pnpm' || key.startsWith('node_modules/@pnpm/exe.')) && entry.version === version)).toBe(true);
    expect(lock.packages['node_modules/pnpm']).toBeDefined();
  });

  it('has, for every package, the same sha512 as pnpm-lock.yaml (so the two locks cannot drift apart or be edited alone)', () => {
    expect(entries.length).toBeGreaterThanOrEqual(2);
    for (const [key, entry] of entries) {
      const name = key.replace('node_modules/', '');
      const escaped = name.replace(/[/.]/g, '\\$&');
      const match = new RegExp(`^ {2}'?${escaped}@${version.replace(/\./g, '\\.')}'?:\\n {4}resolution: \\{integrity: (sha512-[^,}]+)\\}`, 'm').exec(pnpmLock);
      expect(match, `${name} is in pnpm-lock.yaml`).not.toBeNull();
      expect(entry.integrity, name).toBe(match?.[1]);
      expect(entry.resolved, name).toMatch(/^https:\/\/registry\.npmjs\.org\//);
    }
  });

  it('is what the Dockerfile uses, with npm ci (which checks the hashes), and never `npm install -g pnpm`', () => {
    expect(dockerfileCode.match(/npm ci --ignore-scripts/g)?.length).toBe(2); // build stage and deps stage
    expect(dockerfileCode).not.toMatch(/npm install -g/);
  });
});

describe('base images', () => {
  const digestRef = /^node:\d+\.\d+\.\d+-trixie(-slim)?@sha256:[0-9a-f]{64}$/;
  const fromDockerfile = (name: string) => new RegExp(`^ARG ${name}=(\\S+)$`, 'm').exec(dockerfile)?.[1];
  const fromCompose = (name: string) => new RegExp(`${name}: \\$\\{${name}:-(\\S+)\\}`).exec(compose)?.[1];

  it.each(['BUILD_IMAGE', 'RUNTIME_IMAGE'])('%s is pinned by digest, and the Dockerfile and docker-compose.yml name the same image', (name) => {
    expect(fromDockerfile(name)).toMatch(digestRef);
    expect(fromCompose(name)).toBe(fromDockerfile(name));
  });

  it('uses the same Node version for the build and the runtime image', () => {
    expect(fromDockerfile('BUILD_IMAGE')?.split('-trixie')[0]).toBe(fromDockerfile('RUNTIME_IMAGE')?.split('-trixie')[0]);
  });
});

describe('the build step', () => {
  it('runs typecheck, tests and the client build with no network', () => {
    expect(dockerfile).toMatch(/^RUN --network=none pnpm typecheck && pnpm test && pnpm exec vite build$/m);
  });
});

describe('the Trivy scanner named in the deployment checklist', () => {
  const checklist = read('DEPLOYMENT-CHECKLIST.md');
  it('names a version and a digest, the same ones scripts/trivy.sh runs, never an unpinned tag', () => {
    const pinned = /aquasec\/trivy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/;
    const script = read('scripts/trivy.sh').match(pinned)?.[0];
    expect(script).toBeTruthy();
    expect(checklist.match(pinned)?.[0]).toBe(script);
    expect(checklist.replace(/\*\*Never use `aquasec\/trivy:latest`\*\*/, '')).not.toMatch(/aquasec\/trivy:latest/);
  });
});
