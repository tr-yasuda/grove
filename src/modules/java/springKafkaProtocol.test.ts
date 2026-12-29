import { afterEach, expect, test, vi } from "vitest";
import { runJavaAnalysis } from "./java.ts";
import { parseSpringKafkaSources } from "./springKafkaParser.ts";

vi.mock(import("./java.ts"), { spy: true });
afterEach(() => vi.mocked(runJavaAnalysis).mockReset());

test("解析の応答が壊れていたら移動先として使わない", async () => {
  const source = [{ fileName: "Producer.java", content: "class Producer {}" }];
  const signal = new AbortController().signal;
  vi.mocked(runJavaAnalysis).mockResolvedValueOnce("warning\n");
  await expect(parseSpringKafkaSources(source, signal)).rejects.toThrow(
    "Kafka トピックの解析結果を読み取れませんでした。",
  );
  vi.mocked(runJavaAnalysis).mockResolvedValueOnce(
    "occurrences\n1\tsend\t1\t1\torders\n",
  );
  await expect(parseSpringKafkaSources(source, signal)).rejects.toThrow(
    /Too big: expected number to be <=0/,
  );
});
