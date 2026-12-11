// lib/db/firestore.ts — connexion Cloud Firestore serveur (firebase-admin, mode Enterprise Native).
//
// Init PARESSEUSE : le module peut être importé au build Next sans identifiants ;
// l'erreur ne part qu'à la première requête réelle si aucun identifiant n'est fourni.
// Sur Firebase App Hosting / Cloud Run, `applicationDefault()` utilise automatiquement le
// compte de service du backend. En local, `FIREBASE_SERVICE_ACCOUNT_JSON` ou
// `GOOGLE_APPLICATION_CREDENTIALS` peut être utilisé.

import { applicationDefault, cert, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

export const PROJECT_ID_DEFAUT = "ecosystem-hubperso";
export const DATABASE_ID_DEFAUT = "batchchef";
export const ECOSYSTEM_BUS_DB_ID = "ecosystem-bus";

let testOverride: Firestore | null = null;
let cachedDb: Firestore | null = null;
let cachedDatabaseId: string | null = null;
let cachedBusDb: Firestore | null = null;

/** Permet aux tests unitaires d'injecter une instance Firestore simulée sans appel réseau. */
export function setFirestoreTestOverride(db: Firestore | null): void {
  testOverride = db;
}

export function ecosystemProjectId(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return (
    env.ECOSYSTEM_PROJECT_ID?.trim() ||
    env.GOOGLE_CLOUD_PROJECT?.trim() ||
    env.FIREBASE_PROJECT_ID?.trim() ||
    PROJECT_ID_DEFAUT
  );
}

export function firestoreDatabaseId(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.FIRESTORE_DB_ID?.trim() || env.FIRESTORE_DATABASE_ID?.trim() || DATABASE_ID_DEFAUT;
}

/**
 * Indique si Firestore dispose d'une configuration explicite ou d'un environnement GCP/Firebase
 * fournissant les Application Default Credentials (App Hosting, Cloud Run, émulateur).
 */
export function estFirestoreConfigure(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(
    testOverride ||
      env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
      env.FIRESTORE_EMULATOR_HOST?.trim() ||
      env.ECOSYSTEM_PROJECT_ID?.trim() ||
      env.FIRESTORE_DB_ID?.trim() ||
      env.FIRESTORE_DATABASE_ID?.trim() ||
      env.FIREBASE_CONFIG?.trim() ||
      env.K_SERVICE?.trim() ||
      env.GOOGLE_CLOUD_PROJECT?.trim(),
  );
}

function obtenirApp(): App {
  const existante = getApps()[0];
  if (existante) return existante;

  const projectId = ecosystemProjectId();

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson) as ServiceAccount;
    return initializeApp({
      credential: cert(parsed),
      projectId: parsed.projectId || projectId,
    });
  }

  return initializeApp({
    credential: applicationDefault(),
    projectId,
  });
}

/** Retourne l'instance Firestore serveur (initialisée paresseusement). */
export function getFirestoreDb(): Firestore {
  if (testOverride) return testOverride;
  const databaseId = firestoreDatabaseId();
  if (cachedDb && cachedDatabaseId === databaseId) return cachedDb;

  const app = obtenirApp();
  cachedDb = getFirestore(app, databaseId);
  cachedDatabaseId = databaseId;
  return cachedDb;
}

/** Retourne l'instance Firestore du bus inter-apps (`ecosystem-bus`), ou l'override de test. */
export function getEcosystemBusDb(): Firestore {
  if (testOverride) return testOverride;
  if (cachedBusDb) return cachedBusDb;
  cachedBusDb = getFirestore(obtenirApp(), ECOSYSTEM_BUS_DB_ID);
  return cachedBusDb;
}

function snapUpdateTimeIso(snap: { updateTime?: { toDate?: () => Date }; data: () => Record<string, unknown> | undefined }): string {
  const ts = snap.updateTime?.toDate?.();
  if (ts instanceof Date && Number.isFinite(ts.getTime())) return ts.toISOString();
  const data = snap.data();
  if (typeof data?.updatedAt === "string" && data.updatedAt) return data.updatedAt;
  return "1970-01-01T00:00:00.000Z";
}

function splitDocPath(docPath: string): { collection: string; id: string } {
  const clean = docPath.replace(/^\/+|\/+$/g, "");
  const parts = clean.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid Firestore docPath: ${docPath}`);
  }
  return { collection: parts[0], id: parts[1] };
}

/**
 * Adapte `firebase-admin` (ou FakeFirestore en test) vers l'interface `FirestoreClient`
 * attendue par `mcp-core` (`spend-guard`, `oauthReplay`, `confirmTokens`) avec OCC strict.
 */
export function createEcosystemBusClient() {
  const projectId = ecosystemProjectId();
  return {
    projectId,
    dbId: ECOSYSTEM_BUS_DB_ID,
    async get(docPath: string) {
      const db = getEcosystemBusDb();
      const { collection, id } = splitDocPath(docPath);
      const ref = db.collection(collection).doc(id);
      const snap = await ref.get();
      if (!snap.exists) return null;
      const data = (snap.data() ?? {}) as Record<string, unknown>;
      return {
        id: snap.id,
        name: ref.path,
        path: ref.path,
        createTime: null,
        updateTime: snapUpdateTimeIso(snap),
        data,
        fields: {},
      };
    },
    async patch(
      docPath: string,
      dataOrFields: Record<string, unknown>,
      options: { updateTime?: string; exists?: boolean; updateMask?: string[] } = {},
    ) {
      const hasUpdateTime = typeof options.updateTime === "string" && options.updateTime.trim().length > 0;
      const createOnly = options.exists === false;
      if (!hasUpdateTime && !createOnly) {
        const err = new Error("Mandatory OCC precondition missing") as Error & { code: string };
        err.code = "OCC_REQUIRED";
        throw err;
      }
      const db = getEcosystemBusDb();
      const { collection, id } = splitDocPath(docPath);
      const ref = db.collection(collection).doc(id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (createOnly && snap.exists) {
          const err = new Error(`OCC conflict: ${docPath} already exists`) as Error & { code: string };
          err.code = "OCC_CONFLICT";
          throw err;
        }
        if (hasUpdateTime) {
          if (!snap.exists || snapUpdateTimeIso(snap) !== options.updateTime?.trim()) {
            const err = new Error(`OCC conflict on ${docPath}`) as Error & { code: string };
            err.code = "OCC_CONFLICT";
            throw err;
          }
        }
        const merge = Array.isArray(options.updateMask) && options.updateMask.length > 0;
        tx.set(ref, dataOrFields, merge ? { merge: true } : {});
        return {
          id,
          name: ref.path,
          path: ref.path,
          createTime: null,
          updateTime: typeof dataOrFields.updatedAt === "string" ? dataOrFields.updatedAt : new Date().toISOString(),
          data: dataOrFields,
          fields: {},
        };
      });
    },
  };
}

/** Alloue `quantite` identifiants entiers séquentiels de façon atomique via `counters/{compteur}`. */
export async function prochainsIds(compteur: string, quantite = 1): Promise<number[]> {
  if (quantite <= 0) return [];
  const db = getFirestoreDb();
  const ref = db.collection("counters").doc(compteur);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const courant = Number(snap.data()?.next ?? 0);
    const base = Number.isFinite(courant) && courant >= 0 ? Math.floor(courant) : 0;
    tx.set(ref, { next: base + quantite, updatedAt: new Date().toISOString() }, { merge: true });
    return Array.from({ length: quantite }, (_, idx) => base + idx + 1);
  });
}

/** Alloue un nouvel identifiant entier séquentiel pour la collection donnée. */
export async function prochainId(compteur: string): Promise<number> {
  const [id] = await prochainsIds(compteur, 1);
  if (!id) throw new Error(`Impossible d'allouer un identifiant pour « ${compteur} ».`);
  return id;
}

/** Sonde légère pour `/api/sante` : vérifie que Firestore répond réellement. */
export async function verifierConnexionFirestore(): Promise<void> {
  await getFirestoreDb().collection("counters").doc("health").get();
}
