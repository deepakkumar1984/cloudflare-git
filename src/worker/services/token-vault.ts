const encoder = new TextEncoder();

export function providerConnectionAad(
  userId: string,
  provider: string
): string {
  return `provider-connection:${userId}:${provider}`;
}

export function importProxyAad(
  projectImportId: string,
  provider: string
): string {
  return `import-proxy:${projectImportId}:${provider}`;
}

/**
 * A dedicated key keeps provider connections readable when the auth secret is
 * rotated or differs between local and deployed environments.
 */
export function providerTokenSecret(env: {
  PROVIDER_TOKEN_KEY?: string;
  BETTER_AUTH_SECRET: string;
  ENVIRONMENT?: string;
}): string {
  if (env.PROVIDER_TOKEN_KEY) {
    if (env.PROVIDER_TOKEN_KEY.length < 32) {
      throw new Error("PROVIDER_TOKEN_KEY must be at least 32 characters");
    }
    if (env.PROVIDER_TOKEN_KEY === env.BETTER_AUTH_SECRET) {
      throw new Error(
        "PROVIDER_TOKEN_KEY must be distinct from BETTER_AUTH_SECRET"
      );
    }
    return env.PROVIDER_TOKEN_KEY;
  }
  if (env.ENVIRONMENT !== "development") {
    throw new Error(
      "PROVIDER_TOKEN_KEY must be set in production. It encrypts GitHub and GitLab tokens separately from the auth secret."
    );
  }
  return env.BETTER_AUTH_SECRET;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveV1Key(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`cloudflare-git:provider-token:v1:${secret}`)
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function deriveV2Key(secret: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("cloudflare-git:provider-token:v2:salt"),
      info: encoder.encode("cloudflare-git:provider-token:v2"),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts a provider token at rest with AES-256-GCM using a key derived via
 * HKDF-SHA-256 from PROVIDER_TOKEN_KEY (with dev fallback to BETTER_AUTH_SECRET)
 * and optional context-binding AAD.
 */
export async function encryptProviderToken(
  secret: string,
  plaintext: string,
  aad = ""
): Promise<string> {
  const key = await deriveV2Key(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    key,
    encoder.encode(plaintext)
  );
  return `v2.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptProviderToken(
  secret: string,
  envelope: string,
  aad = ""
): Promise<string> {
  const parts = envelope.split(".");
  if (parts.length !== 3) {
    throw new Error("Unsupported provider token envelope");
  }
  const [version, ivValue, ciphertextValue] = parts;
  if (!ivValue || !ciphertextValue) {
    throw new Error("Unsupported provider token envelope");
  }
  const iv = fromBase64(ivValue);
  if (iv.byteLength !== 12) {
    throw new Error("Unsupported provider token envelope");
  }
  const ciphertext = fromBase64(ciphertextValue);
  if (version === "v2") {
    const key = await deriveV2Key(secret);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
      key,
      ciphertext
    );
    return new TextDecoder().decode(plaintext);
  }
  if (version === "v1") {
    const key = await deriveV1Key(secret);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext
    );
    return new TextDecoder().decode(plaintext);
  }
  throw new Error("Unsupported provider token envelope");
}
