// The GitHub releases API as the release uses it, with fetch: built-in modules only, the sign job runs without npm (M1). Transient
// errors are retried (ADR 0012).
import { fetchRetrying, RETRY_DELAYS } from './fetch.mjs';

export class GitHub {
  // repository: owner/name. token: a GitHub token; drafts are listed only to a token that can push. api: the REST API's URL
  // (GITHUB_API_URL on Actions). log: called with a line per retry, on stderr by default.
  constructor(repository, { token, api = 'https://api.github.com', retryDelays = RETRY_DELAYS, log = (line) => console.error(line) } = {}) {
    this.repository = repository;
    this.token = token;
    this.api = api.replace(/\/$/, '');
    this.retryDelays = retryDelays;
    this.log = log;
  }

  // A path is relative to the repository's API URL; any status outside ok throws.
  async request(path, { method = 'GET', body, accept = 'application/vnd.github+json', contentType, ok = [200] } = {}) {
    const url = /^https?:\/\//.test(path) ? path : `${this.api}/repos/${this.repository}${path}`;
    const headers = {
      accept,
      'user-agent': 'camunda-infra-tools-release',
      'x-github-api-version': '2022-11-28',
      ...(this.token && { authorization: `Bearer ${this.token}` }),
      ...(contentType && { 'content-type': contentType }),
    };
    const res = await fetchRetrying(url, { method, headers, body }, this.retryDelays, this.log);
    if (!ok.includes(res.status)) throw new Error(`GitHub ${method} ${new URL(url).pathname}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res;
  }

  async json(path, options) {
    return (await this.request(path, options)).json();
  }

  // Every release, following the pages of the listing.
  async releases() {
    const releases = [];
    for (let path = '/releases?per_page=100'; path; ) {
      const res = await this.request(path);
      releases.push(...(await res.json()));
      path = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return releases;
  }

  // The assets of a release whose upload completed: a failed upload can leave one in the starter state, without content.
  async assets(release) {
    return (await this.json(`/releases/${release.id}/assets?per_page=100`)).filter((a) => a.state === 'uploaded');
  }

  // The bytes of the asset name of a release, null when it has none.
  async asset(release, name) {
    const asset = (await this.assets(release)).find((a) => a.name === name);
    if (!asset) return null;
    return Buffer.from(await (await this.request(`/releases/assets/${asset.id}`, { accept: 'application/octet-stream' })).arrayBuffer());
  }

  // Attaches bytes to a release as asset name, unless it holds them already; an asset of that name, complete or not, is replaced.
  // Returns whether it was attached.
  async attach(release, name, bytes) {
    const all = await this.json(`/releases/${release.id}/assets?per_page=100`);
    const existing = all.filter((a) => a.name === name);
    if (existing.length === 1 && existing[0].state === 'uploaded' && (await this.asset(release, name))?.equals(bytes)) return false;
    for (const { id } of existing) await this.request(`/releases/assets/${id}`, { method: 'DELETE', ok: [204] });
    const url = `${release.upload_url.replace(/\{.*\}$/, '')}?name=${encodeURIComponent(name)}`;
    await this.request(url, { method: 'POST', body: bytes, contentType: 'application/json', ok: [201] });
    return true;
  }

  // A draft keeps its tag name and target only through updates that send them: GitHub resets the tag name of a draft updated
  // without it to untagged-<hash>, and publishing that draft would create that tag. So every update sends both.
  async updateRelease(release, fields) {
    return this.json(`/releases/${release.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ tag_name: release.tag_name, target_commitish: release.target_commitish, ...fields }),
      contentType: 'application/json',
    });
  }
}
