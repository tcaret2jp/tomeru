import { describe, expect, it } from 'vitest';
import type { NotionClient } from './client.js';
import { SOURCE_FORMULA, SchemaConflictError, ensureSchema } from './schema.js';

type Prop = { id: string; name: string; type: string; [k: string]: unknown };
type Ds = { id: string; properties: Record<string, Prop> };

/** An in-memory stand-in for the two data sources. */
function fake() {
  const ds: Record<string, Ds> = {
    B: { id: 'B', properties: { 名前: { id: 'title', name: '名前', type: 'title' } } },
    H: { id: 'H', properties: { 名前: { id: 'title', name: '名前', type: 'title' } } },
  };
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  let n = 0;
  const client = {
    async request(method: string, path: string, body?: { properties: Record<string, Record<string, unknown>> }) {
      calls.push({ method, path, body });
      const id = path.split('/').pop()!;
      const d = ds[id]!;
      if (method === 'PATCH') {
        for (const [name, def] of Object.entries(body!.properties)) {
          if (typeof def.name === 'string' && d.properties[name]) {
            const p = d.properties[name]!;
            delete d.properties[name];
            d.properties[def.name] = { ...p, name: def.name };
            // Notion keeps the other side's pointer to this property up to date.
            for (const o of Object.values(ds)) {
              for (const q of Object.values(o.properties)) {
                const dp = (q.relation as { dual_property?: { synced_property_name?: string } } | undefined)?.dual_property;
                if (o !== d && dp?.synced_property_name === name) dp.synced_property_name = def.name;
              }
            }
          } else {
            const type = Object.keys(def)[0]!;
            d.properties[name] = { id: `p${++n}`, name, type, ...def };
            const rel = def.relation as { data_source_id: string; dual_property?: object } | undefined;
            if (rel?.dual_property) {
              const other = ds[rel.data_source_id]!;
              let dual = `Related to ${d.id} (${name})`;
              while (other.properties[dual]) dual += ' 1'; // Notion keeps names unique
              other.properties[dual] = {
                id: `p${++n}`,
                name: dual,
                type: 'relation',
                relation: { data_source_id: d.id },
              };
              (d.properties[name] as Prop).relation = {
                data_source_id: other.id,
                dual_property: { synced_property_name: dual },
              };
            }
          }
        }
      }
      return JSON.parse(JSON.stringify(d));
    },
  } as unknown as NotionClient;
  return { client, ds, calls };
}

const ids = { booksDataSourceId: 'B', highlightsDataSourceId: 'H' };

describe('ensureSchema', () => {
  it('builds both databases from the requirements', async () => {
    const { client, ds } = fake();
    await ensureSchema(client, ids);
    expect(Object.keys(ds.B!.properties).sort()).toEqual(
      ['ASIN', 'Author', 'Cover', 'Highlight Count', 'Highlights', 'ISBN', 'Source', 'Tags', 'Title', 'Updated At'].sort(),
    );
    expect(Object.keys(ds.H!.properties).sort()).toEqual(
      ['Added At', 'Archived?', 'Book', 'Color', 'Highlight ID', 'Location', 'Note', 'Page', 'Tags', 'Text'].sort(),
    );
    expect(ds.B!.properties.Source).toMatchObject({ type: 'formula' });
    expect((ds.B!.properties.Source as { formula: { expression: string } }).formula.expression).toBe(SOURCE_FORMULA);
    expect(ds.B!.properties['Highlight Count']).toMatchObject({
      rollup: { relation_property_name: 'Highlights', function: 'count' },
    });
  });

  it('does nothing the second time', async () => {
    const { client, calls } = fake();
    await ensureSchema(client, ids);
    const before = calls.filter((c) => c.method === 'PATCH').length;
    const again = await ensureSchema(client, ids);
    expect(again.changed).toEqual([]);
    expect(calls.filter((c) => c.method === 'PATCH').length).toBe(before);
  });

  it('keeps properties the user added', async () => {
    const { client, ds } = fake();
    ds.B!.properties['My rating'] = { id: 'x', name: 'My rating', type: 'number' };
    await ensureSchema(client, ids);
    expect(ds.B!.properties['My rating']).toBeDefined();
  });

  it('never replays schema writes automatically', async () => {
    const { client } = fake();
    const seen: unknown[] = [];
    const wrapped = {
      request: (m: string, p: string, b?: unknown, o?: unknown) => {
        if (m === 'PATCH') seen.push(o);
        return (client as unknown as { request: (...a: unknown[]) => Promise<unknown> }).request(m, p, b, o);
      },
    } as unknown as NotionClient;
    await ensureSchema(wrapped, ids);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((o) => o === undefined)).toBe(true);
  });

  it('refuses before any write when a property has the wrong type', async () => {
    const { client, ds, calls } = fake();
    ds.H!.properties['Highlight ID'] = { id: 'x', name: 'Highlight ID', type: 'number' };
    await expect(ensureSchema(client, ids)).rejects.toThrow(/Highlight ID.*number/);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('refuses when a title rename would collide with a user property', async () => {
    const { client, ds, calls } = fake();
    ds.B!.properties.Title = { id: 'x', name: 'Title', type: 'rich_text' };
    await expect(ensureSchema(client, ids)).rejects.toBeInstanceOf(SchemaConflictError);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('refuses the same data source for both roles', async () => {
    const { client } = fake();
    await expect(ensureSchema(client, { booksDataSourceId: 'B', highlightsDataSourceId: 'B' })).rejects.toThrow(/different/);
  });

  it('repairs a run that stopped after creating the relation', async () => {
    const { client, ds } = fake();
    await ensureSchema(client, ids);
    // Simulate the stop: the other side is back to its auto name and the rollup is gone.
    const h = ds.B!.properties.Highlights!;
    delete ds.B!.properties.Highlights;
    delete ds.B!.properties['Highlight Count'];
    ds.B!.properties['Related to H (Book)'] = { ...h, name: 'Related to H (Book)' };
    (ds.H!.properties.Book as Prop).relation = {
      data_source_id: 'B',
      dual_property: { synced_property_name: 'Related to H (Book)' },
    };
    const r = await ensureSchema(client, ids);
    expect(ds.B!.properties.Highlights).toBeDefined();
    expect(ds.B!.properties['Highlight Count']).toBeDefined();
    expect(r.changed).toContain('books: + Highlight Count (rollup)');
  });

  it('does not touch a user relation that looks like the automatic name', async () => {
    const { client, ds } = fake();
    ds.B!.properties['Related to H (Book)'] = {
      id: 'u',
      name: 'Related to H (Book)',
      type: 'relation',
      relation: { data_source_id: 'H' },
    };
    await ensureSchema(client, ids);
    expect(ds.B!.properties['Related to H (Book)']).toBeDefined();
    expect(ds.B!.properties.Highlights).toBeDefined();
  });

  it('only sends idempotent-safe updates', async () => {
    const { client, calls } = fake();
    await ensureSchema(client, ids);
    expect(calls.every((c) => c.method === 'GET' || c.method === 'PATCH')).toBe(true);
  });
});
