import { createSearchIndex, type SearchRequest } from "./searchIndex.ts";

const search = createSearchIndex();
self.onmessage = ({ data }: MessageEvent<SearchRequest>) => {
  self.postMessage(search(data));
};
