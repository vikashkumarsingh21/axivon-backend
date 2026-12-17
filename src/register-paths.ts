/**
 * Path registration for unbundled local Node.js execution (CommonJS / ts-node / node).
 *
 * In Cloudflare Workers (workerd) and bundled production builds, esbuild statically
 * resolves all path aliases (@/*) at build time, and Node-specific globals (__dirname, __filename)
 * are undefined in standard ES module worker environments.
 */
if (typeof __dirname !== "undefined") {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tsConfigPaths = require("tsconfig-paths");
    if (typeof tsConfigPaths.register === "function") {
      tsConfigPaths.register({
        baseUrl: __dirname,
        paths: {
          "@/*": ["*"],
        },
      });
    }
  } catch {
    // tsconfig-paths registration ignored in environments that do not support it
  }
}
