export interface ManifestFileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface ManifestExclusion {
  path: string;
  kind: 'dir' | 'file';
  reason: string;
}

export interface ContentManifest {
  manifest_version: number;
  root: string;
  generated_by: string;
  algorithm: { file_hash: string; ordering: string; aggregate: string };
  file_count: number;
  total_bytes: number;
  exclusions: ManifestExclusion[];
  skipped_symlinks_or_special: ManifestExclusion[];
  aggregate_sha256: string;
  files: ManifestFileEntry[];
}

export interface ManifestVerification {
  ok: boolean;
  recorded_aggregate: string;
  rebuilt_aggregate: string;
  file_count: number;
  added: string[];
  removed: string[];
  changed: string[];
}

export declare const DEFAULT_ROOT: string;
export declare const DEFAULT_MANIFEST: string;
export declare const EXCLUDED_DIRS: ReadonlyArray<[string, string]>;
export declare const EXCLUDED_PATHS: ReadonlyArray<[string, string]>;
export declare function generatedEvidenceDirs(): Map<string, string>;
export declare function buildManifest(
  root?: string,
  options?: { outPath?: string },
): ContentManifest;
export declare function serializeManifest(manifest: ContentManifest): string;
export declare function verifyManifest(
  root?: string,
  options?: { outPath?: string },
): ManifestVerification;
