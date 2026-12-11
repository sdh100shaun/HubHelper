/**
 * Policy File Loader
 *
 * Loads and validates catalog.yaml and profile.yaml files.
 * Uses Zod for runtime validation against schemas.
 *
 * @module policy/loader
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { PolicyLoadError, PolicyValidationError } from './errors.js';
import { type Catalog, CatalogSchema, type Profile, ProfileSchema } from './types.js';

/**
 * Load and validate a catalog file
 */
export async function loadCatalog(filePath: string): Promise<Catalog> {
  try {
    const absolutePath = path.resolve(filePath);
    const content = await fs.readFile(absolutePath, 'utf-8');

    // Parse YAML
    let parsed: unknown;
    try {
      parsed = parseYaml(content);
    } catch (error) {
      throw new PolicyLoadError(
        `Failed to parse YAML: ${error instanceof Error ? error.message : 'Unknown error'}`,
        absolutePath,
        error instanceof Error ? error : undefined
      );
    }

    // Validate against schema
    const result = CatalogSchema.safeParse(parsed);
    if (!result.success) {
      throw new PolicyValidationError('Catalog validation failed', absolutePath, result.error);
    }

    return result.data;
  } catch (error) {
    if (error instanceof PolicyLoadError || error instanceof PolicyValidationError) {
      throw error;
    }

    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new PolicyLoadError(`Catalog file not found: ${filePath}`, filePath);
    }

    throw new PolicyLoadError(
      `Failed to load catalog: ${error instanceof Error ? error.message : 'Unknown error'}`,
      filePath,
      error instanceof Error ? error : undefined
    );
  }
}

/**
 * Load and validate a profile file
 */
export async function loadProfile(filePath: string): Promise<Profile> {
  try {
    const absolutePath = path.resolve(filePath);
    const content = await fs.readFile(absolutePath, 'utf-8');

    // Parse YAML
    let parsed: unknown;
    try {
      parsed = parseYaml(content);
    } catch (error) {
      throw new PolicyLoadError(
        `Failed to parse YAML: ${error instanceof Error ? error.message : 'Unknown error'}`,
        absolutePath,
        error instanceof Error ? error : undefined
      );
    }

    // Validate against schema
    const result = ProfileSchema.safeParse(parsed);
    if (!result.success) {
      throw new PolicyValidationError('Profile validation failed', absolutePath, result.error);
    }

    return result.data;
  } catch (error) {
    if (error instanceof PolicyLoadError || error instanceof PolicyValidationError) {
      throw error;
    }

    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new PolicyLoadError(`Profile file not found: ${filePath}`, filePath);
    }

    throw new PolicyLoadError(
      `Failed to load profile: ${error instanceof Error ? error.message : 'Unknown error'}`,
      filePath,
      error instanceof Error ? error : undefined
    );
  }
}

const CATALOG_EXTENSIONS = new Set(['.yaml', '.yml']);

/** True when `target` is `root` or inside it. Both must be absolute, real paths. */
function isWithin(root: string, target: string): boolean {
  const relativePath = path.relative(root, target);
  const leavesRoot = relativePath === '..' || relativePath.startsWith(`..${path.sep}`);
  return !leavesRoot && !path.isAbsolute(relativePath);
}

/**
 * Resolve a profile's `catalog-ref.href` and check it is safe to load.
 *
 * A profile may only reference a `.yaml`/`.yml` catalog inside its own
 * directory or the current working directory. Without this, a profile from
 * an untrusted source could load controls and severities from anywhere on
 * disk. Symbolic links are resolved before the check, so a link inside an
 * allowed directory cannot point outside it.
 */
export async function resolveCatalogPath(href: string, profilePath: string): Promise<string> {
  const profileDir = path.dirname(path.resolve(profilePath));
  const catalogPath = path.resolve(profileDir, href);
  const rejection = `Catalog reference "${href}" must be a .yaml or .yml file in the profile's directory or the current directory`;

  if (href.includes('\0') || !CATALOG_EXTENSIONS.has(path.extname(catalogPath).toLowerCase())) {
    throw new PolicyLoadError(rejection, profilePath);
  }

  const lexicalRoots = [profileDir, path.resolve(process.cwd())];
  const realRoots = await Promise.all(lexicalRoots.map((root) => fs.realpath(root)));

  // Check the location before touching the file, so a profile cannot use the
  // "not found" message to learn whether files exist outside the allowed directories.
  if (![...lexicalRoots, ...realRoots].some((root) => isWithin(root, catalogPath))) {
    throw new PolicyLoadError(rejection, profilePath);
  }

  let realCatalog: string;
  try {
    realCatalog = await fs.realpath(catalogPath);
  } catch (error) {
    throw new PolicyLoadError(
      `Catalog not found: ${href}`,
      profilePath,
      error instanceof Error ? error : undefined
    );
  }

  // Check again after resolving symbolic links, which may point elsewhere.
  if (!realRoots.some((root) => isWithin(root, realCatalog))) {
    throw new PolicyLoadError(rejection, profilePath);
  }

  return realCatalog;
}

/**
 * Load catalog referenced by a profile
 *
 * Resolves the catalog href relative to the profile's directory, and only
 * within the directories `resolveCatalogPath` allows.
 */
export async function loadCatalogForProfile(
  profile: Profile,
  profilePath: string
): Promise<Catalog> {
  const catalogPath = await resolveCatalogPath(profile['catalog-ref'].href, profilePath);

  const catalog = await loadCatalog(catalogPath);

  // Verify version matches
  if (catalog.metadata.version !== profile['catalog-ref'].version) {
    throw new PolicyLoadError(
      `Catalog version mismatch: profile expects ${profile['catalog-ref'].version}, catalog is ${catalog.metadata.version}`,
      catalogPath
    );
  }

  return catalog;
}
