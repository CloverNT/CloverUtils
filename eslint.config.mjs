import antfu from "@antfu/eslint-config";

export default antfu({
    formatters: {
        markdown: "prettier",
    },

    stylistic: {
        indent: 4,
        quotes: "double",
        semi: true,
        braceStyle: "stroustrup",

        overrides: {
            "style/quote-props": ["warn", "as-needed"],
            "style/template-curly-spacing": ["warn", "never"],
            "style/object-curly-spacing": ["warn", "always"],
            "style/array-bracket-spacing": ["warn", "never"],
            "style/computed-property-spacing": ["warn", "never"],
            "style/comma-spacing": [
                "warn",
                {
                    before: false,
                    after: true,
                },
            ],
            "style/comma-dangle": [
                "warn",
                {
                    arrays: "always-multiline",
                    objects: "always-multiline",
                    imports: "always-multiline",
                    exports: "always-multiline",
                    functions: "always-multiline",
                    generics: "always-multiline",
                    tuples: "always-multiline",
                    enums: "always-multiline",
                },
            ],
            "style/member-delimiter-style": [
                "warn",
                {
                    multiline: {
                        delimiter: "semi",
                        requireLast: true,
                    },
                    singleline: {
                        delimiter: "semi",
                        requireLast: false,
                    },
                    multilineDetection: "brackets",
                },
            ],
            "style/arrow-parens": ["warn", "as-needed"],
            "style/no-trailing-spaces": "warn",
            "style/eol-last": ["warn", "always"],
            "style/no-mixed-operators": "off",
        },
    },

    typescript: {
        tsconfigPath: "tsconfig.json",
        overrides: {
            "ts/consistent-type-definitions": ["warn", "interface"],
            "ts/consistent-type-imports": [
                "warn",
                {
                    prefer: "type-imports",
                    fixStyle: "separate-type-imports",
                    disallowTypeAnnotations: false,
                },
            ],
            "perfectionist/sort-interfaces": "off",
            "perfectionist/sort-object-types": "off",
            "perfectionist/sort-union-types": "off",
            "perfectionist/sort-intersection-types": "off",
            "perfectionist/sort-classes": "off",
            "perfectionist/sort-objects": "off",
        },
        overridesTypeAware: {
            "ts/no-unnecessary-type-assertion": "warn",
            "ts/non-nullable-type-assertion-style": "warn",
            "ts/no-floating-promises": "warn",
            "ts/no-misused-promises": "warn",
            "ts/promise-function-async": "off",
            "ts/switch-exhaustiveness-check": "off",
            "ts/strict-boolean-expressions": "off",
        },
    },

    jsonc: {
        overrides: {
            "jsonc/indent": ["warn", 4],
            "jsonc/quotes": ["warn", "double"],
            "jsonc/comma-style": ["warn", "last"],
            "jsonc/no-comments": "warn",
            "jsonc/sort-keys": "off",
        },
    },

    yaml: {
        overrides: {
            "yaml/indent": ["warn", 2],
        },
    },

    ignores: [
        ".github/modernize/**",
        "dist/**",
        "build/**",
        "build-*/**",
        "native/**",
        "scripts/**",
        "pnpm-lock.yaml",
    ],
}, {
    files: ["**/*.{js,ts,mjs,mts}"],
    rules: {
        "antfu/consistent-list-newline": "off",
        "antfu/consistent-chaining": "warn",
        "antfu/if-newline": "warn",
        "antfu/top-level-function": "warn",
        "unused-imports/no-unused-imports": "warn",
    },
});
