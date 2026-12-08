// Ordinary tests must remain deterministic even when the maintainer shell
// contains credentials for an explicitly requested real-model run.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('ATLAS_')) delete process.env[key];
}
