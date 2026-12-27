import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const adapterOnly = (message) => ({
  patterns: [{ group: ["@earendil-works/*"], message }],
});

export default tseslint.config(
  { ignores: ["dist/", "node_modules/"] },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["eslint.config.js"] } } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-imports": ["error", adapterOnly("Only server/adapters/pi.ts and pi-agent.ts may import pi.")],
    },
  },
  { files: ["server/adapters/pi.ts", "server/adapters/pi-agent.ts"], rules: { "no-restricted-imports": "off" } },
  { files: ["web/**/*.{ts,tsx}"], plugins: { "react-hooks": reactHooks }, rules: reactHooks.configs.recommended.rules },
  { files: ["eslint.config.js"], extends: [tseslint.configs.disableTypeChecked] },
);
