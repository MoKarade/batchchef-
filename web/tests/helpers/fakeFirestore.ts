// tests/helpers/fakeFirestore.ts — implémentation en mémoire de Cloud Firestore pour les tests.
//
// Couvre exactement l'API `firebase-admin/firestore` utilisée par `web/lib/db/*` :
// collections, documents, `create` (avec code 6 ALREADY_EXISTS), `set(..., { merge })`,
// `update`, `delete`, `getAll`, `where` (`==`, `<`, `in`, `array-contains`), `limit`,
// `select`, `count()`, `batch()`, `runTransaction()` et `FieldValue.increment()`.

import type { Firestore } from "firebase-admin/firestore";
import { setFirestoreTestOverride } from "@/lib/db/firestore";
import { viderCacheCatalogue } from "@/lib/db/catalogueRepo";

type DocData = Record<string, unknown>;
type Store = Map<string, Map<string, DocData>>;

interface ClauseWhere {
  champ: string;
  op: "==" | "<" | ">=" | "in" | "array-contains";
  valeur: unknown;
}

function estIncrement(val: unknown): val is { operand: number } {
  return (
    typeof val === "object" &&
    val !== null &&
    val.constructor?.name === "NumericIncrementTransform" &&
    typeof (val as { operand?: unknown }).operand === "number"
  );
}

function appliquerValeurs(courant: DocData | undefined, patch: DocData, merge: boolean): DocData {
  const base: DocData = merge && courant ? structuredClone(courant) : {};
  for (const [k, v] of Object.entries(patch)) {
    if (estIncrement(v)) {
      const prev = typeof base[k] === "number" ? (base[k] as number) : 0;
      base[k] = prev + v.operand;
    } else if (v !== undefined) {
      base[k] = structuredClone(v);
    }
  }
  return base;
}

function correspondClause(doc: DocData, clause: ClauseWhere): boolean {
  const val = doc[clause.champ];
  switch (clause.op) {
    case "==":
      return val === clause.valeur;
    case "<":
      return typeof val === "string" && typeof clause.valeur === "string"
        ? val < clause.valeur
        : typeof val === "number" && typeof clause.valeur === "number"
          ? val < clause.valeur
          : false;
    case ">=":
      return typeof val === "string" && typeof clause.valeur === "string"
        ? val >= clause.valeur
        : typeof val === "number" && typeof clause.valeur === "number"
          ? val >= clause.valeur
          : false;
    case "in":
      return Array.isArray(clause.valeur) && clause.valeur.includes(val);
    case "array-contains":
      return Array.isArray(val) && val.includes(clause.valeur);
  }
}

function makeSnapshot(id: string, ref: FakeDocRef, raw: DocData | undefined) {
  return {
    id,
    ref,
    exists: raw !== undefined,
    data: () => (raw !== undefined ? structuredClone(raw) : undefined),
  };
}

class FakeDocRef {
  constructor(
    private readonly store: Store,
    readonly collectionName: string,
    readonly id: string,
  ) {}

  get path(): string {
    return `${this.collectionName}/${this.id}`;
  }

  private col(): Map<string, DocData> {
    let m = this.store.get(this.collectionName);
    if (!m) {
      m = new Map();
      this.store.set(this.collectionName, m);
    }
    return m;
  }

  async get() {
    return makeSnapshot(this.id, this, this.col().get(this.id));
  }

  async set(data: object, options?: { merge?: boolean }) {
    const col = this.col();
    const next = appliquerValeurs(col.get(this.id), data as DocData, Boolean(options?.merge));
    col.set(this.id, next);
  }

  async update(patch: object) {
    const col = this.col();
    const existant = col.get(this.id);
    if (!existant) {
      const err = new Error(`5 NOT_FOUND: ${this.path}`) as Error & { code: number };
      err.code = 5;
      throw err;
    }
    col.set(this.id, appliquerValeurs(existant, patch as DocData, true));
  }

  async create(data: object) {
    const col = this.col();
    if (col.has(this.id)) {
      const err = new Error(`6 ALREADY_EXISTS: Document already exists: ${this.path}`) as Error & { code: number };
      err.code = 6;
      throw err;
    }
    col.set(this.id, appliquerValeurs(undefined, data as DocData, false));
  }

  async delete() {
    this.col().delete(this.id);
  }
}

class FakeQuery {
  constructor(
    protected readonly store: Store,
    protected readonly collectionName: string,
    private readonly clauses: readonly ClauseWhere[] = [],
    private readonly maxLimit?: number,
    private readonly fields?: readonly string[],
  ) {}

  where(champ: string, op: ClauseWhere["op"], valeur: unknown): FakeQuery {
    return new FakeQuery(
      this.store,
      this.collectionName,
      [...this.clauses, { champ, op, valeur }],
      this.maxLimit,
      this.fields,
    );
  }

  limit(n: number): FakeQuery {
    return new FakeQuery(this.store, this.collectionName, this.clauses, n, this.fields);
  }

  select(...champs: string[]): FakeQuery {
    return new FakeQuery(this.store, this.collectionName, this.clauses, this.maxLimit, champs);
  }

  private executer(): Array<[string, DocData]> {
    const col = this.store.get(this.collectionName);
    if (!col) return [];
    let entries = [...col.entries()].filter(([, d]) => this.clauses.every((c) => correspondClause(d, c)));
    if (this.maxLimit !== undefined) entries = entries.slice(0, this.maxLimit);
    return entries;
  }

  count() {
    return {
      get: async () => ({
        data: () => ({ count: this.executer().length }),
      }),
    };
  }

  async get() {
    const entries = this.executer();
    const docs = entries.map(([id, raw]) => {
      const ref = new FakeDocRef(this.store, this.collectionName, id);
      let data = structuredClone(raw);
      if (this.fields && this.fields.length > 0) {
        const subset: DocData = {};
        for (const f of this.fields) {
          if (f in data) subset[f] = data[f];
        }
        data = subset;
      }
      return {
        id,
        ref,
        exists: true,
        data: () => structuredClone(data),
      };
    });
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
    };
  }
}

class FakeCollectionRef extends FakeQuery {
  private autoSeq = 0;

  constructor(store: Store, name: string) {
    super(store, name);
  }

  doc(id?: string): FakeDocRef {
    const docId = id ?? `auto-${++this.autoSeq}`;
    return new FakeDocRef(this.store, this.collectionName, docId);
  }
}

export class FakeFirestore {
  readonly store: Store = new Map();

  collection(name: string): FakeCollectionRef {
    return new FakeCollectionRef(this.store, name);
  }

  async getAll(...refs: FakeDocRef[]) {
    return Promise.all(refs.map((r) => r.get()));
  }

  batch() {
    const ops: Array<() => Promise<void>> = [];
    return {
      set: (ref: FakeDocRef, data: object, options?: { merge?: boolean }) => {
        ops.push(() => ref.set(data, options));
      },
      update: (ref: FakeDocRef, patch: object) => {
        ops.push(() => ref.update(patch));
      },
      delete: (ref: FakeDocRef) => {
        ops.push(() => ref.delete());
      },
      commit: async () => {
        for (const op of ops) await op();
      },
    };
  }

  async runTransaction<T>(fn: (tx: {
    get: (ref: FakeDocRef) => Promise<ReturnType<typeof makeSnapshot>>;
    set: (ref: FakeDocRef, data: object, options?: { merge?: boolean }) => void;
    update: (ref: FakeDocRef, patch: object) => void;
    delete: (ref: FakeDocRef) => void;
    create: (ref: FakeDocRef, data: object) => void;
  }) => Promise<T>): Promise<T> {
    // Copie de sauvegarde pour rollback si la transaction échoue.
    const sauvegarde: Store = new Map();
    for (const [colName, docs] of this.store.entries()) {
      const copieDocs = new Map<string, DocData>();
      for (const [docId, data] of docs.entries()) copieDocs.set(docId, structuredClone(data));
      sauvegarde.set(colName, copieDocs);
    }

    const ops: Array<() => Promise<void>> = [];
    const tx = {
      get: (ref: FakeDocRef) => ref.get(),
      set: (ref: FakeDocRef, data: object, options?: { merge?: boolean }) => {
        ops.push(() => ref.set(data, options));
      },
      update: (ref: FakeDocRef, patch: object) => {
        ops.push(() => ref.update(patch));
      },
      delete: (ref: FakeDocRef) => {
        ops.push(() => ref.delete());
      },
      create: (ref: FakeDocRef, data: object) => {
        ops.push(() => ref.create(data));
      },
    };

    try {
      const res = await fn(tx);
      for (const op of ops) await op();
      return res;
    } catch (err) {
      this.store.clear();
      for (const [k, v] of sauvegarde.entries()) this.store.set(k, v);
      throw err;
    }
  }

  clear(): void {
    this.store.clear();
    viderCacheCatalogue();
  }
}

export function creerFakeFirestore(): FakeFirestore {
  return new FakeFirestore();
}

export function installerFakeFirestore(fake: FakeFirestore = new FakeFirestore()): FakeFirestore {
  viderCacheCatalogue();
  setFirestoreTestOverride(fake as unknown as Firestore);
  return fake;
}

export function desinstallerFakeFirestore(): void {
  viderCacheCatalogue();
  setFirestoreTestOverride(null);
}
