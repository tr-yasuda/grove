import { wordArchive, HiddenTextError } from "./wordArchive.ts";
import mammoth from "mammoth";
import { wordMarkdown } from "./wordMarkdown.ts";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const arrayBuffer = await wordArchive(await data.arrayBuffer());
    const result = await mammoth.convertToHtml(
      { arrayBuffer },
      {
        includeEmbeddedStyleMap: false,
        externalFileAccess: false,
        convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
        styleMap: [
          "p[style-name='Quote'] => blockquote > p:fresh",
          "p[style-name='Source Code'] => pre:fresh",
          "r[style-name='Verbatim Char'] => code",
        ],
      },
    );
    if (result.messages.some((message) => message.type === "error"))
      throw Error();
    const { markdown, warnings } = wordMarkdown(result.value);
    if (!markdown.trim()) self.postMessage({ code: "empty" });
    else
      self.postMessage({
        markdown,
        warnings: warnings || result.messages.length > 0,
      });
  } catch (error) {
    self.postMessage({
      code:
        error instanceof HiddenTextError
          ? "hidden"
          : error instanceof RangeError
            ? "complex"
            : "invalid",
    });
  }
};
