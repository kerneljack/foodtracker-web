// Shared by the E2E server (which creates these accounts) and the specs (which sign in as them).
export const E2E_PORT = 4173;
export const E2E_PASSWORD = 'correct horse battery staple';
export const E2E_PROJECTS = ['phone', 'laptop'] as const;
export const E2E_SLOTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'] as const;

/** `phone-a`, `laptop-a`, ...: each test slot of each project has its own account. */
export const E2E_USERS: string[] = E2E_PROJECTS.flatMap((project) => E2E_SLOTS.map((slot) => `${project}-${slot}`));

/** The account the README screenshots are taken as (tests/e2e/screenshots.spec.ts); no test uses it. */
export const DEMO_USER = 'demo';

export const userFor = (projectName: string, slot: (typeof E2E_SLOTS)[number]): string => `${projectName}-${slot}`;
