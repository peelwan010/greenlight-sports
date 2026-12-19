import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = defineConfig([
  ...nextVitals,
  globalIgnores([".next/**", ".open-next/**", ".wrangler/**", "out/**", "build/**", "dist/**", "desktop/**", "scripts/**", "tools/**", "next-env.d.ts", "pipeline/**", "cache/**"]),
]);

export default eslintConfig;
