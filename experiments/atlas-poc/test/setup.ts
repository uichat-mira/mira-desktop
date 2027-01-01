// Ordinary tests must remain deterministic even when the maintainer shell
// contains credentials for an explicitly requested real-model benchmark.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('ATLAS_')) delete process.env[key];
}
process.env.ATLAS_POC_EMBED_PROVIDER = 'deterministic';
process.env.ATLAS_POC_DIM = '256';
