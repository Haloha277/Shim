import { parseMetadata } from "./metadata";
import type { UserScript } from "./types";

const BACKUP_FORMAT = "shim-encrypted-backup";
const BACKUP_VERSION = 1;
const KDF_ITERATIONS = 310_000;
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface BackupPayload {
  format: "shim-backup-payload";
  version: 1;
  exportedAt: string;
  scripts: UserScript[];
  values: Record<string, Record<string, unknown>>;
}
interface EncryptedEnvelope {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  salt: string;
  iv: string;
  ciphertext: string;
}
export interface RestoredBackup {
  scripts: UserScript[];
  values: Record<string, Record<string, unknown>>;
  exportedAt: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}
function fromBase64(value: string, maxBytes: number): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length > Math.ceil(maxBytes * 4 / 3) + 8) {
    throw new Error("Backup contains invalid encoded data.");
  }
  const binary = atob(value);
  if (binary.length > maxBytes) throw new Error("Backup data exceeds the size limit.");
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  if (password.length < 12 || password.length > 256) throw new Error("Use a backup password between 12 and 256 characters.");
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: asArrayBuffer(salt), iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}
function validatePayload(input: unknown): BackupPayload {
  if (!input || typeof input !== "object") throw new Error("Backup content is invalid.");
  const payload = input as Partial<BackupPayload>;
  if (payload.format !== "shim-backup-payload" || payload.version !== 1 || !Array.isArray(payload.scripts)) {
    throw new Error("Backup format or version is not supported.");
  }
  if (payload.scripts.length > 1000) throw new Error("Backup contains too many scripts.");
  const scripts: UserScript[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const raw of payload.scripts) {
    if (!raw || typeof raw !== "object") throw new Error("Backup contains an invalid script entry.");
    const item = raw as Partial<UserScript>;
    if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id) || seen.has(item.id)) {
      throw new Error("Backup contains an invalid or duplicate script ID.");
    }
    if (typeof item.source !== "string" || !item.source.trim() || item.source.length > MAX_SCRIPT_BYTES) {
      throw new Error("Backup contains an invalid script source.");
    }
    total += encoder.encode(item.source).byteLength;
    if (total > MAX_BACKUP_BYTES) throw new Error("Backup scripts exceed the size limit.");
    const metadata = parseMetadata(item.source);
    if (!metadata.match.length && !metadata.include.length) throw new Error("A restored script has no URL matching rules.");
    seen.add(item.id);
    scripts.push({
      id: item.id,
      source: item.source,
      metadata,
      enabled: false,
      createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now()
    });
  }
  const valuesInput = payload.values && typeof payload.values === "object" && !Array.isArray(payload.values)
    ? payload.values : {};
  const values = Object.create(null) as Record<string, Record<string, unknown>>;
  for (const [id, entry] of Object.entries(valuesInput)) {
    if (!seen.has(id) || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    values[id] = entry as Record<string, unknown>;
  }
  return {
    format: "shim-backup-payload",
    version: 1,
    exportedAt: typeof payload.exportedAt === "string" ? payload.exportedAt : new Date().toISOString(),
    scripts,
    values
  };
}

export async function encryptBackup(
  scripts: UserScript[],
  values: Record<string, Record<string, unknown>>,
  password: string
): Promise<string> {
  const payload = validatePayload({
    format: "shim-backup-payload", version: 1,
    exportedAt: new Date().toISOString(), scripts, values
  });
  const plain = encoder.encode(JSON.stringify(payload));
  if (plain.byteLength > MAX_BACKUP_BYTES) throw new Error("Backup exceeds the 25 MB safety limit.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, KDF_ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(BACKUP_FORMAT + ":" + BACKUP_VERSION) },
    key,
    plain
  );
  const envelope: EncryptedEnvelope = {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, kdf: "PBKDF2-SHA256",
    iterations: KDF_ITERATIONS, cipher: "AES-256-GCM",
    salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext))
  };
  return JSON.stringify(envelope, null, 2);
}

export async function decryptBackup(serialized: string, password: string): Promise<RestoredBackup> {
  if (serialized.length > MAX_BACKUP_BYTES * 2) throw new Error("Backup file is too large.");
  let envelope: Partial<EncryptedEnvelope>;
  try { envelope = JSON.parse(serialized) as Partial<EncryptedEnvelope>; }
  catch { throw new Error("Backup file is not valid JSON."); }
  if (envelope.format !== BACKUP_FORMAT || envelope.version !== BACKUP_VERSION ||
      envelope.kdf !== "PBKDF2-SHA256" || envelope.cipher !== "AES-256-GCM") {
    throw new Error("Unsupported encrypted backup format.");
  }
  if (typeof envelope.iterations !== "number" || envelope.iterations < 200_000 || envelope.iterations > 600_000) {
    throw new Error("Backup key-derivation parameters are invalid.");
  }
  if (typeof envelope.salt !== "string" || typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") {
    throw new Error("Backup is missing encryption data.");
  }
  const salt = fromBase64(envelope.salt, 16);
  const iv = fromBase64(envelope.iv, 12);
  const ciphertext = fromBase64(envelope.ciphertext, MAX_BACKUP_BYTES + 32);
  if (salt.byteLength !== 16 || iv.byteLength !== 12) throw new Error("Backup encryption parameters are invalid.");
  try {
    const key = await deriveKey(password, salt, envelope.iterations);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asArrayBuffer(iv), additionalData: encoder.encode(BACKUP_FORMAT + ":" + BACKUP_VERSION) },
      key,
      asArrayBuffer(ciphertext)
    );
    const payload = validatePayload(JSON.parse(decoder.decode(plaintext)) as unknown);
    return { scripts: payload.scripts, values: payload.values, exportedAt: payload.exportedAt };
  } catch {
    throw new Error("Could not decrypt this backup. Check the password or file integrity.");
  }
}
