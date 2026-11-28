// Resolve the app's "@/..." TypeScript imports when the tests run under node.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

export async function resolve(specifier, context, nextResolve) {
  // next@14.2.5 has no "exports" map. Node's native ESM loader will not
  // resolve the extensionless CJS entry that the Next bundler accepts.
  if (specifier === "next/server") {
    return nextResolve(
      pathToFileURL(path.join(root, "node_modules/next/server.js")).href,
      context,
    );
  }
  if (specifier.startsWith("@/")) {
    const base = path.join(root, "src", specifier.slice(2));
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`];
    for (const candidate of candidates) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}
