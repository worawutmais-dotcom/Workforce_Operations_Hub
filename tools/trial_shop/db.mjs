// Local stand-in for the Supabase client: the same calls, run on PGlite.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

const q = (n) => '"' + String(n).trim().replace(/"/g, '""') + '"';
const lit = (v) => v === null || v === undefined ? 'null'
  : typeof v === 'object' ? "'" + JSON.stringify(v).replace(/'/g, "''") + "'"
  : "'" + String(v).replace(/'/g, "''") + "'";
const cols = (s) => !s || s.trim() === '*' ? 't.*' : s.split(',').map((c) => 't.' + q(c)).join(',');

export async function openDb(root) {
  const pg = new PGlite();
  await pg.exec("set timezone='UTC'; create role anon; create role authenticated; create role service_role;");
  const dir = path.join(root, 'supabase'), skipped = [];
  const files = ['schema.sql', 'patch_security.sql', 'patch_security_hardening.sql', 'patch_minimal_data_mode.sql', 'patch_ot_calendar.sql',
    'patch_attendance_corrections.sql', 'patch_employee_identity.sql', 'patch_leave_reviewer_note.sql', 'patch_work_site_compat.sql',
    'patch_financial_production_controls.sql', 'patch_payroll_draft_review.sql', 'patch_ppp_payroll_settlement.sql', 'patch_factory_reset.sql',
    ...fs.readdirSync(path.join(dir, 'migrations')).sort().map((f) => 'migrations/' + f)];
  for (const f of files) {
    try { await pg.exec(fs.readFileSync(path.join(dir, f), 'utf8')); }
    catch (e) { try { await pg.exec('rollback'); } catch {} skipped.push(f + ': ' + e.message); }
  }
  const run = async (sql) => {
    try { return { rows: (await pg.query(sql)).rows, error: null }; }
    catch (e) { return { rows: null, error: { message: e.message, code: e.code, details: e.detail || '' } }; }
  };
  class Query {
    constructor(table) { this.t = table; this.w = []; this.o = []; this.op = 'select'; this.c = '*'; }
    select(c = '*', opt = {}) { this.c = c; this.ret = true; this.count = opt.count; this.head = opt.head; return this; }
    insert(v) { this.op = 'insert'; this.v = v; return this; }
    upsert(v, opt = {}) { this.op = 'upsert'; this.v = v; this.opt = opt; return this; }
    update(v) { this.op = 'update'; this.v = v; return this; }
    delete() { this.op = 'delete'; return this; }
    cmp(c, op, v) { this.w.push(`t.${q(c)} ${op} ${lit(v)}`); return this; }
    eq(c, v) { return this.cmp(c, '=', v); } neq(c, v) { return this.cmp(c, '<>', v); }
    gt(c, v) { return this.cmp(c, '>', v); } gte(c, v) { return this.cmp(c, '>=', v); }
    lt(c, v) { return this.cmp(c, '<', v); } lte(c, v) { return this.cmp(c, '<=', v); }
    like(c, v) { this.w.push(`t.${q(c)}::text like ${lit(v)}`); return this; }
    ilike(c, v) { this.w.push(`t.${q(c)}::text ilike ${lit(v)}`); return this; }
    is(c, v) { this.w.push(`t.${q(c)} is ${v === null ? 'null' : String(v)}`); return this; }
    in(c, a) { this.w.push(a.length ? `t.${q(c)} in (${a.map(lit).join(',')})` : 'false'); return this; }
    contains(c, v) { this.w.push(`t.${q(c)} @> ${lit(v)}::jsonb`); return this; }
    order(c, { ascending = true, nullsFirst } = {}) { this.o.push(`t.${q(c)} ${ascending ? 'asc' : 'desc'}${nullsFirst === undefined ? '' : nullsFirst ? ' nulls first' : ' nulls last'}`); return this; }
    limit(n) { this.l = n; return this; }
    range(a, b) { this.off = a; this.l = b - a + 1; return this; }
    single() { this.one = 'single'; return this; }
    maybeSingle() { this.one = 'maybe'; return this; }
    then(ok, bad) { return this.exec().then(ok, bad); }
    async exec() {
      const T = 'public.' + q(this.t), where = this.w.length ? ' where ' + this.w.join(' and ') : '';
      const json = (from) => `select row_to_json(x) j from (${from}) x`;
      let res;
      if (this.op === 'select') {
        const out = { data: null, error: null };
        if (this.count) { const n = await run(`select count(*)::int n from ${T} t${where}`); if (n.error) return { data: null, error: n.error, count: null }; out.count = n.rows[0].n; }
        if (this.head) return out;
        res = await run(json(`select ${cols(this.c)} from ${T} t${where}${this.o.length ? ' order by ' + this.o.join(',') : ''}${this.l === undefined ? '' : ' limit ' + this.l}${this.off ? ' offset ' + this.off : ''}`));
        if (res.error) return { ...out, error: res.error };
        out.data = res.rows.map((r) => r.j); return this.shape(out);
      }
      if (this.op === 'delete') res = await run(`with t as (delete from ${T} t${where} returning t.*) ${json(`select ${cols(this.c)} from t`)}`);
      else {
        const rows = (Array.isArray(this.v) ? this.v : [this.v]).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)));
        const keys = [...new Set(rows.flatMap(Object.keys))];
        if (!keys.length) return { data: [], error: null };
        if (this.op === 'update') res = await run(`with t as (update ${T} t set ${keys.map((k) => `${q(k)}=r.${q(k)}`).join(',')} from json_populate_record(null::${T},${lit(rows[0])}) r${where} returning t.*) ${json(`select ${cols(this.c)} from t`)}`);
        else {
          let tail = '';
          if (this.op === 'upsert') {
            const on = (this.opt.onConflict || (await run(`select a.attname c from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid=${lit('public.' + this.t)}::regclass and i.indisprimary`)).rows.map((r) => r.c).join(',')).split(',').map((c) => c.trim());
            const set = keys.filter((k) => !on.includes(k));
            tail = ` on conflict (${on.map(q).join(',')}) ` + (set.length && !this.opt.ignoreDuplicates ? 'do update set ' + set.map((k) => `${q(k)}=excluded.${q(k)}`).join(',') : 'do nothing');
          }
          res = await run(`with t as (insert into ${T} (${keys.map(q).join(',')}) select ${keys.map((k) => 'r.' + q(k)).join(',')} from json_populate_recordset(null::${T},${lit(rows)}) r${tail} returning *) ${json(`select ${cols(this.c)} from t`)}`);
        }
      }
      if (res.error) return { data: null, error: res.error };
      return this.ret ? this.shape({ data: res.rows.map((r) => r.j), error: null }) : { data: null, error: null };
    }
    shape(out) {
      if (!this.one) return out;
      if (out.data.length > 1 || (this.one === 'single' && !out.data.length)) return { ...out, data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
      return { ...out, data: out.data[0] ?? null };
    }
  }
  // PostgREST picks jsonb or text[] from the function signature; do the same.
  const textArrays = new Set((await pg.query("select distinct a.n from pg_proc p, unnest(p.proargnames, p.proargtypes::oid[]) a(n,t) where p.pronamespace='public'::regnamespace and a.t='text[]'::regtype")).rows.map((r) => r.n));
  const files64 = new Map();
  const client = {
    from: (t) => new Query(t),
    async rpc(fn, args = {}) {
      const res = await run(`select to_json(public.${q(fn)}(${Object.entries(args).map(([k, v]) => `${q(k)} => ${Array.isArray(v) && textArrays.has(k) ? "array[" + v.map(lit).join(",") + "]::text[]" : lit(v)}`).join(',')})) j`);
      return res.error ? { data: null, error: res.error } : { data: res.rows.length > 1 ? res.rows.map((r) => r.j) : res.rows[0]?.j ?? null, error: null };
    },
    storage: {
      createBucket: async () => ({ data: {}, error: null }),
      from: () => ({
        upload: async (p, bytes, o = {}) => { files64.set(p, `data:${o.contentType || 'image/png'};base64,${Buffer.from(bytes).toString('base64')}`); return { data: { path: p }, error: null }; },
        remove: async () => ({ data: [], error: null }),
        getPublicUrl: (p) => ({ data: { publicUrl: files64.get(p) || '' } }),
      }),
    },
  };
  return { pg, client, skipped };
}
