import { chromium, type LaunchOptions } from "playwright";

export function browserSelection(
  path?: string,
  channel?: string,
): Pick<LaunchOptions, "channel" | "executablePath"> {
  if (path) return { executablePath: path };
  if (channel === "chrome") return { channel };
  if (channel) throw new Error("CHROMIUM_CHANNEL は chrome のみ指定できます。");
  return {};
}

export function launchChromium() {
  return chromium.launch({
    ...browserSelection(process.env.CHROMIUM, process.env.CHROMIUM_CHANNEL),
    args: ["--allow-file-access-from-files", "--disable-gpu"],
  });
}
