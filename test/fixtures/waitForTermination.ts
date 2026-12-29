// 出力超過で親が SIGKILL を送る前に子が自然終了を始めると、V8 の計測ファイルが途中で切れる。
// 親の消失を検出できない場合も、最長の Kotlin の停止期限（30秒）を過ぎたら子を残さない。
export const waitForTermination = `
setInterval(() => {
  if (process.ppid !== ${process.pid}) process.exit(1);
}, 1000);
setTimeout(() => process.exit(1), 31_000);
`;
