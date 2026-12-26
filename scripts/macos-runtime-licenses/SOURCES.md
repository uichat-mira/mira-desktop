# macOS runtime source inventory

- Node and npm/npx (including bundled notices) come from the same Node archive. See node-runtime/LICENSE and lib/node_modules/npm/LICENSE. https://nodejs.org/dist/v26.13.1/node-v26.13.1.tar.gz
- Git 2.56.1 (GPL-2.0) and Git LFS 3.8.1 (MIT). Build recipe and dependencies https://github.com/desktop/dugite-native/tree/238326e and sources https://github.com/git/git/tree/v2.56.1 and https://github.com/git-lfs/git-lfs/tree/v3.8.1. Optional Git Credential Manager and .NET excluded. HTTPS uses macOS system libraries and trust store.
- uv and uvx 0.11.31 (MIT option) https://github.com/astral-sh/uv/tree/0.11.31
- ripgrep 15.2.0 (MIT option) https://github.com/BurntSushi/ripgrep/tree/15.2.0
- jq 1.8.1 including bundled notices https://github.com/jqlang/jq/tree/jq-1.8.1

See manifest.json for archive locations and digests. Before redistribution, supply complete corresponding GPL source including build scripts and patches alongside the binaries. This inventory alone does not provide the source archive.
