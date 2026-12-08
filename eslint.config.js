import tseslint from "typescript-eslint";

const bannedDom = ["innerHTML", "outerHTML", "insertAdjacentHTML"].map((p) => ({
  selector: `MemberExpression[property.name='${p}']`,
  message: `${p} is banned: render text with textContent (see src/client/h.ts).`,
}));

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "public/content/**", "content/drafts/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-syntax": [
        "error",
        ...bannedDom,
        { selector: "CallExpression[callee.object.name='document'][callee.property.name='write']", message: "document.write is banned." },
      ],
    },
  },
  {
    // Only safeFetch.ts may import undici or node:http(s). Everything outbound to a user-influenced URL goes through it.
    files: ["src/**/*.ts", "api/**/*.ts"],
    ignores: ["src/server/safeFetch.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { paths: ["undici", "http", "https", "node:http", "node:https"].map((name) => ({ name, allowTypeImports: true })) }],
    },
  },
  {
    // The global fetch is banned outside the providers (fixed hosts built from constants) and safeFetch.ts.
    files: ["src/**/*.ts", "api/**/*.ts"],
    ignores: ["src/server/providers/**", "src/server/safeFetch.ts", "src/client/**"],
    rules: { "no-restricted-globals": ["error", "fetch"] },
  },
);
