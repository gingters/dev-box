// Minimal ambient declarations for Node.js built-ins used by standalone scripts
// in this directory, so editors type-check without requiring `@types/node`.

interface ImportMeta {
  readonly url: string;
}

declare const process: {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  exitCode?: number;
};

declare const console: {
  log(...data: unknown[]): void;
  error(...data: unknown[]): void;
};

declare const Buffer: {
  from(
    input: string,
    encoding: "utf8" | "base64",
  ): { toString(encoding: "utf8" | "base64"): string };
};

interface FetchHeaders {
  get(name: string): string | null;
}

interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: FetchHeaders;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

declare function fetch(
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<FetchResponse>;

declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: string, encoding: "utf8"): void;
  export function readdirSync(path: string): string[];
  const fs: {
    existsSync: typeof existsSync;
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
    readdirSync: typeof readdirSync;
  };
  export default fs;
}

declare module "node:crypto" {
  export interface Hash {
    update(data: Uint8Array | string): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha256" | "sha512"): Hash;
  const crypto: {
    createHash: typeof createHash;
  };
  export default crypto;
}

declare module "node:path" {
  export function basename(p: string): string;
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  const path: {
    basename: typeof basename;
    dirname: typeof dirname;
    join: typeof join;
    resolve: typeof resolve;
  };
  export default path;
}

declare module "node:module" {
  export function createRequire(filename: string): (id: string) => unknown;
}

declare module "node:url" {
  export function fileURLToPath(url: string): string;
}
