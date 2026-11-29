import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolves to <package-root>/dist/utils/ at runtime (or <package-root>/src/utils/ under tsx).
// Two levels up is the package root in both cases.
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const BUNDLED_POLICIES_DIR = path.join(PACKAGE_ROOT, 'policies');

export const DEFAULT_PROFILE_PATH = path.join(BUNDLED_POLICIES_DIR, 'default.yaml');
