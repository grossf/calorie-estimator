/**
 * Argon2id password hashing (spec §1: `password_hash TEXT NOT NULL -- Argon2id`).
 *
 * The parameters are `@node-rs/argon2`'s defaults, which are the OWASP
 * recommendation: 19 MiB, 2 passes, 1 lane. They are written out explicitly
 * anyway — a hash carries its own parameters, so raising these later only
 * affects new hashes, and you want to be able to see what the old ones used.
 */

import { hash, verify } from '@node-rs/argon2';

/**
 * `Algorithm.Argon2id`. The generated binding declares `Algorithm` as a
 * `const enum`, which `isolatedModules` erases at runtime — importing it as a
 * value yields `{}`. The numeric literal is the same thing, spelled safely.
 */
const ARGON2ID = 2;

const HASH_OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, HASH_OPTIONS);
}

/**
 * Never throws. A stored hash can be something no verifier understands — the
 * Stage 2 seed writes a literal placeholder — and "this string is not a valid
 * Argon2 encoding" is a failed login, not a 500.
 */
export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

/**
 * A hash of a fixed dummy password, computed once per process.
 *
 * Logging in as a user who does not exist verifies against this instead of
 * returning early, so an unknown username costs the same ~40 ms as a wrong
 * password and the response cannot be used to enumerate accounts.
 */
let dummyHash: Promise<string> | null = null;

export async function burnVerificationTime(): Promise<void> {
  dummyHash ??= hashPassword('there-is-no-user-with-this-name');
  await verifyPassword(await dummyHash, 'wrong');
}
