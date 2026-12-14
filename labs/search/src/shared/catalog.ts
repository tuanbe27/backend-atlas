import type { estypes } from '@elastic/elasticsearch';
import { Doc, emit, es, names } from './core';

export async function createIndex(id: string, replay = false) {
  const n = names(id);
  await es.indices.create({
    index: replay ? n.v2 : n.v1,
    aliases: replay ? {} : { [n.read]: {}, [n.write]: { is_write_index: true } },
    settings: {
      number_of_shards: 1, number_of_replicas: 0,
      analysis: {
        filter: { accent: { type: 'asciifolding', preserve_original: true } },
        analyzer: {
          vi: { type: 'custom', tokenizer: 'standard', filter: ['lowercase'] },
          folded: { type: 'custom', tokenizer: 'standard', filter: ['lowercase', 'accent'] },
        },
      },
    },
    mappings: {
      dynamic: 'strict',
      properties: {
        productId: { type: 'keyword' }, shop: { type: 'keyword' }, sku: { type: 'keyword' },
        title: { type: 'text', analyzer: 'vi', fields: {
          raw: { type: 'keyword' }, folded: { type: 'text', analyzer: 'folded' },
        } },
        description: replay ? { type: 'text', fields: { folded: { type: 'text', analyzer: 'folded' } } }
          : { type: 'text' },
        priceCents: { type: 'long' }, tags: { type: 'keyword' }, status: { type: 'keyword' }, version: { type: 'long' },
      },
    },
  });
}

export async function aliases(id: string) {
  const n = names(id);
  const response = await es.indices.getAlias({ name: [n.read, n.write] });
  const find = (a: string) => Object.keys(response).find(i => response[i].aliases[a]);
  return { read: find(n.read), write: find(n.write) };
}

export async function search(id: string, q: string, shop?: string, tag?: string) {
  const filter: estypes.QueryDslQueryContainer[] = [{ term: { status: 'active' } }];
  if (shop) filter.push({ term: { shop } });
  if (tag) filter.push({ term: { tags: tag } });
  const response = await es.search<Doc>({
    index: names(id).read, version: true, size: 50,
    query: { bool: { filter, minimum_should_match: 1, should: [
      { multi_match: { query: q, fields: ['title^5', 'title.folded'], operator: 'and' } },
      { term: { sku: { value: q, boost: 10, _name: 'sku' } } },
    ] } },
    highlight: { fields: { title: {}, 'title.folded': {} } },
  });
  const hits = response.hits.hits.map(hit => ({
    ...hit._source, _score: hit._score, _version: hit._version,
    matchedFields: [...Object.keys(hit.highlight ?? {}), ...(Array.isArray(hit.matched_queries) ? hit.matched_queries : Object.keys(hit.matched_queries ?? {}))],
  }));
  await emit(id, 'search_executed', {
    q, results: hits.slice(0, 5).map(({ productId, _score, matchedFields }) => ({ productId, _score, matchedFields })),
  });
  return hits;
}

export async function swap(id: string) {
  const n = names(id);
  const actions = [
    { remove: { index: n.v1, alias: n.read, must_exist: true } },
    { remove: { index: n.v1, alias: n.write, must_exist: true } },
    { add: { index: n.v2, alias: n.read } },
    { add: { index: n.v2, alias: n.write, is_write_index: true } },
  ];
  const result = await es.indices.updateAliases({ actions });
  if (result.errors || !result.acknowledged) throw new Error('Index alias update failed');
  await emit(id, 'alias_swapped', { from: n.v1, to: n.v2 });
}
