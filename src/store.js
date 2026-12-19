// Ferret's data, kept in the data folder:
//   config.json      search key and alert settings (readable by its owner only)
//   ferret.json      brand, products, findings and scans
//   photos/          product photos
//   evidence/        a copy of each page as Ferret read it, by finding
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SERVICES } from './search.js';
import { LIKELY } from './scan.js';

export class InputError extends Error {}
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const id = () => crypto.randomBytes(6).toString('hex');
const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
export const cleanDomain = (d) => String(d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

export const STATUSES = ['new', 'reviewing', 'copy', 'not-a-copy', 'notice-sent', 'gone'];

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    for (const d of ['photos', 'evidence']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'ferret.json');
    this.config = { search: { service: 'brave', key: '' }, alertUrl: '', schedule: 'weekly', monthlySearches: 200, ...readJson(this.configFile, {}) };
    const d = readJson(this.dataFile, {});
    this.brand = { name: '', domains: [], phrases: [], excludes: [], trademark: '', contact: { name: '', email: '', address: '', phone: '' }, ...d.brand };
    this.products = d.products ?? [];
    this.findings = d.findings ?? [];
    this.scans = d.scans ?? [];
    this.usage = d.usage ?? { month: '', searches: 0 };
  }
  iso() { return new Date(this.now()).toISOString(); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { brand: this.brand, products: this.products, findings: this.findings, scans: this.scans, usage: this.usage }); }
  searchesLeft() {
    const month = this.iso().slice(0, 7);
    if (this.usage.month !== month) this.usage = { month, searches: 0 };
    return Math.max(0, this.config.monthlySearches - this.usage.searches);
  }

  setSettings(input = {}) {
    if (input.search) {
      if (input.search.service !== undefined) { if (!SERVICES[input.search.service]) throw new InputError('Choose Brave Search or SerpApi.'); this.config.search.service = input.search.service; }
      if (input.search.key === null) this.config.search.key = '';
      else if (typeof input.search.key === 'string' && input.search.key.trim()) { if (/\s/.test(input.search.key.trim()) || input.search.key.length > 300) throw new InputError('That doesn\'t look like an API key.'); this.config.search.key = input.search.key.trim(); }
    }
    if (input.alertUrl !== undefined) { const u = text(input.alertUrl, 500); if (u && !/^https:\/\/\S+$/.test(u)) throw new InputError('The alert address should start with https://'); this.config.alertUrl = u; }
    if (input.schedule !== undefined) { if (!['off', 'weekly', 'daily'].includes(input.schedule)) throw new InputError('Choose off, weekly or daily.'); this.config.schedule = input.schedule; }
    if (input.monthlySearches !== undefined) { const n = Number(input.monthlySearches); if (!(Number.isInteger(n) && n >= 0 && n <= 100000)) throw new InputError('The monthly search limit should be a whole number.'); this.config.monthlySearches = n; }
    this.saveConfig();
  }
  setBrand(input = {}) {
    const b = this.brand;
    if (input.name !== undefined) b.name = text(input.name, 80);
    const list = (v, max, each) => (Array.isArray(v) ? v : String(v ?? '').split('\n')).map(each).filter(Boolean).slice(0, max);
    if (input.domains !== undefined) {
      const ds = list(input.domains, 10, cleanDomain);
      for (const d of ds) if (!DOMAIN.test(d)) throw new InputError(`"${d}" isn't a domain name, like yourbrand.com.`);
      b.domains = [...new Set(ds)];
    }
    if (input.excludes !== undefined) b.excludes = [...new Set(list(input.excludes, 50, cleanDomain))].filter((d) => DOMAIN.test(d));
    if (input.phrases !== undefined) b.phrases = list(input.phrases, 10, (x) => text(x, 200)).filter((x) => x.length >= 12);
    if (input.trademark !== undefined) b.trademark = text(input.trademark, 60);
    if (input.contact) for (const k of ['name', 'email', 'address', 'phone']) if (input.contact[k] !== undefined) b.contact[k] = text(input.contact[k], 200);
    this.save();
    return b;
  }

  // ----- products -----
  product(pid) { return this.products.find((p) => p.id === pid) ?? null; }
  checkProduct(input) {
    const p = { name: text(input.name, 100), phrase: text(input.phrase, 200), url: text(input.url, 400) };
    if (!p.name) throw new InputError('Give the product its name, as it appears on your store.');
    if (p.phrase && p.phrase.length < 12) throw new InputError('Use a longer sentence from your description, at least a few words.');
    if (p.url && !/^https?:\/\/\S+$/.test(p.url)) throw new InputError('The product page should start with https://');
    return p;
  }
  addProduct(input) { if (this.products.length >= 200) throw new InputError('Ferret holds up to 200 products.'); const p = { id: id(), ...this.checkProduct(input), photo: null, createdAt: this.iso() }; this.products.push(p); this.save(); return p; }
  updateProduct(pid, input) { const p = this.product(pid); if (!p) return null; Object.assign(p, this.checkProduct({ ...p, ...input })); this.save(); return p; }
  removeProduct(pid) { const n = this.products.length; fs.rmSync(path.join(this.dir, 'photos', pid), { force: true }); this.products = this.products.filter((p) => p.id !== pid); this.save(); return this.products.length < n; }
  setPhoto(pid, data, type, hashes) {
    const p = this.product(pid);
    if (!p) return null;
    if (!data) { fs.rmSync(path.join(this.dir, 'photos', pid), { force: true }); p.photo = null; } else { fs.writeFileSync(path.join(this.dir, 'photos', pid), data); p.photo = { type, ...hashes, at: this.iso() }; }
    this.save();
    return p;
  }
  photoPath(pid) { return path.join(this.dir, 'photos', pid); }

  // ----- findings -----
  finding(fid) { return this.findings.find((f) => f.id === fid) ?? null; }
  /** Adds or refreshes a finding from a scan. Returns [finding, isNew]. */
  record(f) {
    let cur = this.findings.find((x) => x.url === f.url) ?? this.findings.find((x) => x.domain === f.domain && !f.marketplace && !x.marketplace);
    const isNew = !cur;
    const sha256 = f.html ? crypto.createHash('sha256').update(f.html).digest('hex') : '';
    if (!cur) { cur = { id: id(), url: f.url, domain: f.domain, firstSeen: this.iso(), status: 'new', notes: '', contacts: null }; this.findings.unshift(cur); }
    Object.assign(cur, { title: f.title, score: f.score, level: f.score >= LIKELY ? 'likely' : 'possible', reasons: f.reasons, photo: f.photo ?? cur.photo ?? null, platform: f.platform, marketplace: f.marketplace, price: f.price, lastSeen: this.iso(), excerpt: f.excerpt, evidence: sha256 ? { sha256, at: this.iso() } : cur.evidence });
    if (cur.status === 'gone') cur.status = 'copy';
    if (f.html) fs.writeFileSync(path.join(this.dir, 'evidence', `${cur.id}-${this.iso().slice(0, 10)}.html`), f.html);
    return [cur, isNew];
  }
  evidenceFiles(fid) { return fs.readdirSync(path.join(this.dir, 'evidence')).filter((n) => n.startsWith(`${fid}-`)).sort(); }
  setFinding(fid, input) {
    const f = this.finding(fid);
    if (!f) return null;
    if (input.status !== undefined) { if (!STATUSES.includes(input.status)) throw new InputError('Unknown status.'); f.status = input.status; if (input.status === 'notice-sent') f.noticeSentAt = this.iso(); }
    if (input.notes !== undefined) f.notes = String(input.notes).slice(0, 4000);
    this.save();
    return f;
  }
}
