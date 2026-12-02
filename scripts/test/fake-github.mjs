// Fake GitHub releases API for tests, over http on 127.0.0.1: releases (paginated, drafts listed only to a token that can push),
// their assets (downloads redirect, as on GitHub), asset uploads and deletions, and release updates, where a draft updated without
// its tag name loses it, as on GitHub. Records every request but GETs in writes.
import { createServer } from 'node:http';

export const PUSH_TOKEN = 'app-token';
export const READ_TOKEN = 'job-token';

const body = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

export class FakeGitHub {
  releases = [];
  assets = new Map(); // asset id → { id, release, name, state, bytes }
  writes = []; // "<method> <path>"
  pageSize = 100;
  failing = new Set(); // "<method> <path pattern>" of requests answering 500
  onPublish = () => {}; // called with a release once a draft is published
  nextId = 1;

  constructor(repository = 'camunda/infra-tools') {
    this.repository = repository;
  }

  async start() {
    this.server = createServer((req, res) => this.handle(req, res).catch((err) => res.writeHead(500).end(err.stack)));
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
  }

  stop() {
    return new Promise((resolve) => this.server.close(resolve));
  }

  addRelease(fields) {
    const id = this.nextId++;
    const release = { id, name: fields.tag_name, draft: false, prerelease: false, body: '', target_commitish: 'main', ...fields };
    release.upload_url = `${this.url}/uploads/repos/${this.repository}/releases/${id}/assets{?name,label}`;
    this.releases.push(release);
    return release;
  }

  release(tag) {
    return this.releases.find((r) => r.tag_name === tag);
  }

  addAsset(release, name, bytes, state = 'uploaded') {
    const id = this.nextId++;
    this.assets.set(id, { id, release: release.id, name, state, bytes: Buffer.from(bytes) });
  }

  // The bytes of an asset of release tag, undefined without one.
  asset(tag, name) {
    const release = this.release(tag);
    return [...this.assets.values()].find((a) => a.release === release?.id && a.name === name)?.bytes;
  }

  async handle(req, res) {
    const url = new URL(req.url, this.url);
    const key = `${req.method} ${url.pathname}`;
    if (req.method !== 'GET') this.writes.push(key);
    if ([...this.failing].some((f) => new RegExp(`^${f}$`).test(key))) return res.writeHead(500).end('injected');
    const json = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    const download = url.pathname.match(/^\/download\/(\d+)$/);
    if (download) return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(this.assets.get(Number(download[1]))?.bytes);
    const upload = url.pathname.match(new RegExp(`^/uploads/repos/${this.repository}/releases/(\\d+)/assets$`));
    if (upload) {
      if (req.method !== 'POST' || token !== PUSH_TOKEN) return res.writeHead(403).end();
      const name = url.searchParams.get('name');
      if ([...this.assets.values()].some((a) => a.release === Number(upload[1]) && a.name === name)) return json(422, { errors: [{ code: 'already_exists' }] });
      this.addAsset({ id: Number(upload[1]) }, name, await body(req));
      return json(201, {});
    }
    const prefix = `/repos/${this.repository}`;
    if (!url.pathname.startsWith(prefix)) return res.writeHead(404).end();
    const path = url.pathname.slice(prefix.length);
    if (path === '/releases' && req.method === 'GET') {
      const visible = this.releases.filter((r) => !r.draft || token === PUSH_TOKEN);
      const page = Number(url.searchParams.get('page') ?? 1);
      const n = Math.min(Number(url.searchParams.get('per_page') ?? 30), this.pageSize);
      const headers = { 'content-type': 'application/json' };
      if (visible.length > page * n) headers.link = `<${this.url}${prefix}/releases?per_page=${n}&page=${page + 1}>; rel="next"`;
      // Newest first, as on GitHub.
      return res.writeHead(200, headers).end(JSON.stringify([...visible].reverse().slice((page - 1) * n, page * n)));
    }
    const assets = path.match(/^\/releases\/(\d+)\/assets$/);
    if (assets && req.method === 'GET') {
      return json(200, [...this.assets.values()].filter((a) => a.release === Number(assets[1])).map(({ id, name, state }) => ({ id, name, state })));
    }
    const asset = path.match(/^\/releases\/assets\/(\d+)$/);
    if (asset && req.method === 'GET') {
      if (!this.assets.has(Number(asset[1]))) return res.writeHead(404).end();
      return res.writeHead(302, { location: `${this.url}/download/${asset[1]}` }).end();
    }
    if (asset && req.method === 'DELETE') {
      if (token !== PUSH_TOKEN) return res.writeHead(403).end();
      this.assets.delete(Number(asset[1]));
      return res.writeHead(204).end();
    }
    const release = path.match(/^\/releases\/(\d+)$/);
    if (release && req.method === 'PATCH') {
      if (token !== PUSH_TOKEN) return res.writeHead(403).end();
      const found = this.releases.find((r) => r.id === Number(release[1]));
      const fields = JSON.parse(await body(req));
      if (found.draft && !fields.tag_name) fields.tag_name = `untagged-${found.id}`;
      const publishing = found.draft && fields.draft === false;
      Object.assign(found, fields);
      if (publishing) await this.onPublish(found);
      return json(200, found);
    }
    return res.writeHead(404).end();
  }
}
