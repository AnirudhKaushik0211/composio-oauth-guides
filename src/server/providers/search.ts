export interface SearchSubject {
  name?: string;
  host?: string;
}
export interface SearchResult {
  url: string;
  title: string;
}
export interface SearchResponse {
  /** The model's own text. Used only to rank URLs; never placed in the synthesis prompt. */
  notes: string;
  results: SearchResult[];
}
export interface SearchProvider {
  readonly id: "gemini-grounding" | "mock";
  search(subject: SearchSubject, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<SearchResponse>;
}
