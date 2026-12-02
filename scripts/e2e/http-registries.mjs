// Preloaded by the end-to-end run (run.mjs) into scripts/build.mjs with node --import, never by a workflow: build.mjs pushes over
// https, as to ghcr.io, and the local registry:2 containers serve http. Sends the requests to the hosts of E2E_HTTP_REGISTRIES
// (comma-separated <host>:<port>) over http; every other request as it is.
const hosts = new Set((process.env.E2E_HTTP_REGISTRIES ?? '').split(',').filter(Boolean));
const fetchHttps = globalThis.fetch;

globalThis.fetch = (input, init) => {
  if (typeof input !== 'string' && !(input instanceof URL)) return fetchHttps(input, init);
  const url = new URL(input);
  if (url.protocol !== 'https:' || !hosts.has(url.host)) return fetchHttps(input, init);
  url.protocol = 'http:';
  return fetchHttps(url, init);
};
