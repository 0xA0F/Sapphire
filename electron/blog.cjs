'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const KEEP_ALIVE_HTTP = new http.Agent({ keepAlive: true, maxSockets: 4 });
const KEEP_ALIVE_HTTPS = new https.Agent({ keepAlive: true, maxSockets: 4 });

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function normalizeSiteUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/\/+$/, '');
}

function wpRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 25000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error('博客地址格式不正确'));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const client = isHttps ? https : http;
    const reqHeaders = { ...headers };
    if (body !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: reqHeaders,
        agent: isHttps ? KEEP_ALIVE_HTTPS : KEEP_ALIVE_HTTP,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('博客请求超时')));
    req.on('error', (err) => reject(err));
    if (body !== null) req.write(body);
    req.end();
  });
}

function stripHtml(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

function formatPost(p, postType = 'post') {
  const content = p.content?.raw ?? p.content?.rendered ?? '';
  const excerpt = stripHtml(p.excerpt?.raw ?? p.excerpt?.rendered ?? '');
  const preview = excerpt || stripHtml(content).slice(0, 100);
  return {
    id: p.id,
    postType,
    title: decodeEntities(p.title?.raw ?? p.title?.rendered ?? ''),
    preview,
    status: p.status || 'draft',
    date: p.date || '',
    modified: p.modified || '',
    link: p.link || '',
    slug: p.slug || '',
    excerpt,
    content,
    categories: Array.isArray(p.categories) ? p.categories : [],
  };
}

function endpointForType(postType) {
  return postType === 'shuoshuo' ? 'shuoshuo' : 'posts';
}

class BlogManager {
  constructor({ userDataDir }) {
    this.userDataDir = userDataDir;
    this.configFile = path.join(userDataDir, 'blog-config.json');
  }

  getConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const raw = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
        return {
          siteUrl: normalizeSiteUrl(raw.siteUrl || ''),
          siteName: String(raw.siteName || '我的博客').trim(),
          username: String(raw.username || '').trim(),
          appPassword: String(raw.appPassword || '').trim(),
        };
      }
    } catch {
      // ignore
    }
    return {
      siteUrl: '',
      siteName: '我的博客',
      username: '',
      appPassword: '',
    };
  }

  getPublicConfig() {
    const cfg = this.getConfig();
    return {
      configured: Boolean(cfg.siteUrl && cfg.username && cfg.appPassword),
      siteUrl: cfg.siteUrl,
      siteName: cfg.siteName,
      username: cfg.username,
      hasPassword: Boolean(cfg.appPassword),
    };
  }

  saveConfig(partial) {
    const cur = this.getConfig();
    const next = {
      siteUrl: partial.siteUrl !== undefined ? normalizeSiteUrl(partial.siteUrl) : cur.siteUrl,
      siteName: partial.siteName !== undefined ? String(partial.siteName || '').trim() || '我的博客' : cur.siteName,
      username: partial.username !== undefined ? String(partial.username || '').trim() : cur.username,
      appPassword: partial.appPassword !== undefined ? String(partial.appPassword || '').trim() : cur.appPassword,
    };
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.configFile, JSON.stringify(next, null, 2), { mode: 0o600 });
    try {
      fs.chmodSync(this.configFile, 0o600);
    } catch {
      // ignore
    }
    return this.getPublicConfig();
  }

  authHeaders(cfg, extra = {}) {
    if (!cfg.siteUrl || !cfg.username || !cfg.appPassword) {
      const err = new Error('请先在设置中配置 WordPress 博客地址、用户名和应用密码');
      err.status = 400;
      throw err;
    }
    const token = Buffer.from(`${cfg.username}:${cfg.appPassword}`, 'utf8').toString('base64');
    return {
      Authorization: `Basic ${token}`,
      ...extra,
    };
  }

  async testConnection(override) {
    const cur = this.getConfig();
    const cfg = {
      siteUrl: normalizeSiteUrl(override?.siteUrl ?? cur.siteUrl),
      username: String(override?.username ?? cur.username).trim(),
      appPassword: String(override?.appPassword ?? cur.appPassword).trim(),
    };
    const headers = this.authHeaders(cfg);
    const t0 = Date.now();
    const [infoRes, meRes] = await Promise.all([
      wpRequest({ url: `${cfg.siteUrl}/wp-json/`, headers }),
      wpRequest({ url: `${cfg.siteUrl}/wp-json/wp/v2/users/me`, headers }),
    ]);
    const latencyMs = Math.max(1, Date.now() - t0);
    if (meRes.status === 401 || meRes.status === 403) {
      throw new Error('用户名或应用程序密码不正确');
    }
    if (meRes.status !== 200) {
      throw new Error(`连接博客失败 (HTTP ${meRes.status})`);
    }
    const info = infoRes.status === 200 ? JSON.parse(infoRes.body.toString('utf8')) : {};
    const me = JSON.parse(meRes.body.toString('utf8'));
    const siteName = info.name || cur.siteName || '我的博客';
    if (!override?.dryRun) {
      this.saveConfig({ ...cfg, siteName });
    }
    return {
      ok: true,
      siteName,
      user: me.name || me.slug || cfg.username,
      latencyMs,
    };
  }

  async listCategories() {
    const cfg = this.getConfig();
    const res = await wpRequest({
      url: `${cfg.siteUrl}/wp-json/wp/v2/categories?per_page=100`,
      headers: this.authHeaders(cfg),
    });
    if (res.status !== 200) throw new Error(`获取分类失败 (HTTP ${res.status})`);
    const arr = JSON.parse(res.body.toString('utf8'));
    return arr.map((c) => ({ id: c.id, name: decodeEntities(c.name), count: c.count || 0 }));
  }

  async listPosts({ type = 'post', status = 'any', search = '', perPage = 100 } = {}) {
    const cfg = this.getConfig();
    const headers = this.authHeaders(cfg);
    const ep = endpointForType(type);
    const size = Math.min(100, Math.max(1, Number(perPage) || 100));
    const all = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages && page <= 20) {
      const sp = new URLSearchParams();
      sp.set('context', 'edit');
      sp.set('per_page', String(size));
      sp.set('page', String(page));
      sp.set('status', status || 'any');
      if (search) sp.set('search', search);
      const res = await wpRequest({
        url: `${cfg.siteUrl}/wp-json/wp/v2/${ep}?${sp.toString()}`,
        headers,
      });
      if (res.status !== 200) throw new Error(`拉取列表失败 (HTTP ${res.status})`);
      const arr = JSON.parse(res.body.toString('utf8'));
      if (Array.isArray(arr)) all.push(...arr.map((p) => formatPost(p, type === 'shuoshuo' ? 'shuoshuo' : 'post')));
      const tp = Number(res.headers['x-wp-totalpages'] || 1);
      if (Number.isFinite(tp) && tp > totalPages) totalPages = tp;
      if (!Array.isArray(arr) || arr.length < size) break;
      page += 1;
    }
    return all;
  }

  async getPost(postId, type = 'post') {
    const cfg = this.getConfig();
    const ep = endpointForType(type);
    const res = await wpRequest({
      url: `${cfg.siteUrl}/wp-json/wp/v2/${ep}/${encodeURIComponent(postId)}?context=edit`,
      headers: this.authHeaders(cfg),
    });
    if (res.status === 404) throw new Error('内容不存在');
    if (res.status !== 200) throw new Error(`获取内容失败 (HTTP ${res.status})`);
    return formatPost(JSON.parse(res.body.toString('utf8')), type === 'shuoshuo' ? 'shuoshuo' : 'post');
  }

  async savePost({ id, type = 'post', title, content, status, categories, excerpt }) {
    const cfg = this.getConfig();
    const ep = endpointForType(type);
    const payload = {};
    if (title !== undefined) payload.title = String(title);
    if (content !== undefined) payload.content = String(content);
    if (status !== undefined) payload.status = status === 'publish' ? 'publish' : 'draft';
    if (Array.isArray(categories)) payload.categories = categories.map(Number).filter((n) => Number.isFinite(n));
    if (excerpt !== undefined) payload.excerpt = String(excerpt);

    const isUpdate = Boolean(id);
    const url = isUpdate
      ? `${cfg.siteUrl}/wp-json/wp/v2/${ep}/${encodeURIComponent(id)}`
      : `${cfg.siteUrl}/wp-json/wp/v2/${ep}`;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const res = await wpRequest({
      url,
      method: 'POST',
      headers: this.authHeaders(cfg, { 'Content-Type': 'application/json; charset=utf-8' }),
      body,
      timeoutMs: 30000,
    });
    if (res.status !== 200 && res.status !== 201) {
      let msg = `保存失败 (HTTP ${res.status})`;
      try {
        const j = JSON.parse(res.body.toString('utf8'));
        if (j.message) msg = j.message;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return formatPost(JSON.parse(res.body.toString('utf8')), type === 'shuoshuo' ? 'shuoshuo' : 'post');
  }

  async deletePost(postId, type = 'post') {
    const cfg = this.getConfig();
    const ep = endpointForType(type);
    const res = await wpRequest({
      url: `${cfg.siteUrl}/wp-json/wp/v2/${ep}/${encodeURIComponent(postId)}`,
      method: 'DELETE',
      headers: this.authHeaders(cfg),
    });
    if (res.status !== 200) throw new Error(`移入回收站失败 (HTTP ${res.status})`);
    return { ok: true };
  }

  async uploadMedia({ buffer, fileName = 'image.png', mime = 'image/png' }) {
    const cfg = this.getConfig();
    const safeName = String(fileName || 'image.png').replace(/[^\w.-]/g, '_');
    const res = await wpRequest({
      url: `${cfg.siteUrl}/wp-json/wp/v2/media`,
      method: 'POST',
      headers: this.authHeaders(cfg, {
        'Content-Type': mime || 'image/png',
        'Content-Disposition': `attachment; filename="${safeName}"`,
      }),
      body: buffer,
      timeoutMs: 60000,
    });
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`上传图片到博客失败 (HTTP ${res.status})`);
    }
    const json = JSON.parse(res.body.toString('utf8'));
    return {
      id: json.id,
      url: json.source_url,
    };
  }
}

module.exports = { BlogManager };
