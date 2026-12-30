import { JavaAnalysisRequests } from "./javaAnalysisRequests.ts";
import { inspectJavaCodePattern } from "./java.ts";
import type {
  JavaCodePatternQuery,
  JavaCodePatternResult,
} from "./javaCodePatternContract.ts";

export type JavaCodePatternReply =
  | JavaCodePatternResult
  | { kind: "busy" | "cancelled" };

export class JavaCodePatternChecks {
  private readonly requests = new JavaAnalysisRequests<JavaCodePatternResult>();
  private readonly inspect: typeof inspectJavaCodePattern;

  constructor(inspect = inspectJavaCodePattern) {
    this.inspect = inspect;
  }

  readonly api = {
    javaCodePattern: (
      id: string,
      fileName: string,
      query: JavaCodePatternQuery,
    ): Promise<JavaCodePatternReply> =>
      this.requests.run(id, (signal) => this.inspect(fileName, query, signal)),
    cancelJavaCodePattern: (id: string) => this.requests.cancel(id),
  };

  cancelAll() {
    this.requests.cancelAll();
  }

  shutdown() {
    return this.requests.shutdown();
  }
}
