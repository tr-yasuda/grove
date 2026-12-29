import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  localeCandidates,
  parseBundleLocale,
} from "../src/modules/resourceBundles/locales.ts";
import { parseProperties } from "../src/modules/resourceBundles/properties.ts";
import { resourceBundleReport } from "../src/modules/resourceBundles/report.ts";

const javaVersion = spawnSync("java", ["-version"], { encoding: "utf8" });
const jdk21 =
  javaVersion.status === 0 && /version "21\./.test(javaVersion.stderr);

test(
  "JDK 21 とプロパティの読み込みと候補順を照合する",
  { skip: jdk21 ? false : "JDK 21 が必要です" },
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "grove-bundle-jdk-"));
    try {
      const program = join(scratch, "BundleProbe.java");
      const utf8 = join(scratch, "utf8.properties");
      const latin1 = join(scratch, "latin1.properties");
      const malformed = join(scratch, "malformed.properties");
      const trailingCrLf = join(scratch, "trailing-crlf.properties");
      const locales = [
        "fr_CA",
        "zh_TW",
        "zh_Hant",
        "zh_Hans",
        "zh_Hant_TW",
        "nb_NO_POSIX",
        "no_NO_NY",
        "nn_NO",
        "iw_IL",
        "en_Latn_US_WINDOWS_VISTA",
        "en__WINDOWS_VISTA",
        "_US",
        "_Latn_CN",
      ];
      const text =
        "\ufeffbom=日本語\n" +
        "# コメント\\\r\n" +
        "a\\:b : a\\\r\n \t end\\t\\f\\n\\r\r" +
        "same=first\ns\\u0061me=last\\z\nempty=\n" +
        "\\\n# ignored\nkey=\\\n # included\ntrailing=\\";
      const legacy =
        "coffee=caf\u00e9\u0085\n\\u65e5\\ud83c\\udf75=Fran\u00e7ais\n";
      writeFileSync(utf8, text);
      writeFileSync(latin1, Buffer.from(legacy, "latin1"));
      writeFileSync(malformed, "malformed=\\u1XXy\n");
      writeFileSync(trailingCrLf, "\\\r\n");
      writeFileSync(
        program,
        `
import java.io.*;
import java.nio.file.*;
import java.util.*;

class BundleProbe {
  static String chars(String value) {
    return HexFormat.of().formatHex(value.getBytes(java.nio.charset.StandardCharsets.UTF_16LE));
  }
  public static void main(String[] args) throws Exception {
    var control = ResourceBundle.Control.getNoFallbackControl(ResourceBundle.Control.FORMAT_PROPERTIES);
    for (int i = 4; i < args.length; i++) {
      String suffix = args[i];
      Locale locale = switch (suffix) {
        case "_US", "_Latn_CN" -> Locale.forLanguageTag("und" + suffix.replace('_', '-'));
        case "no_NO_NY" -> new Locale("no", "NO", "NY");
        case "en__WINDOWS_VISTA" -> new Locale("en", "", "WINDOWS_VISTA");
        default -> Locale.forLanguageTag(suffix.replace('_', '-'));
      };
      System.out.println(String.join(",", control.getCandidateLocales("x", locale).stream().map(s -> control.toBundleName("x", s)).toList()));
    }
    for (int i = 0; i < 4; i++) {
      try (var stream = Files.newInputStream(Path.of(args[i]))) {
        var bundle = new PropertyResourceBundle(stream);
        var entries = new TreeSet<String>();
        for (String key : bundle.keySet()) entries.add(chars(key) + "=" + chars(bundle.getString(key)));
        System.out.println(String.join(",", entries));
      } catch (IllegalArgumentException e) {
        System.out.println("invalid");
      }
    }
  }
}
`,
      );
      const reference = spawnSync(
        "java",
        [program, utf8, latin1, malformed, trailingCrLf, ...locales],
        {
          env: { ...process.env, JDK_JAVA_OPTIONS: "", JAVA_TOOL_OPTIONS: "" },
          encoding: "utf8",
          timeout: 20_000,
        },
      );
      assert.equal(reference.status, 0, reference.stderr);
      const hex = (value: string) =>
        Buffer.from(value, "utf16le").toString("hex");
      const properties = (source: string) =>
        [...parseProperties(source)]
          .map(
            ([key, definitions]) =>
              `${hex(key)}=${hex(definitions.at(-1)?.value ?? "")}`,
          )
          .sort()
          .join(",");
      const candidates = locales.map((locale) => {
        const parsed = parseBundleLocale(locale);
        assert(parsed);
        return localeCandidates(parsed)
          .map(([candidate]) => (candidate ? `x_${candidate}` : "x"))
          .join(",");
      });
      assert.throws(() => parseProperties("malformed=\\u1XXy\n"));
      assert.deepEqual(reference.stdout.replace(/\r?\n$/, "").split(/\r?\n/), [
        ...candidates,
        properties(text),
        properties(legacy),
        "invalid",
        properties("\\\r\n"),
      ]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "クラス形式が選ばれる場合とプロパティだけで欠落・空値・重複を調べる場合を JDK 21 で照合する",
  { skip: !jdk21 },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "grove-bundle-jdk-runtime-"));
    try {
      const moduleProbe = join(scratch, "Lookup.java");
      const classBundle = join(scratch, "Labels_fr.java");
      writeFileSync(
        classBundle,
        `
        public class Labels_fr extends java.util.ListResourceBundle {
          protected Object[][] getContents() {
            return new Object[][] { {"title", "Class wins"} };
          }
        }
      `,
      );
      writeFileSync(
        moduleProbe,
        `
        import java.util.*;
        class Lookup {
          public static void main(String[] args) {
            Locale.setDefault(Locale.FRENCH);
            var propertiesOnly = ResourceBundle.Control.getNoFallbackControl(ResourceBundle.Control.FORMAT_PROPERTIES);
            var locale = ResourceBundle.getBundle("Labels", Locale.FRANCE, propertiesOnly);
            for (var key : List.of("title", "empty", "fallback", "absent")) {
              try {
                System.out.println(key + "=" + locale.getString(key));
              } catch (MissingResourceException e) {
                System.out.println(key + "!");
              }
            }
            var hebrew = ResourceBundle.getBundle("Labels", Locale.forLanguageTag("iw"), propertiesOnly);
            System.out.println(hebrew.getString("title"));
            ResourceBundle.clearCache();
            System.out.println(ResourceBundle.getBundle("Labels").getString("title"));
          }
        }
      `,
      );
      writeFileSync(
        join(scratch, "Labels.properties"),
        "title=Base\nempty=Default\nfallback=Base fallback\n",
      );
      writeFileSync(
        join(scratch, "Labels_fr.properties"),
        "title=Earlier\ntitle=Last\nempty=\n",
      );
      writeFileSync(join(scratch, "Labels_he.properties"), "other=Modern\n");
      writeFileSync(join(scratch, "Labels_iw.properties"), "title=Legacy\n");
      execFileSync(
        "java",
        [
          "-m",
          "jdk.compiler/com.sun.tools.javac.Main",
          "-proc:none",
          "-d",
          scratch,
          classBundle,
        ],
        {
          timeout: 8_000,
        },
      );
      const output = execFileSync("java", ["-cp", scratch, moduleProbe], {
        encoding: "utf8",
        timeout: 8_000,
      });
      assert.deepEqual(output.trimEnd().split(/\r?\n/), [
        "title=Last",
        "empty=",
        "fallback=Base fallback",
        "absent!",
        "Base",
        "Class wins",
      ]);
      const report = await resourceBundleReport(scratch, {
        path: "Labels.properties",
        locale: "fr_FR",
      });
      assert("rows" in report);
      assert.deepEqual(
        report.rows.map(({ key, effective }) => [key, effective?.value]),
        [
          ["empty", ""],
          ["fallback", "Base fallback"],
          ["title", "Last"],
        ],
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
