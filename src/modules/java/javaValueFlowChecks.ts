import { JavaAnalysisRequests } from "./javaAnalysisRequests.ts";
import { inspectJavaValueFlow } from "./java.ts";
import type {
  JavaValueFlowQuery,
  JavaValueFlowResult,
} from "./javaValueFlowContract.ts";

export class JavaValueFlowChecks {
  private readonly requests = new JavaAnalysisRequests<JavaValueFlowResult>();

  readonly api = {
    javaValueFlow: (id: string, fileName: string, query: JavaValueFlowQuery) =>
      this.requests.run(id, (signal) =>
        inspectJavaValueFlow(fileName, query, signal),
      ),
    cancelJavaValueFlow: (id: string) => this.requests.cancel(id),
  };

  cancelAll() {
    this.requests.cancelAll();
  }

  shutdown() {
    return this.requests.shutdown();
  }
}
