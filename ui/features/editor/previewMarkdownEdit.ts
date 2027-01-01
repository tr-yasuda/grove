// 他の書式操作と同じ時間で解析を止め、大きな原稿でも編集に戻れるようにする。
const previewTimeoutMs = 3000;

export function previewMarkdownEdit<Request, Reply>(
  WorkerClass: new () => Worker,
  request: Request,
  receive: (reply: Reply) => void,
  failure: Reply,
) {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
  }
  function fail() {
    stop();
    receive(failure);
  }
  try {
    worker = new WorkerClass();
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      stop();
      receive(data);
    };
    worker.onerror = worker.onmessageerror = fail;
    timer = setTimeout(fail, previewTimeoutMs);
    worker.postMessage(request);
  } catch {
    fail();
  }
  return stop;
}
