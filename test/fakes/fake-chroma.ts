import type { ChromaClient, Collection, Metadata } from 'chromadb';

interface StoredRecord {
  embedding: number[];
  metadata: Metadata;
  document: string;
}

/** In-memory stand-in for the parts of a Chroma collection Orbit uses. */
export class FakeCollection {
  readonly records = new Map<string, StoredRecord>();

  constructor(readonly name: string) {}

  get(): Promise<{
    ids: string[];
    metadatas: Metadata[];
    documents: string[];
  }> {
    const entries = [...this.records];
    return Promise.resolve({
      ids: entries.map(([id]) => id),
      metadatas: entries.map(([, r]) => r.metadata),
      documents: entries.map(([, r]) => r.document),
    });
  }

  upsert(args: {
    ids: string[];
    embeddings: number[][];
    metadatas: Metadata[];
    documents: string[];
  }): Promise<void> {
    if (new Set(args.ids).size !== args.ids.length) {
      // Real Chroma rejects a batch that repeats an id.
      return Promise.reject(new Error('Expected IDs to be unique'));
    }
    args.ids.forEach((id, i) =>
      this.records.set(id, {
        embedding: args.embeddings[i],
        metadata: args.metadatas[i],
        document: args.documents[i],
      }),
    );
    return Promise.resolve();
  }

  delete({ ids }: { ids: string[] }): Promise<void> {
    ids.forEach((id) => this.records.delete(id));
    return Promise.resolve();
  }

  /** Nearest records first, by cosine distance as Orbit's collection uses. */
  query({
    queryEmbeddings,
    nResults = 10,
  }: {
    queryEmbeddings: number[][];
    nResults?: number;
  }): Promise<{
    ids: string[][];
    metadatas: Metadata[][];
    documents: string[][];
    distances: number[][];
  }> {
    const nearest = queryEmbeddings.map((query) =>
      this.all()
        .map((r) => ({ ...r, distance: cosineDistance(query, r.embedding) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, nResults),
    );
    return Promise.resolve({
      ids: nearest.map((rs) => rs.map((r) => r.id)),
      metadatas: nearest.map((rs) => rs.map((r) => r.metadata)),
      documents: nearest.map((rs) => rs.map((r) => r.document)),
      distances: nearest.map((rs) => rs.map((r) => r.distance)),
    });
  }

  /** Every stored record, for assertions. */
  all(): (StoredRecord & { id: string })[] {
    return [...this.records].map(([id, r]) => ({ id, ...r }));
  }
}

function cosineDistance(a: number[], b: number[]): number {
  const dot = a.reduce((sum, x, i) => sum + x * b[i], 0);
  return 1 - dot / (Math.hypot(...a) * Math.hypot(...b));
}

/** In-memory stand-in for ChromaClient: collections live in a Map. */
export class FakeChroma {
  readonly collections = new Map<string, FakeCollection>();

  getOrCreateCollection({ name }: { name: string }): Promise<Collection> {
    if (!this.collections.has(name)) {
      this.collections.set(name, new FakeCollection(name));
    }
    return Promise.resolve(this.collections.get(name) as unknown as Collection);
  }

  asClient(): ChromaClient {
    return this as unknown as ChromaClient;
  }
}
