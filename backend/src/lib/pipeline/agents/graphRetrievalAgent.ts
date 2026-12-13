import { isNetlifyFunction } from "../../ai/boundedCall";
import { getGraphContext } from "../../graph/graphRetrieval";
import type { GraphRetrievalInput, GraphRetrievalOutput } from "../types";

/** Agent 4 - knowledge-graph (Neo4j) retrieval of symptoms/strategies for detected topics. Never throws. */
export async function graphRetrievalAgent(input: GraphRetrievalInput): Promise<GraphRetrievalOutput> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lookup = getGraphContext(input.message);
    const r = isNetlifyFunction() ? await Promise.race([
      lookup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("graph_timeout")), 2000);
      }),
    ]) : await lookup;
    return { matchedTopics: r.matchedTopics, graphContextText: r.contextText };
  } catch {
    return { matchedTopics: [], graphContextText: "" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
