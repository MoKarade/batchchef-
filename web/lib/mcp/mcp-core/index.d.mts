export * from './orchestration-playbooks.mjs';

export const BODY_MAX_BYTES: number;
export const DEFAULT_BASE_URL: string;
export const SECURITY_HEADERS: Readonly<Record<string, string>>;
export const MCP_PROTOCOL_LATEST: string;
export const MCP_PROTOCOL_VERSIONS: readonly string[];
export const OAUTH_CONSENT_CSP: string;
export function renderConsentHtml(
  appName: string,
  params?: Record<string, string | undefined>,
  errorMessage?: string,
): string;
export const ECOSYSTEM_BUS_DB_ID: 'ecosystem-bus';
export const AI_SPEND_GUARD_DOC_PATH: 'governance/aiSpendGuard';
export const DEFAULT_GLOBAL_CAP_CAD: number;
export const DEFAULT_USD_TO_CAD: number;
export const DEFAULT_RESERVE_CAD: number;
export const DEFAULT_APP_CAPS_CAD: Readonly<Record<string, number>>;

export interface FirestoreDocRecord {
  id: string;
  name: string;
  path: string;
  createTime: string | null;
  updateTime: string | null;
  data: Record<string, unknown>;
  fields: Record<string, unknown>;
}

export interface FirestoreClient {
  projectId: string;
  dbId: string;
  baseUrl?: string;
  get: (docPath: string, options?: { maskFieldPaths?: string[]; signal?: AbortSignal }) => Promise<FirestoreDocRecord | null>;
  patch: (
    docPath: string,
    dataOrFields: Record<string, unknown>,
    options?: { updateTime?: string; exists?: boolean; updateMask?: string[]; signal?: AbortSignal },
  ) => Promise<FirestoreDocRecord>;
  sibling?: (peerDbId: string) => FirestoreClient;
}

export function redirectUriAdmises(rawUri: string): boolean;
export function redirectUriAllowed(rawUri: string): boolean;
export function deriveClientSecret(mcpToken: string, appId: string, clientId: string): string;
export function signMcpToken(
  mcpToken: string,
  payload: Record<string, unknown>,
  opts?: { appId?: string; tokenPrefix?: string },
): string;
export function verifyMcpToken(
  mcpToken: string,
  token: string,
  expectedType: string,
  nowMs?: number,
  opts?: { appId?: string; tokenPrefix?: string },
): Record<string, unknown> | null;
export function mcpCorsHeaders(): Record<string, string>;
export function handleMcpRequest(
  request: Request,
  opts?: Record<string, unknown>,
  ctx?: Record<string, unknown>,
): Promise<Response>;

export function firestoreClient(
  projectId: string,
  dbId?: string,
  opts?: Record<string, unknown>,
): FirestoreClient;

export interface SpendGuardOutcome<T = unknown> {
  ok: boolean;
  status: number;
  error?: string;
  reason?: string;
  result?: T;
  usage?: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    costCad: number;
    usdToCad: number;
  };
  budget?: {
    month: string;
    appId: string;
    totalCad: number;
    capCadGlobal: number;
    appSpendCad: number;
    appCapCad: number;
  };
}

export function calculateGeminiCost(opts?: {
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  usdToCad?: number;
}): {
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  costCad: number;
  usdToCad: number;
};

export function reserveAndRecordAiSpend<T = unknown>(opts: {
  busFirestore?: FirestoreClient;
  firestore?: FirestoreClient;
  projectId?: string;
  fetchImpl?: typeof fetch;
  appId: string;
  model?: string;
  estimatedCad?: number;
  usdToCad?: number;
  now?: () => number;
  execute: () => Promise<T>;
}): Promise<SpendGuardOutcome<T>>;

export function handleAiGenerate(
  request: Request,
  opts?: Record<string, unknown>,
): Promise<Response>;

export interface PiiFinding {
  category: string;
  rule: string;
  path: string;
  matchPreview: string;
}

export function scanForSecretsAndPii(
  input: unknown,
  opts?: { allowEmails?: boolean; allowGps?: boolean; allowedEmails?: string[]; allowedEmailDomains?: string[] },
): { ok: boolean; findings: PiiFinding[] };

export function containsSecretOrPii(
  input: unknown,
  opts?: { allowEmails?: boolean; allowGps?: boolean; allowedEmails?: string[]; allowedEmailDomains?: string[] },
): boolean;

export function assertNoSecretsOrPii<T>(
  input: T,
  opts?: { allowEmails?: boolean; allowGps?: boolean; allowedEmails?: string[]; allowedEmailDomains?: string[] },
): T;

export function redactSecretsAndPii(
  text: string,
  opts?: { allowEmails?: boolean; allowGps?: boolean; allowedEmails?: string[]; allowedEmailDomains?: string[] },
): string;
