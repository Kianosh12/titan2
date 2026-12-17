/**
 * User store: a small JSON document on disk with an in-process write queue.
 *
 * The unique key is the *normalized* email (see validate.mjs) and uniqueness is
 * enforced here, in the store, not in the HTTP layer, so no code path can
 * create a duplicate account. Only the encoded hash is ever written; the
 * plaintext password does not exist in this module's vocabulary.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export class DuplicateEmailError extends Error {
  constructor(email) {
    super('an account already exists for this email');
    this.name = 'DuplicateEmailError';
    this.code = 'DUPLICATE_EMAIL';
    this.email = email;
  }
}

export class UserStore {
  #file;
  #users = new Map();
  #queue = Promise.resolve();

  constructor(file) {
    this.#file = file;
  }

  async load() {
    try {
      const raw = await readFile(this.#file, 'utf8');
      const parsed = JSON.parse(raw);
      for (const user of parsed.users ?? []) {
        this.#users.set(user.email, user);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return this;
  }

  async #persist() {
    const payload = JSON.stringify({ version: 1, users: [...this.#users.values()] }, null, 2);
    const tmp = `${this.#file}.tmp`;
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, this.#file);
  }

  /** Create a user. Rejects with DuplicateEmailError on the normalized key. */
  create({ email, passwordHash }) {
    const op = this.#queue.then(async () => {
      if (this.#users.has(email)) throw new DuplicateEmailError(email);
      const user = {
        id: `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
        email,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      this.#users.set(email, user);
      await this.#persist();
      return user;
    });
    // Keep the queue alive even when an operation rejects.
    this.#queue = op.then(
      () => undefined,
      () => undefined,
    );
    return op;
  }

  findByEmail(email) {
    return this.#users.get(email) ?? null;
  }

  get size() {
    return this.#users.size;
  }

  all() {
    return [...this.#users.values()];
  }
}
