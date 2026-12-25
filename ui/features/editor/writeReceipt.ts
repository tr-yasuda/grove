// 保存の応答が途切れた場合、読み戻せた内容だけで判断する。
export function classifyFailedWrite(
  base: string,
  submitted: string,
  observed: string | undefined,
) {
  if (observed === submitted) return "matched";
  if (observed === base) return "unchanged";
  return "uncertain";
}
