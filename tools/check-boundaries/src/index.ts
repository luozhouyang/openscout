import { allowedWorkspaceEdges } from './rules.ts';

/** Manifest dependency fields whose workspace edges are enforced. */
export const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

export type DependencyField = (typeof DEPENDENCY_FIELDS)[number];

export interface WorkspacePackage {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface BoundaryResult {
  ok: boolean;
  errors: string[];
}

/** Every workspace package lives under the same npm scope. */
export const WORKSPACE_PREFIX = '@openscout/';

/** Maps `@openscout/foo` to the `foo` used by the rules table. */
export function shortPackageName(name: string): string {
  return name.startsWith(WORKSPACE_PREFIX) ? name.slice(WORKSPACE_PREFIX.length) : name;
}

function isWorkspaceEdge(dependency: string): boolean {
  return dependency.startsWith(WORKSPACE_PREFIX);
}

/**
 * Checks every workspace edge against the allowed dependency graph.
 *
 * Any dependency (runtime, dev, peer or optional) whose name is inside the
 * workspace scope is an edge, no matter which specifier it uses. A package
 * missing from the rules table is treated as having no allowed workspace
 * dependencies, so a new package cannot quietly bypass the rules.
 */
export function checkBoundaries(packages: WorkspacePackage[]): BoundaryResult {
  const errors: string[] = [];

  for (const pkg of packages) {
    const allowed = new Set(allowedWorkspaceEdges[pkg.name] ?? []);

    for (const field of DEPENDENCY_FIELDS) {
      for (const dependency of Object.keys(pkg[field] ?? {})) {
        if (!isWorkspaceEdge(dependency)) {
          continue;
        }

        if (!allowed.has(shortPackageName(dependency))) {
          errors.push(
            `${shortPackageName(pkg.name)} -> ${shortPackageName(dependency)} is not an allowed workspace dependency (${field})`,
          );
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
