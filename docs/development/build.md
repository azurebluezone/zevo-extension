# Build and package

## Requirements

- Node.js 22 or later and npm (the locked development toolchain requires Node.js 22).
- Dependencies installed with `npm install`.

## Type-check source

```bash
npm run test-compile
```

This runs the root TypeScript project. It excludes test sources.

## Run tests

```bash
npm test
```

This compiles tests with `tsconfig.test.json`, then runs Node's test runner. See [Testing](testing.md).

## Lint

```bash
npm run lint
```

## Build and package

```bash
npm run esbuild
npm run package
```

The manifest version controls the generated VSIX filename. `package-lock.json` must be updated by npm whenever package metadata changes. Before publishing, confirm the version and package identity in `package.json`, README, and lockfile.
