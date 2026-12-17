// Flat config for ESLint v9. Replaces the former ".eslintrc.cjs" and ".eslintignore".
import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";

export default [
  {
    ignores: [
      "__mocks__/**",
      "__tests__/**",
      "coverage/**",
      "dist/**",
      "images/screenshots/**",
      "node_modules/**",
      "test_profile/**",
      "notes.txt",
      "package-lock.json",
      "**/*.xpi",
      "**/*.xcf",
    ],
  },

  // Base rules for all files.
  js.configs.recommended,

  // TypeScript files.
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsParser,
      sourceType: "module",
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      // TypeScript itself checks for undefined variables.
      "no-undef": "off",
      // The WebExtension APIs are untyped ambient globals ("declare const browser: any").
      // Therefore "any" is used deliberately. See AGENTS.md.
      "@typescript-eslint/no-explicit-any": "off",
      // An underscore prefix marks deliberately unused parameters (e.g. "_info").
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
    },
  },

  // Plain JS content script. Runs inside Thunderbird, not in Node.
  {
    files: ["src/*.js"],
    languageOptions: {
      globals: {
        browser: "readonly",
        messenger: "readonly",
        window: "readonly",
      },
    },
  },
];
