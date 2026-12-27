# Reproduce the Yopo Firefox desktop build

Use Windows x64, [Node.js 24](https://nodejs.org/en/download) and
[pnpm 10.11.1](https://pnpm.io/installation) as pinned in package.json.
Extract this ZIP into an empty folder. From the directory containing
pnpm-lock.yaml, run the commands below with access to the public registry.

    pnpm install --frozen-lockfile
    pnpm --filter @yopo/extension build:firefox

Compare all files in apps/extension/.output/firefox-mv3/ by path and bytes
with the contents of the submitted unsigned ZIP, ignoring ZIP timestamps.
No credentials, Git history or Windows companion are needed to build.
The package manifests already contain the release version.

The build script in apps/extension/package.json uses WXT and Vite for the
TypeScript and React sources in apps/extension/src and packages/. The web
workspace manifest keeps the workspace in sync with the lockfile.
The separate native app is available at https://yopo.milly.me/#setup.
